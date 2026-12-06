// askStore.js —— QA 卡 v2 提问-答复记录存储（L3，QA-ANSWER-PROTOCOL-20261206 第三节）。
// 方式：JSON 域 asks.json（env TOMORROW_ASKS_PATH || STORE_DATA_DIR/asks.json），版本 1；
//   写 = withFileLock 内「读最新 → 变换 → 原子写」（O_EXCL 锁，busy 不丢更新）；
//   读损坏/版本不符 fail-closed（storage_error，绝不静默清空或覆盖）。
// 状态：pending/answered/skipped 落盘；expired 只读时计算（pending 超 7 天，不写盘）。
// 归属：askId 全局唯一；越权读/答一律视同不存在（404 口径，不泄露存在性）。
// 容量：每人保留最近 200 条（按 createdAt 清最旧）。
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { persistStateAtomic } from '../../lib/atomicJson.js';
import { withFileLock } from './fileLock.js';

export const ASKS_STORE_VERSION = 1;
export const ASK_EXPIRE_MS = 7 * 24 * 60 * 60 * 1000;
export const ASK_PER_ACTOR_MAX = 200;
export const ASK_LIST_DEFAULT_LIMIT = 20;
export const ASK_CONTEXT_LIMIT = 5;

export function asksStorePath(env = process.env) {
  if (env.TOMORROW_ASKS_PATH) return env.TOMORROW_ASKS_PATH;
  return path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'asks.json');
}

// 11b 开关（单一真相：路由/聊天接线/采集源共用）。
export function qaCardV2Enabled(env = process.env) {
  return env.QA_CARD_V2 === '1';
}

// askId：服务端生成，AI 不提供（协议第二节）。16 位十六进制。
export function newAskId(random = randomBytes) {
  return 'ask_' + random(8).toString('hex');
}

function emptyState() {
  return { version: ASKS_STORE_VERSION, asks: [] };
}

const STATUSES = new Set(['pending', 'answered', 'skipped']);
const isIso = (v) => typeof v === 'string' && Number.isFinite(Date.parse(v));

function validRecord(r) {
  return !!r && typeof r === 'object'
    && typeof r.askId === 'string' && r.askId
    && typeof r.actor === 'string' && r.actor
    && typeof r.conversationId === 'string' && r.conversationId
    && !!r.ask && typeof r.ask === 'object' && r.ask.version === 2
    && Array.isArray(r.ask.questions) && r.ask.questions.length >= 1 && r.ask.questions.length <= 3
    && STATUSES.has(r.status)
    && isIso(r.createdAt)
    && (r.answeredAt === null || isIso(r.answeredAt))
    && (r.messageId === null || (typeof r.messageId === 'string' && /^[A-Za-z0-9._-]{1,100}$/.test(r.messageId)))
    && (r.answers === null || Array.isArray(r.answers));
}

function readState(filePath) {
  if (!fs.existsSync(filePath)) return { ok: true, state: emptyState(), filePath };
  try {
    const s = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!s || s.version !== ASKS_STORE_VERSION || !Array.isArray(s.asks) || s.asks.some((r) => !validRecord(r))) {
      throw new Error('invalid asks store');
    }
    return { ok: true, state: s, filePath };
  } catch (e) {
    return { ok: false, error: 'asks store 损坏：' + String((e && e.message) || e), filePath };
  }
}

function transaction(filePath, fn) {
  try {
    return withFileLock(filePath, () => {
      const cur = readState(filePath);
      if (!cur.ok) return { ok: false, code: 'storage_error', message: cur.error };
      const r = fn(cur.state);
      if (!r.ok) return r;
      const w = persistStateAtomic(filePath, cur.state);
      return w.ok ? r : { ok: false, code: 'storage_error', message: w.message };
    });
  } catch (e) {
    return { ok: false, code: 'storage_error', message: (e && e.code === 'EEXIST') ? 'asks store busy' : String((e && e.message) || e) };
  }
}

function readOnly(filePath) {
  try {
    const cur = readState(filePath);
    if (!cur.ok) return cur;
    return { ok: true, state: cur.state };
  } catch (e) {
    return { ok: false, code: 'storage_error', message: String((e && e.message) || e) };
  }
}

// 读时计算过期：pending 超过 7 天 → 视作 expired（不写盘）。
function withExpiry(record, nowMs) {
  if (record.status !== 'pending') return record;
  if (nowMs - Date.parse(record.createdAt) > ASK_EXPIRE_MS) return { ...record, status: 'expired' };
  return record;
}

export function createAskStore({ filePath = asksStorePath(), now = () => Date.now() } = {}) {
  return {
    // 落一条 pending 记录；askId 全局唯一（冲突 fail-closed，不覆盖）；按人清 200 条上限。
    record({ askId, actor, conversationId, ask }) {
      if (typeof askId !== 'string' || !/^ask_[0-9a-f]{16}$/.test(askId)) {
        return { ok: false, code: 'invalid_input', message: 'askId 非法' };
      }
      if (typeof actor !== 'string' || !actor) return { ok: false, code: 'invalid_input', message: 'actor 必填' };
      if (typeof conversationId !== 'string' || !conversationId) return { ok: false, code: 'invalid_input', message: 'conversationId 必填' };
      if (!ask || ask.version !== 2 || !Array.isArray(ask.questions) || !ask.questions.length) {
        return { ok: false, code: 'invalid_input', message: 'ask 必须是 v2 提问结构' };
      }
      return transaction(filePath, (state) => {
        if (state.asks.some((r) => r.askId === askId)) {
          return { ok: false, code: 'ask.conflict', message: 'askId 已存在' };
        }
        const record = {
          askId, actor, conversationId, ask,
          status: 'pending', createdAt: new Date(now()).toISOString(),
          answeredAt: null, messageId: null, answers: null,
        };
        state.asks.push(record);
        const owned = state.asks.filter((r) => r.actor === actor);
        if (owned.length > ASK_PER_ACTOR_MAX) {
          const keep = new Set(owned.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)).slice(0, ASK_PER_ACTOR_MAX).map((r) => r.askId));
          state.asks = state.asks.filter((r) => r.actor !== actor || keep.has(r.askId));
        }
        return { ok: true, askId, status: 'pending' };
      });
    },
    // 越权/不存在一律 null（404 口径）。
    get({ askId, actor }) {
      const r = readOnly(filePath);
      if (!r.ok) return { ok: false, code: 'storage_error', message: r.message ?? r.error };
      const record = r.state.asks.find((x) => x.askId === askId && x.actor === actor);
      return { ok: true, record: record ? withExpiry(record, now()) : null };
    },
    // 只有 pending 能答；同内容重复提交幂等 200；不同内容 409；跳过同规则。
    answer({ askId, actor, answers = null, messageId = null, skipped = false }) {
      if (typeof actor !== 'string' || !actor) return { ok: false, code: 'invalid_input', message: 'actor 必填' };
      return transaction(filePath, (state) => {
        const record = state.asks.find((x) => x.askId === askId && x.actor === actor);
        if (!record) return { ok: false, code: 'ask.not_found', message: '提问不存在' };
        const effective = withExpiry(record, now());
        const nextAnswers = skipped ? null : answers;
        const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
        if (effective.status !== 'pending') {
          const sameAsStored = same(nextAnswers, record.answers) && skipped === (record.status === 'skipped');
          if (sameAsStored) return { ok: true, changed: false, status: record.status };
          return { ok: false, code: 'ask.already_answered', message: '该提问已处理，不能重复提交不同内容' };
        }
        record.status = skipped ? 'skipped' : 'answered';
        record.answeredAt = new Date(now()).toISOString();
        record.messageId = messageId;
        record.answers = nextAnswers;
        return { ok: true, changed: true, status: record.status };
      });
    },
    // 会话内最近记录（读时计算过期；前端刷新恢复卡片状态）。
    list({ actor, conversationId, limit = ASK_LIST_DEFAULT_LIMIT }) {
      const r = readOnly(filePath);
      if (!r.ok) return { ok: false, code: 'storage_error', message: r.message ?? r.error };
      const items = r.state.asks
        .filter((x) => x.actor === actor && x.conversationId === conversationId)
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
        .slice(0, limit)
        .map((x) => withExpiry(x, now()));
      return { ok: true, items };
    },
    // 对话上下文注入用：最近 answered/skipped（过期不进提示）。
    recentResolved({ actor, conversationId, limit = ASK_CONTEXT_LIMIT }) {
      const r = this.list({ actor, conversationId, limit: Math.max(limit, 20) });
      if (!r.ok) return r;
      return { ok: true, items: r.items.filter((x) => x.status === 'answered' || x.status === 'skipped').slice(0, limit) };
    },
    // TCK 采集源用：该 actor 全部记录（含读时计算的 expired），按时间倒序。
    rawForActor({ actor, limit = 50 }) {
      const r = readOnly(filePath);
      if (!r.ok) return { ok: false, code: 'storage_error', message: r.message ?? r.error };
      const items = r.state.asks
        .filter((x) => x.actor === actor)
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
        .slice(0, limit)
        .map((x) => withExpiry(x, now()));
      return { ok: true, items };
    },
  };
}

export const defaultAskStore = (env = process.env) => createAskStore({ filePath: asksStorePath(env) });
