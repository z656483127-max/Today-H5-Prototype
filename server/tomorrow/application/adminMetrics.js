// 内测看数（最小管理平台·B 线，2026-12-10）【L4 应用服务】：管理员只读，按「账号 × 业务日」聚合内测第一周要看的数。
// 数据全部只读既有域，不新增存储、不写盘：tck 运行留痕（批次数/模型写成率/打回原因）、messages（对话轮数）、
// feedback + timing-feedback（反馈、原话）、memory + extract-pending（记忆直写/待确认/敏感）、usage（花费）、
// runtime/capUsage（能力调用：次数/失败/费用）、application/runTrace（最近运行；逐步明细另走 GET /api/admin/runs）。
// 读不到的列返回 null，并在 notes 写明原因（不编数）；任何写操作都不在这里做。
import fs from 'node:fs';
import path from 'node:path';
import { createCapUsage } from '../runtime/capUsage.js';
import { adminRuns } from './runTrace.js';
import { createTckBundleStore, defaultTckDir } from '../../tck/store/index.mjs';
import { createFeedbackStore, resolveStatePath } from '../feedback.js';
import { createTimingFeedbackStore } from '../timingFeedbackStore.js';
import { listAccounts, withAuthDatabase } from '../authn/store.js';
import { businessDayKey, businessTimeZone } from '../businessDay.js';
import { AUTO_COMMIT_SOURCE, SENSITIVE } from '../memory/autoCommit.js';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_METRICS_DAYS = 31; // 覆盖 tck 30 天保留期，再多也没有数据
const DEFAULT_RANGE_DAYS = 7;
const RUNS_PER_ROW = 10;
const QUOTES_PER_ROW = 10;

const fail = (status, code, error) => ({ ok: false, status, code, error });
const invalidInput = (error) => fail(400, 'adminMetrics.invalid_input', error);
const unavailable = () => fail(503, 'adminMetrics.unavailable', '看数服务暂时不可用（账号库读不到）');

const dataDirOf = (env) => env.STORE_DATA_DIR || path.join(process.cwd(), 'data');
// 路径推导与各域所属存储一致（env 覆盖 → STORE_DATA_DIR → cwd/data）；只读，不创建目录/文件。
const messagesPath = (env) => env.TOMORROW_MESSAGES_PATH || path.join(dataDirOf(env), 'messages.json');
const memoryPath = (env) => env.TOMORROW_MEMORY_PATH || path.join(dataDirOf(env), 'memory.json');
const extractPath = (env) => env.TOMORROW_EXTRACT_PATH || path.join(dataDirOf(env), 'extract-pending.json');
const usagePath = (env) => env.TOMORROW_USAGE_PATH || path.join(dataDirOf(env), 'usage.json');

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}
export function validMetricsDay(day) {
  if (typeof day !== 'string' || !DAY_RE.test(day)) return false;
  const ms = Date.parse(day + 'T00:00:00Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === day;
}
function addDays(day, delta) {
  return new Date(Date.parse(day + 'T00:00:00Z') + delta * 86400e3).toISOString().slice(0, 10);
}
function diffDays(from, to) {
  return Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400e3);
}
const msOf = (value) => {
  const ms = typeof value === 'number' ? value : Date.parse(String(value ?? ''));
  return Number.isFinite(ms) ? ms : null;
};

// 卡片打回原因：留痕里只存人话（precheck 的 tell），按关键词归类成清单里的六类 + other。
// 顺序有意义：更具体的先判，避免「素材里」把 guess/assist 全吃成 factcheck。
const CARD_ERROR_RULES = [
  ['daytitle', /第\s*\d+\s*天|眉题|卡片标题/],
  ['color', /彩色|黑白灰|色阶|颜色/],
  ['quote', /原话|引号|一字不差/],
  ['assist', /助手|建议/],
  ['guess', /没记到|没提|空着|没准备|没着落|尚未/],
  ['factcheck', /数字|编造|找不到|素材里|事实/],
];
export function classifyCardError(text) {
  const s = String(text ?? '');
  for (const [name, re] of CARD_ERROR_RULES) if (re.test(s)) return name;
  return 'other';
}

function blankRow(owner, day) {
  return {
    ownerId: owner.ownerId,
    username: owner.username,
    displayName: owner.displayName ?? null,
    day,
    cards: { batches: 0, cards: 0, model: 0, modelRate: null, modelRateLow: false, errorsTop: [] },
    turns: 0,
    claims: null,
    tools: null,
    cost: { yuan: 0, byKind: {} },
    memory: { direct: 0, pending: 0, sensitivePending: 0 },
    feedback: { card: {}, rating: { up: 0, down: 0 }, timing: { well: 0, poor: 0 }, other: 0, total: 0 },
    quotes: [],
    capabilities: [],
    runs: [],
  };
}

// ---------- 当日聚合读取（读失败 → 返回 false，列置 null 并写 note，不编数） ----------
function collectTurns(file, rows, zone) {
  const state = readJson(file);
  if (!state || state.version !== 1 || !Array.isArray(state.conversations)) return false;
  for (const conv of state.conversations) {
    if (!conv || typeof conv.actor !== 'string' || !Array.isArray(conv.items)) continue;
    for (const item of conv.items) {
      if (!item || item.role !== 'user') continue;
      const ms = msOf(item.ts);
      const row = ms === null ? null : rows.get(conv.actor + '|' + businessDayKey(ms, zone));
      if (row) row.turns += 1;
    }
  }
  return true;
}

function collectCost(file, rows, zone) {
  const state = readJson(file);
  if (!state || state.version !== 1 || !state.actors || typeof state.actors !== 'object') return false;
  for (const [actor, part] of Object.entries(state.actors)) {
    if (!part || !Array.isArray(part.events)) continue;
    for (const ev of part.events) {
      const ms = msOf(ev && ev.at);
      const row = ms === null ? null : rows.get(actor + '|' + businessDayKey(ms, zone));
      if (!row) continue;
      const cost = Number(ev.cost) || 0;
      const kind = typeof ev.kind === 'string' && ev.kind ? ev.kind : 'other';
      const bucket = row.cost.byKind[kind] || (row.cost.byKind[kind] = { n: 0, cost: 0 });
      bucket.n += 1;
      bucket.cost = Math.round((bucket.cost + cost) * 1e6) / 1e6;
      row.cost.yuan = Math.round((row.cost.yuan + cost) * 1e6) / 1e6;
    }
  }
  return true;
}

function collectMemory(file, rows, zone) {
  const state = readJson(file);
  if (!state || state.version !== 1 || !Array.isArray(state.facts)) return false;
  for (const fact of state.facts) {
    if (!fact || typeof fact.actor !== 'string') continue;
    if (fact.source !== AUTO_COMMIT_SOURCE) continue; // 直写口径：他亲口说的（memory/autoCommit）
    const ms = msOf(fact.createdAt ?? fact.updatedAt);
    const row = ms === null ? null : rows.get(fact.actor + '|' + businessDayKey(ms, zone));
    if (row) row.memory.direct += 1;
  }
  return true;
}

function collectPending(file, rows, zone) {
  const state = readJson(file);
  if (!state || state.version !== 1 || !Array.isArray(state.pending)) return false;
  for (const item of state.pending) {
    if (!item || typeof item.actor !== 'string') continue;
    const ms = msOf(item.at);
    const row = ms === null ? null : rows.get(item.actor + '|' + businessDayKey(ms, zone));
    if (!row) continue;
    row.memory.pending += 1;
    if (SENSITIVE.test(String(item.text ?? ''))) row.memory.sensitivePending += 1;
  }
  return true;
}

const TIMING_REASON_LABEL = Object.freeze({ too_early: '太早', too_late: '太晚', bad_moment: '时机不对' });

function collectOwnerFeedback(ownerId, rows, zone, { env, now, days }) {
  const store = createFeedbackStore({ filePath: resolveStatePath(env) });
  const feedbacks = store.listFeedback({ actor: ownerId });
  let ok = true;
  for (const fb of feedbacks) {
    const ms = msOf(fb && fb.createdAt);
    const row = ms === null ? null : rows.get(ownerId + '|' + businessDayKey(ms, zone));
    if (!row) continue;
    row.feedback.total += 1;
    if (fb.kind === 'rating') {
      if (fb.rating === 'up') row.feedback.rating.up += 1;
      else if (fb.rating === 'down') row.feedback.rating.down += 1;
      if (typeof fb.comment === 'string' && fb.comment.trim()) {
        row.quotes.push({ kind: 'rating_comment', text: fb.comment.trim().slice(0, 300), at: fb.createdAt });
      }
    } else {
      row.feedback.other += 1;
    }
  }
  let timing = [];
  try { timing = createTimingFeedbackStore({ env }).list(ownerId); } catch { ok = false; }
  for (const item of Array.isArray(timing) ? timing : []) {
    const ms = msOf(item && item.at);
    const row = ms === null ? null : rows.get(ownerId + '|' + businessDayKey(ms, zone));
    if (!row) continue;
    row.feedback.total += 1;
    if (item.verdict === 'well') row.feedback.timing.well += 1;
    else if (item.verdict === 'poor') {
      row.feedback.timing.poor += 1;
      const label = TIMING_REASON_LABEL[item.reason] || null;
      if (label) row.quotes.push({ kind: 'timing_poor', text: '时机不合适：' + label, at: item.at });
    }
  }
  const tck = createTckBundleStore({ dir: defaultTckDir(env) });
  const cards = tck.recentFeedback({ ownerId, days });
  if (!cards || cards.ok !== true) ok = false;
  for (const item of cards && Array.isArray(cards.items) ? cards.items : []) {
    const ms = msOf(item && item.at);
    const row = ms === null ? null : rows.get(ownerId + '|' + businessDayKey(ms, zone));
    if (!row) continue;
    const action = ['dismiss', 'useful', 'done'].includes(item.action) ? item.action : null;
    if (!action) continue;
    row.feedback.card[action] = (row.feedback.card[action] || 0) + 1;
    row.feedback.total += 1;
  }
  return ok;
}

// ---------- 底座两列 ----------
function collectCapabilities(ownerId, rows, env) {
  const items = createCapUsage({ env }).rows({ actor: ownerId });
  for (const item of Array.isArray(items) ? items : []) {
    const row = rows.get(ownerId + '|' + item.day);
    if (!row) continue;
    let entry = row.capabilities.find((x) => x.name === item.name);
    if (!entry) { entry = { name: item.name, n: 0, fail: 0, units: 0, costYuan: 0 }; row.capabilities.push(entry); }
    entry.n += Number(item.n) || 0;
    entry.fail += Number(item.fail) || 0;
    entry.units += Number(item.units) || 0;
    entry.costYuan = Math.round((entry.costYuan + (Number(item.costYuan) || 0)) * 1e6) / 1e6;
  }
  for (const row of rows.values()) if (row.ownerId === ownerId) row.capabilities.sort((a, b) => b.n - a.n);
  return true;
}

function collectRuns(ownerId, rows, env) {
  const listed = adminRuns({ ownerId, limit: 200, env });
  if (!listed || listed.ok !== true) return false;
  for (const run of listed.items || []) {
    const ms = msOf(run.updatedAt || run.startedAt);
    const row = ms === null ? null : rows.get(ownerId + '|' + businessDayKey(ms, businessTimeZone(env)));
    if (!row) continue;
    if (row.runs.length >= RUNS_PER_ROW) continue;
    row.runs.push({
      runId: run.runId,
      surface: run.surface ?? null,
      startedAt: run.startedAt ?? null,
      updatedAt: run.updatedAt ?? null,
      ok: Number(run.ok) || 0,
      fail: Number(run.fail) || 0,
      costYuan: Number(run.costYuan) || 0,
      ms: Number(run.ms) || 0,
      stepCount: Number(run.stepCount) || 0,
    });
  }
  return true;
}

function activeOwners(env, limit = 1000) {
  try {
    const { rows } = withAuthDatabase(env, (db) => listAccounts(db, { limit }), { readOnly: true });
    return rows
      .filter((row) => row && row.status !== 'deleted' && typeof row.owner_id === 'string' && row.owner_id)
      .map((row) => ({ ownerId: row.owner_id, username: row.username, displayName: row.display_name ?? null }));
  } catch {
    return null;
  }
}

/**
 * GET /api/admin/metrics 的数据层（只读）。
 * @param {{from?:string|null,to?:string|null,ownerId?:string|null,env?:object,now?:number,owners?:Array<{ownerId:string,username:string,displayName?:string|null}>|null}} input
 * @returns {{ok:true, from:string, to:string, days:string[], generatedAt:string, owners:Array, rows:Array, notes:object}
 *   | {ok:false, status:number, code:string, error:string}}
 */
export function adminMetrics({ from = null, to = null, ownerId = null, env = process.env, now = Date.now(), owners = null } = {}) {
  const zone = businessTimeZone(env);
  const today = businessDayKey(now, zone);
  const end = to ?? today;
  const start = from ?? addDays(end, -(DEFAULT_RANGE_DAYS - 1));
  if (!validMetricsDay(start) || !validMetricsDay(end)) return invalidInput('from/to 须为 YYYY-MM-DD');
  const span = diffDays(start, end);
  if (span < 0) return invalidInput('from 不能晚于 to');
  if (span + 1 > MAX_METRICS_DAYS) return invalidInput('日期范围最多 ' + MAX_METRICS_DAYS + ' 天');

  const list = Array.isArray(owners) ? owners : activeOwners(env);
  if (!list) return unavailable();
  const picked = ownerId ? list.filter((owner) => owner.ownerId === ownerId) : list;
  const days = [];
  for (let i = 0; i <= span; i += 1) days.push(addDays(start, i));

  const rows = new Map();
  for (const owner of picked) for (const day of days) rows.set(owner.ownerId + '|' + day, blankRow(owner, day));

  const turnsOk = collectTurns(messagesPath(env), rows, zone);
  const costOk = collectCost(usagePath(env), rows, zone);
  const memoryOk = collectMemory(memoryPath(env), rows, zone);
  const pendingOk = collectPending(extractPath(env), rows, zone);

  const feedbackDays = Math.max(1, Math.min(30, diffDays(start, today) + 2));
  let feedbackOk = true;
  for (const owner of picked) {
    try {
      if (!collectOwnerFeedback(owner.ownerId, rows, zone, { env, now, days: feedbackDays })) feedbackOk = false;
    } catch { feedbackOk = false; }
    try { collectCapabilities(owner.ownerId, rows, env); } catch { /* 能力账读不到按空（底座开关默认关，本来就可能没有） */ }
    try { collectRuns(owner.ownerId, rows, env); } catch { /* 运行账读不到按空 */ }
  }

  // 卡片：tck 运行留痕（?view=runs 同源 store.runs）；批次=一日内生成运行数，写成率=model 卡 / 卡总数
  for (const owner of picked) {
    let tck = null;
    try { tck = createTckBundleStore({ dir: defaultTckDir(env) }); } catch { tck = null; }
    const runs = tck ? tck.runs({ ownerId: owner.ownerId }) : null;
    for (const run of runs && Array.isArray(runs.items) ? runs.items : []) {
      const ms = msOf(run.at);
      const row = ms === null ? null : rows.get(owner.ownerId + '|' + businessDayKey(ms, zone));
      if (!row) continue;
      row.cards.batches += 1;
      const cards = Array.isArray(run.cards) ? run.cards : [];
      for (const card of cards) {
        row.cards.cards += 1;
        if (card && card.basis === 'model') row.cards.model += 1;
        for (const err of Array.isArray(card && card.errors) ? card.errors : []) {
          const reason = classifyCardError(err);
          const hit = row.cards.errorsTop.find((x) => x.reason === reason);
          if (hit) hit.count += 1;
          else row.cards.errorsTop.push({ reason, count: 1 });
        }
      }
      if (!cards.length && run.code) {
        const hit = row.cards.errorsTop.find((x) => x.reason === run.code);
        if (hit) hit.count += 1;
        else row.cards.errorsTop.push({ reason: String(run.code), count: 1 });
      }
    }
  }

  const out = [];
  for (const day of days) {
    for (const owner of picked) {
      const row = rows.get(owner.ownerId + '|' + day);
      if (!row) continue;
      if (!turnsOk) row.turns = null;
      if (!costOk) row.cost = null;
      if (!memoryOk) row.memory = null;
      else if (!pendingOk) row.memory = { ...row.memory, pending: null, sensitivePending: null };
      if (!feedbackOk) row.feedback = null;
      if (row.cards.cards > 0) {
        row.cards.modelRate = Math.round((row.cards.model / row.cards.cards) * 1000) / 10;
        row.cards.modelRateLow = row.cards.modelRate < 80;
      }
      row.cards.errorsTop = row.cards.errorsTop.sort((a, b) => b.count - a.count).slice(0, 3);
      row.quotes = row.quotes.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, QUOTES_PER_ROW);
      out.push(row);
    }
  }

  return {
    ok: true,
    from: start,
    to: end,
    days,
    generatedAt: new Date(now).toISOString(),
    owners: picked.map((owner) => ({ ownerId: owner.ownerId, username: owner.username, displayName: owner.displayName ?? null })),
    rows: out,
    notes: {
      claims: 'chat.claim 只在对话流里实时下发（SSE），服务端没有历史存储——按「不新增存储」口径显示 —（不编数）。',
      tools: 'tool.result 同样只在实时流里；逐工具次数/失败请看「能力调用」列（底座能力账）。',
      cost: '花费来自 usage.json（模型 token / 搜索 / ASR / TTS / Fetch）；当前没有配置每日花费上限，因此不标黄。',
      capabilities: '能力调用来自 capability-usage.json（底座第一期，TOMORROW_RUNTIME_V1=1 才记）；日键按账本写入时的日（UTC）。',
      runs: '最近运行来自运行账（底座第二期，TOMORROW_RUNTIME_V1=1 才记）；点开逐步走 GET /api/admin/runs?owner=&run=。',
      memory: '直写=记忆直写（source「对话 · 你说的」）；待确认/敏感=extract-pending.json 当日的待确认条目。',
    },
  };
}
