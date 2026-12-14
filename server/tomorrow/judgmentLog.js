// 判断留痕 · 有界记录 + 聊天管线真实判断捕获（W3 / P1-E · 2026-12-14，L3 owner 域 JSON 存储）。
// 读口：GET /api/tomorrow/judgments（application/judgments.js 归集）；本模块提供两类写入：
//   ① recordJudgment(actor, { kind, summary, refs, basis, source })：追加一条（每人 500 条上限、长度裁剪、owner 隔离）。
//   ② captureChatJudgmentEvent(actor, event, data, ctx)：把聊天管线真实判断归一成有界、脱敏的
//      kind=route|claim|artifact 记录并落盘：
//        · intent.route / route.failed → route（target/decision/reasonCode/routeId/置信/短理由，不存用户原文）
//        · chat.claim / chat.guard     → claim（只存 claim code/corrected/kind 等枚举摘要；不存用户原文/回复正文）
//        · artifact.created / artifact.generated → artifact（只存 hash/模板/文档/任务 ID/缺口计数/版本；不存标题正文）
//      每次捕获 fail-open（异常吞掉，不影响生成/SSE/事件顺序）；进程内有界去重（同 owner+turn+claim/hash 只记一条）。
// 写入点：server/tomorrow/chat/reply.js（generateReply 的 intent.route/route.failed、chat.claim/chat.guard、
//   runTools 的 generate_document/generate_visual_page/artifact_generate 结果、确定性 artifact 工作产物）。
// 仅在真实聊天轮（prepareReply 带回的 workMeta.turnId 存在）记录；离线直接调用/质检重写草稿不落盘。
// 存储：STORE_DATA_DIR/judgments.json，{version:1, items:[{actor, at, kind, summary, refs, basis, source}]}；
//   文件锁 + 原子写；每人最多 500 条；owner 隔离由读/归集处按 actor 过滤；注销时 ownerPurge 按 actor 剥除。
import fs from 'node:fs';
import path from 'node:path';
import { withFileLock } from './fileLock.js';
import { persistStateAtomic } from '../../lib/atomicJson.js';

export const JUDGMENT_KINDS = Object.freeze(['memory', 'task', 'event', 'artifact', 'claim', 'verifier', 'route']);
export const JUDGMENT_LOG_VERSION = 1;
export const JUDGMENT_MAX_PER_ACTOR = 500;
export const JUDGMENT_SUMMARY_MAX = 300;
export const JUDGMENT_CAPTURE_DEDUPE_MAX = 4096;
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
 * 追加一条判断留痕（通用写入接口；聊天管线在 reply.js 经 captureChatJudgmentEvent 调用）。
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

// ── 聊天管线真实判断捕获（P1-E · 2026-12-14）──────────────────────────────────────────────────────
// 设计：所有归一化都在本模块完成（调用点只传原始事件/工具结果 + 轮次上下文），保证：
//   · 脱敏：只取枚举/ID/计数/短模板/引擎静态理由，不碰用户原文、回复正文、产物标题/正文、密钥；
//   · 有界：summary≤300、refs 标量≤200、basis≤8 条≤200（recordJudgment 再归一一次）；
//   · 幂等：同 owner + 同轮（turnId；缺失时回退 routeId）+ 同 claim/route/hash 只记一条（进程内有界 Set）；
//            写入失败不占位，后续重试仍可补记；跨进程/重启后的重复由上游 turnId 变化天然区分。
//   · fail-open：本模块与调用点都 try/catch；返回 {ok:false,...} 不影响生成。
const ROUTE_FAILED_REASON = Object.freeze({
  'ak7-hop-limit-exceeded': '路由链深超过部署端上限（超限拒绝，不继续转发）',
  'ak7-handoff-loop': '路由目标已在本链出现过（防环拒绝）',
  'ak7-handoff-unknown-target': '交接目标不在可交接目标集内（拒绝）',
});
const DOC_TEMPLATES = new Set(['proposal', 'weekly', 'review', 'plan']);
const VISUAL_TEMPLATES = new Set(['project-status', 'timeline', 'compare', 'data-report', 'retro']);
// 固定枚举的 claim code（其余自由文本一律归一成固定码，避免把回复/用户原文带进留痕）。
const FIXED_CLAIM_CODES = new Set(['artifact_unbacked', 'agent_task_dispatch_unbacked', 'task_create_receipt_unbacked', 'task_capability_denied', 'text_tool_call', '记下了', '记住了', '已记住', '我记着', '记着了', '帮你记上了']);
const ENUM_RE = /^[A-Za-z0-9_.:-]{1,80}$/;
const captureSeen = new Map();

/** 仅测试/审阅隔离用：清空进程内捕获去重 Set。 */
export function resetJudgmentCaptureDedupe() { captureSeen.clear(); }

const safeText = (v, n) => clip(String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' '), n);
const enumOf = (v, fallback = '') => { const s = clip(v, 80); return ENUM_RE.test(s) ? s : fallback; };
const numOrNull = (v) => { if (v === undefined || v === null || v === '') return null; const n = Number(v); return Number.isInteger(n) && n >= 0 ? n : null; };

function captureCtx(ctx) {
  const c = ctx && typeof ctx === 'object' ? ctx : {};
  return {
    turnId: safeText(c.turnId, 80),
    conversationId: safeText(c.conversationId, 80),
    routeId: safeText(c.routeId, 80),
    artifactKind: c.artifactKind === 'visual' || c.artifactKind === 'page' ? 'visual' : (c.artifactKind === 'document' ? 'document' : ''),
  };
}

// 自由文本 claim → 固定枚举码。已知修正码原样保留；unbackedActionClaim 的动态匹配（「改到…了」等）归一成固定码，
// 确保 refs.claim/basis 不含回复正文片段（例如任务名/日期原文）。
function canonicalClaim(raw) {
  const s = clip(raw, 80);
  if (!s) return 'unknown_claim';
  if (FIXED_CLAIM_CODES.has(s)) return s;
  if (/^[A-Za-z0-9_.:-]{1,48}$/.test(s)) return s;
  if (/取消|撤销|撤掉|删除|删掉|撤了/.test(s)) return 'unbacked_cancel';
  if (/改到|挪到|推到|改好|改成了|改成/.test(s)) return 'unbacked_reschedule';
  if (/标好|标成|标为|标完成|标上|标了|勾掉|划掉/.test(s)) return 'unbacked_complete';
  if (/闹钟|提醒|设好|定好|建好|设置好|帮你设|帮你定|帮你建/.test(s)) return 'unbacked_create';
  return 'unbacked_action';
}

function routeCapture(actor, data, ctx = {}, { failed = false } = {}) {
  const s = data && typeof data === 'object' ? data : {};
  const c = captureCtx(ctx);
  const decision = enumOf(s.decision, failed ? 'route_failed' : 'route') || 'unknown';
  const reasonCode = enumOf(s.reasonCode, '');
  const target = enumOf(s.target, '');
  const intent = enumOf(s.intent, '');
  const confidence = enumOf(s.confidence, '');
  const routeId = safeText(s.routeId || c.routeId, 80);
  const isFailed = failed || decision === 'route_failed';
  const reasonRaw = safeText(s.reason, 110);
  // 失败回执里可能含模型给出的目标名（handoff unknown target）；只留固定中文说明/固定码，绝不透传动态 reason。
  const reasonLabel = isFailed
    ? (ROUTE_FAILED_REASON[reasonCode] || (reasonRaw && !/[「」]/.test(reasonRaw) ? reasonRaw : (reasonCode || '路由被拒绝')))
    : reasonRaw;
  const label = decision === 'ask' ? 'ask' : (intent || target || (isFailed ? 'route_failed' : decision));
  const confLabel = confidence ? ({ high: '高置信', medium: '中置信', low: '低置信' }[confidence] || ('置信 ' + confidence)) : '';
  const detail = [reasonCode, confLabel, reasonLabel].filter(Boolean).join('；');
  const summary = clip((isFailed ? '意图路由失败' : '意图路由') + ' → ' + label + '（' + (detail || '无理由码') + '）', JUDGMENT_SUMMARY_MAX);
  const basis = [];
  if (reasonCode) basis.push('规则：' + reasonCode);
  if (target) basis.push('目标：' + target);
  if (decision) basis.push('决策：' + decision);
  if (confidence) basis.push('置信：' + confidence);
  if (reasonLabel) basis.push('理由：' + clip(reasonLabel, 180));
  const refs = {
    ...(target ? { target } : {}), decision,
    ...(reasonCode ? { reasonCode } : {}), ...(routeId ? { routeId } : {}),
    ...(c.turnId ? { turnId: c.turnId } : {}), ...(c.conversationId ? { conversationId: c.conversationId } : {}),
    ...(confidence ? { confidence } : {}), ...(intent ? { intent } : {}),
  };
  if (s.handoff && typeof s.handoff === 'object') {
    if (Number.isInteger(s.handoff.hop)) refs.hop = s.handoff.hop;
    if (Number.isInteger(s.handoff.maxHops)) refs.maxHops = s.handoff.maxHops;
  }
  return {
    key: ['route', actor, c.turnId || routeId || 'no-turn', routeId, decision, reasonCode].join('|'),
    entry: { kind: 'route', summary, refs, basis: basis.slice(0, 8), source: 'chat.route' },
  };
}

function claimCapture(actor, data, ctx = {}) {
  const s = data && typeof data === 'object' ? data : {};
  const c = captureCtx(ctx);
  const kind = enumOf(s.kind, '');
  const claim = canonicalClaim(s.claim);
  const corrected = s.corrected === true;
  const recovered = Array.isArray(s.recovered) ? s.recovered.length : 0;
  const refs = {
    claim, corrected,
    ...(kind ? { kind } : {}), ...(recovered ? { recoveredCount: recovered } : {}),
    ...(c.routeId ? { routeId: c.routeId } : {}), ...(c.turnId ? { turnId: c.turnId } : {}), ...(c.conversationId ? { conversationId: c.conversationId } : {}),
  };
  const summary = clip('声明纠正：' + claim + (corrected ? '（corrected）' : recovered ? '（recovered=' + recovered + '）' : ''), JUDGMENT_SUMMARY_MAX);
  const basis = ['claim:' + claim];
  if (corrected) basis.push('corrected:true');
  if (kind) basis.push('kind:' + kind);
  if (recovered) basis.push('recovered:' + recovered);
  return {
    key: ['claim', actor, c.turnId || c.routeId || 'no-turn', claim, kind, corrected ? '1' : '0', recovered ? String(recovered) : ''].join('|'),
    entry: { kind: 'claim', summary, refs, basis: basis.slice(0, 8), source: 'chat.claim' },
  };
}

function guardCapture(actor, data, ctx = {}) {
  const s = data && typeof data === 'object' ? data : {};
  const c = captureCtx(ctx);
  const violations = Array.isArray(s.violations) ? s.violations : [];
  const codes = [];
  for (const v of violations) {
    const raw = v && typeof v.code === 'string' ? v.code.trim() : '';
    const code = /^[A-Za-z0-9_.:-]{1,48}$/.test(raw) ? raw : 'output_guard';
    if (!codes.includes(code)) codes.push(code);
  }
  const claim = (codes.join(',') || 'output_guard').slice(0, 120);
  const guards = [...new Set((Array.isArray(s.guards) ? s.guards : []).map((g) => enumOf(g, '')).filter(Boolean))];
  const refs = {
    claim, corrected: true, kind: 'output_guard',
    ...(guards.length ? { guards: guards.join(',') } : {}), violationCount: violations.length,
    ...(c.routeId ? { routeId: c.routeId } : {}), ...(c.turnId ? { turnId: c.turnId } : {}), ...(c.conversationId ? { conversationId: c.conversationId } : {}),
  };
  const summary = clip('输出守卫：' + claim + '（filtered=true）', JUDGMENT_SUMMARY_MAX);
  const basis = ['claim:' + claim, 'guard:' + (guards.join(',') || 'G7'), 'filtered:true', 'violations:' + violations.length];
  return {
    key: ['guard', actor, c.turnId || c.routeId || 'no-turn', claim].join('|'),
    entry: { kind: 'claim', summary, refs, basis: basis.slice(0, 8), source: 'chat.claim' },
  };
}

const hashFrom = (s) => {
  const raw = typeof s.hash === 'string' ? s.hash.trim() : '';
  if (/^[A-Za-z0-9_-]{8,128}$/.test(raw)) return raw;
  for (const key of ['downloadUrl', 'previewUrl', 'url']) {
    const m = typeof s[key] === 'string' ? /\/api\/generate\/v1\/artifacts\/([A-Za-z0-9_-]{8,128})/.exec(s[key]) : null;
    if (m) return m[1];
  }
  return '';
};

function artifactCapture(actor, data, ctx = {}) {
  const s = data && typeof data === 'object' ? data : {};
  const c = captureCtx(ctx);
  const hash = hashFrom(s);
  if (!hash) return null;
  const templateRaw = typeof s.template === 'string' ? s.template.trim() : '';
  const template = /^[a-z][a-z0-9_-]{0,31}$/.test(templateRaw) ? templateRaw : '';
  const kindRaw = s.kind === 'visual' || s.kind === 'page' || s.kind === 'document' ? s.kind : '';
  let artifactKind = c.artifactKind || (kindRaw === 'visual' || kindRaw === 'page' ? 'visual' : kindRaw === 'document' ? 'document' : '');
  if (!artifactKind && template) artifactKind = DOC_TEMPLATES.has(template) ? 'document' : (VISUAL_TEMPLATES.has(template) ? 'visual' : '');
  const label = template || (artifactKind === 'visual' ? '可视化页面' : '文档');
  const docId = safeText(s.docId, 80);
  const taskId = safeText(s.taskId, 80);
  const projectId = safeText(s.projectId, 80);
  const docVersion = numOrNull(s.docVersion);
  const sourcesCount = numOrNull(s.sourcesCount);
  const gapsCount = Array.isArray(s.gaps) ? s.gaps.length : null;
  const summary = clip('生成产物：' + label + '（' + hash.slice(0, 12) + '）', JUDGMENT_SUMMARY_MAX);
  const refs = {
    hash,
    ...(template ? { template } : {}), ...(artifactKind ? { artifactKind } : {}),
    ...(docId ? { docId } : {}), ...(taskId ? { taskId } : {}), ...(projectId ? { projectId } : {}),
    ...(docVersion !== null ? { docVersion } : {}),
    ...(c.turnId ? { turnId: c.turnId } : {}), ...(c.conversationId ? { conversationId: c.conversationId } : {}),
  };
  const basis = ['模板：' + label];
  if (sourcesCount !== null) basis.push('来源：' + sourcesCount + ' 条');
  if (gapsCount !== null) basis.push('缺口：' + gapsCount + ' 项');
  if (docId) basis.push('文档：' + docId + (docVersion !== null ? ' v' + docVersion : ''));
  else if (docVersion !== null) basis.push('版本：v' + docVersion);
  if (s.duplicate === true) basis.push('幂等命中：已存在');
  return {
    key: ['artifact', actor, c.turnId || c.routeId || 'no-turn', hash].join('|'),
    entry: { kind: 'artifact', summary, refs, basis: basis.slice(0, 8), source: 'chat.artifact' },
  };
}

function recordCaptured(actor, built, opts = {}) {
  try {
    if (!validActor(actor)) return { ok: false, code: 'invalid_input', message: 'actor required' };
    if (!built) return { ok: true, skipped: true, reason: 'not_recordable' };
    if (captureSeen.has(built.key)) return { ok: true, duplicate: true, skipped: true };
    const fn = typeof opts.record === 'function' ? opts.record : recordJudgment;
    const ro = {};
    if (opts.env) ro.env = opts.env;
    if (Number.isFinite(opts.now)) ro.now = opts.now;
    if (opts.filePath) ro.filePath = opts.filePath;
    const res = fn(actor, built.entry, ro);
    if (res && res.ok === true) {
      captureSeen.set(built.key, 1);
      if (captureSeen.size > JUDGMENT_CAPTURE_DEDUPE_MAX) captureSeen.delete(captureSeen.keys().next().value);
    }
    return res || { ok: false, code: 'judgment.storage_error', message: '判断留痕写入失败' };
  } catch {
    return { ok: false, code: 'judgment.capture_failed', message: '判断留痕捕获失败（已忽略，不影响回复）' };
  }
}

/**
 * 把聊天管线的一手判断事件归一成 kind=route|claim|artifact 并落盘（fail-open；有界脱敏；同轮去重）。
 * 支持事件：intent.route / route.failed / chat.claim / chat.guard / artifact.created / artifact.generated。
 * @param {string} actor owner（generateReply 的 actor 参数）
 * @param {string} event 事件名 / artifact.generated（工具结果产物）
 * @param {object} data 原始事件或工具结果（只读取白名单字段）
 * @param {{turnId?:string, conversationId?:string, routeId?:string, artifactKind?:string, failed?:boolean}} ctx
 * @param {{env?:object, now?:number, filePath?:string, record?:Function}} opts 测试注入（record 可替换为抛错桩）
 * @returns {{ok:boolean, item?:object, duplicate?:boolean, skipped?:boolean, code?:string, message?:string}}
 */
export function captureChatJudgmentEvent(actor, event, data, ctx = {}, opts = {}) {
  try {
    let built = null;
    if (event === 'intent.route') built = routeCapture(actor, data, ctx, { failed: false });
    else if (event === 'route.failed') built = routeCapture(actor, data, ctx, { failed: true });
    else if (event === 'chat.claim') built = claimCapture(actor, data, ctx);
    else if (event === 'chat.guard') built = guardCapture(actor, data, ctx);
    else if (event === 'artifact.created' || event === 'artifact.generated') built = artifactCapture(actor, data, ctx);
    if (!built) return { ok: true, skipped: true, reason: 'event_not_captured' };
    return recordCaptured(actor, built, opts);
  } catch {
    return { ok: false, code: 'judgment.capture_failed', message: '判断留痕捕获失败（已忽略，不影响回复）' };
  }
}

export default { JUDGMENT_KINDS, judgmentLogPath, recordJudgment, readJudgmentLog, captureChatJudgmentEvent, resetJudgmentCaptureDedupe };
