// 判断留痕 · 可选新记录（W3 · 2026-12-14，L3 owner 域 JSON 存储；独立模块 + 文档化 hook 点）。
// 背景：GET /api/tomorrow/judgments 以「从现有持久化归集真实判断」为主；聊天管线里还有几类决定
//   （chat.claim / chat.guard / 意图路由 ak7-* 等）目前只在 SSE 实时下发、没有落盘。
// 本模块提供一个**不依赖聊天管线**的追加接口：后续 W0/lead 若要把这些决定留痕，只需在 emit 处调用
//   recordJudgment(actor, { kind:'claim'|'task'|'event'|…, summary, refs, basis, source })
// 不需要改本读口；collectJudgments 会自动合并本人 judgments.json 里的记录。本批**没有**改 app/api/chat/** 或 chat/**。
// 存储：STORE_DATA_DIR/judgments.json，{version:1, items:[{actor, at, kind, summary, refs, basis, source}]}；
//   文件锁 + 原子写；每人最多 500 条；owner 隔离由读/归集处按 actor 过滤；注销时 ownerPurge 按 actor 剥除。
import fs from 'node:fs';
import path from 'node:path';
import { withFileLock } from './fileLock.js';
import { persistStateAtomic } from '../../lib/atomicJson.js';

export const JUDGMENT_KINDS = Object.freeze(['memory', 'task', 'event', 'artifact', 'claim', 'verifier']);
export const JUDGMENT_LOG_VERSION = 1;
export const JUDGMENT_MAX_PER_ACTOR = 500;
export const JUDGMENT_SUMMARY_MAX = 300;
const validActor = (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= 200;
const clip = (v, n) => { const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

export function judgmentLogPath(env = process.env) {
  return path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'judgments.json');
}

function readState(file) {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (s && s.version === JUDGMENT_LOG_VERSION && Array.isArray(s.items)) return s;
  } catch (e) { if (e && e.code === 'ENOENT') return { version: JUDGMENT_LOG_VERSION, items: [] }; }
  return { version: JUDGMENT_LOG_VERSION, items: [], __invalid: true };
}

function normalizeEntry(actor, entry, now) {
  if (!validActor(actor)) return { ok: false, code: 'invalid_input', message: 'actor required' };
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return { ok: false, code: 'invalid_input', message: 'judgment entry required' };
  const kind = String(entry.kind || '');
  if (!JUDGMENT_KINDS.includes(kind)) return { ok: false, code: 'invalid_input', message: 'kind 必须是 ' + JUDGMENT_KINDS.join(' / ') };
  const summary = clip(entry.summary, JUDGMENT_SUMMARY_MAX);
  if (!summary) return { ok: false, code: 'invalid_input', message: 'summary required' };
  const atMs = entry.at !== undefined ? Date.parse(entry.at) : now;
  const at = new Date(Number.isFinite(atMs) ? atMs : now).toISOString();
  const refs = {};
  if (entry.refs && typeof entry.refs === 'object' && !Array.isArray(entry.refs)) {
    for (const [k, v] of Object.entries(entry.refs)) {
      if (v === undefined || v === null) continue;
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') refs[k] = typeof v === 'string' ? clip(v, 200) : v;
    }
  }
  const basis = (Array.isArray(entry.basis) ? entry.basis : [entry.basis]).filter((x) => typeof x === 'string' && x.trim()).slice(0, 8).map((x) => clip(x, 200));
  const source = clip(entry.source || 'judgments.json', 80);
  return { ok: true, item: { actor, at, kind, summary, refs, basis, source } };
}

/**
 * 追加一条判断留痕（独立 hook 点；当前生产聊天管线未接线，调用方需显式调用）。
 * @param {string} actor
 * @param {{at?:string, kind:string, summary:string, refs?:object, basis?:string[], source?:string}} entry
 * @returns {{ok:true,item:object}|{ok:false,code:string,message:string}}
 */
export function recordJudgment(actor, entry, { env = process.env, now = Date.now(), filePath = judgmentLogPath(env) } = {}) {
  const norm = normalizeEntry(actor, entry, Number.isFinite(now) ? now : Date.now());
  if (!norm.ok) return norm;
  const item = norm.item;
  try {
    return withFileLock(filePath, () => {
      const state = readState(filePath);
      if (state.__invalid) return { ok: false, code: 'judgment.storage_error', message: '判断留痕文件格式不支持，未写入' };
      state.items.push(item);
      const mine = state.items.filter((x) => x && x.actor === actor);
      if (mine.length > JUDGMENT_MAX_PER_ACTOR) {
        const drop = new Set(mine.slice(0, mine.length - JUDGMENT_MAX_PER_ACTOR));
        state.items = state.items.filter((x) => !drop.has(x));
      }
      const written = persistStateAtomic(filePath, { version: JUDGMENT_LOG_VERSION, items: state.items });
      if (!written || written.ok === false) return { ok: false, code: 'judgment.storage_error', message: (written && written.message) || '判断留痕写入失败' };
      return { ok: true, item };
    }, { waitMs: 2000 });
  } catch (e) {
    return { ok: false, code: 'judgment.storage_error', message: e && e.code === 'EEXIST' ? '判断留痕文件正忙，请重试' : '判断留痕写入失败' };
  }
}

/** 读本人留痕（按 at 倒序；不含他人）。 */
export function readJudgmentLog(actor, { env = process.env, filePath = judgmentLogPath(env), limit = JUDGMENT_MAX_PER_ACTOR } = {}) {
  if (!validActor(actor)) return { ok: false, code: 'invalid_input', message: 'actor required', items: [] };
  try {
    const state = readState(filePath);
    if (state.__invalid) return { ok: false, code: 'judgment.storage_error', message: '判断留痕文件格式不支持', items: [] };
    const items = state.items.filter((x) => x && x.actor === actor).map(({ actor: _actor, ...rest }) => rest)
      .filter((x) => x && typeof x.at === 'string' && Number.isFinite(Date.parse(x.at)))
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, Math.max(1, Math.min(JUDGMENT_MAX_PER_ACTOR, Number(limit) || JUDGMENT_MAX_PER_ACTOR)));
    return { ok: true, items };
  } catch { return { ok: false, code: 'judgment.storage_error', message: '判断留痕不可读', items: [] }; }
}

export default { JUDGMENT_KINDS, judgmentLogPath, recordJudgment, readJudgmentLog };
