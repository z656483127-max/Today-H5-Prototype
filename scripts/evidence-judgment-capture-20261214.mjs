// P1-E 判断留痕接管线 · 可复跑证据（2026-12-14）
// 在 os.tmpdir() 临时副本里走真实聊天管线（beginChat → turn.run → generateReply），模型/工具只做脚本化替身
// （DEEPSEEK_BASE_URL=provider.invalid，不出网、不花 key、不调真模型）；不触碰仓库 data/ 与生产 C:\todaycap。
//
// 跑法（仓库根）：node scripts/evidence-judgment-capture-20261214.mjs
// 输出：EVIDENCE_DIR 路径 + 关键计数/样例（route/claim/artifact、owner 隔离、kind/limit 过滤、API 白名单）。
//
// 5 轮真实 owner 聊天：① event 规则路由 ② task 路由（脚本化模型）③ 普通聊天→chat.claim（空口「记下了」）
// ④ generate_document 工具成功→artifact ⑤ chat.guard（G7 输出守卫）；另 1 轮 other owner 验证隔离。
// 期望：judgments.json 出现 kind=route/claim/artifact；owner 之间互不可见；?kind=route|claim|artifact&limit= 正常。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'judgment-capture-evidence-'));
const STORE_DIR = path.join(dir, 'store');
fs.mkdirSync(STORE_DIR, { recursive: true });
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });
fs.mkdirSync(path.join(dir, 'artifacts'), { recursive: true });

Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: STORE_DIR,
  LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  TOMORROW_MESSAGES_PATH: path.join(dir, 'messages.json'),
  TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
  TOMORROW_STATE_PATH: path.join(dir, 'tomorrow-state.json'),
  GENERATE_ARTIFACTS_DIR: path.join(dir, 'artifacts'),
  TOMORROW_AUTHN_ENABLED: '0',
  TOMORROW_DEMO_SESSION: '1',
  TOMORROW_CALENDAR_EVENTS: '1',
  SCHEDULER_ENABLED: '0',
  TOMORROW_CANDIDATE_PIPELINE_ENABLED: '0',
  TOMORROW_MEMORY_TOPICS: '0',
  TOMORROW_MEMORY_CHANGES: '0',
  TOMORROW_EXTRACT_MODEL: '0',
  TOMORROW_RUNTIME_V1: '0',
  TOMORROW_DOC_ENTITY: '0',
  REAL_MODEL_ENABLED: '1',
  TOMORROW_CHAT_TOOL_LOOP: '1',
  DEEPSEEK_BASE_URL: 'https://provider.invalid',
  DEEPSEEK_API_KEY: 'sk-judgment-capture-evidence',
  P5_SESSION_SECRET: 'judgment-capture-evidence-secret',
});
for (const key of ['TOMORROW_STORE_MESSAGES', 'TOMORROW_BILLING_ENABLED', 'TOMORROW_CHAT_HANDOFF', 'TOMORROW_QUALITY_V1', 'TOMORROW_CHAT_NATIVE_STREAM', 'TOMORROW_MEMORY_AUTO_COMMIT', 'TOMORROW_PLAN_V1', 'TOMORROW_AUTHN_ENABLED_OVERRIDE']) delete process.env[key];

const imp = (rel) => import(new URL('../' + rel, import.meta.url).href);
const { beginChat } = await imp('server/tomorrow/application/chat.js');
const workActions = await imp('server/tomorrow/application/workActions.js');
const { generateArtifact, readArtifact, chatArtifactEnv } = await imp('server/tomorrow/generate/service.js');
const { readJudgmentLog, JUDGMENT_KINDS, judgmentLogPath } = await imp('server/tomorrow/judgmentLog.js');
const { collectJudgments, JUDGMENT_LIMITATIONS } = await imp('server/tomorrow/application/judgments.js');
const { GET: getJudgments } = await imp('app/api/tomorrow/judgments/route.js');

const OWNER = 'p1e-evidence-owner';
const OTHER = 'p1e-evidence-other';
const MODEL_URL = 'https://provider.invalid/chat/completions';
const fail = (message) => { throw new Error('[evidence] ' + message); };
const check = (cond, message) => { if (!cond) fail(message); };

// ── 脚本化模型（不联网）──────────────────────────────────────────────────────────────────────────
const textResp = (content) => ({ choices: [{ message: { content } }], usage: { prompt_tokens: 12, completion_tokens: 4 } });
const toolResp = (name, args, id = 'call-1') => ({
  choices: [{ message: { content: '', tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }],
  usage: { prompt_tokens: 12, completion_tokens: 4 },
});
let script = { responses: [], used: 0, calls: 0, modelURL: MODEL_URL };
globalThis.fetch = async (url, options) => {
  const u = String(url);
  if (u !== script.modelURL) fail('只允许脚本化模型替身，实际 fetch: ' + u);
  script.calls += 1;
  const body = options && typeof options.body === 'string' ? JSON.parse(options.body) : null;
  const next = script.responses[Math.min(script.used, script.responses.length - 1)];
  script.used += 1;
  if (!next) fail('脚本化模型没有更多响应');
  return Response.json(typeof next === 'function' ? next(script.calls, body) : next);
};

// 与 app/api/chat/route.js 注入的 seam 同形：真实工具执行器 + 真实 generate 服务（全部落在临时副本）。
function makeToolContext(actor) {
  return {
    runWorkAction: async ({ kind, text, formatHint = null, conversationId = null, turnId = null, followup = null, eventId = null } = {}) => {
      if (kind === 'taboo') return workActions.applyExplicitTaboo({ actor, text, nowMs: Date.now() });
      if (kind === 'artifact') return workActions.performArtifactFromText({ actor, text, formatHint, nowMs: Date.now() });
      if (kind === 'followup') return workActions.applyFollowupReply({ actor, text, followup, eventId, conversationId: conversationId || 'main', nowMs: Date.now() });
      if (kind === 'past') return workActions.performPast({ actor, text, nowMs: Date.now() });
      return workActions.performWorkAction({ actor, kind, text, nowMs: Date.now(), conversationId, turnId });
    },
    generateDocument: async (input) => {
      try {
        const result = await generateArtifact({
          format: (input && input.format) || 'docx',
          payload: { title: (input && input.title) || '', markdown: (input && input.markdown) || '' },
          labels: { kind: 'unknown' },
          owner: actor,
          source: 'chat.document',
          turnId: null,
          nowMs: Date.now(),
        }, { env: chatArtifactEnv(process.env) });
        if (!result || !result.ok) return result || { ok: false, code: 'documents.render_failed' };
        const saved = readArtifact(actor, result.artifact.hash, { env: chatArtifactEnv(process.env) });
        if (!saved || !saved.ok) return saved || { ok: false, code: 'documents.render_failed' };
        return {
          ok: true, filename: saved.meta.filename, mime: saved.artifact.mime, buffer: saved.buffer, size: saved.meta.bytes,
          hash: saved.artifact.hash, downloadUrl: saved.artifact.downloadUrl, previewUrl: saved.artifact.previewUrl,
        };
      } catch (error) {
        return { ok: false, code: 'documents.render_failed', message: String((error && error.message) || error).slice(0, 200) };
      }
    },
  };
}

async function runTurn(actor, { turnId, conversationId, text, responses = [] }) {
  script = { responses, used: 0, calls: 0, modelURL: MODEL_URL };
  const events = [];
  const turn = beginChat({ actor, conversationId, turnId, text, signal: new AbortController().signal }, makeToolContext(actor));
  check(turn && turn.ok, 'beginChat 失败: ' + JSON.stringify({ code: turn && turn.code, message: turn && turn.message }));
  await turn.run((event, data) => events.push({ event, data }));
  const failed = events.find((e) => e.event === 'turn.failed');
  check(!failed, 'turn ' + turnId + ' failed: ' + String(JSON.stringify(failed && failed.data) || '').slice(0, 500) + ' events=' + JSON.stringify(events.map((e) => e.event)));
  return { events, modelCalls: script.calls };
}
const evNames = (events) => events.map((e) => e.event);
const deltas = (events) => events.filter((e) => e.event === 'message.delta').map((e) => e.data.delta).join('');

// ── 5 轮真实 owner 聊天 ─────────────────────────────────────────────────────────────────────────
const turns = [];
// ① event 规则路由（不调模型：rule 回执 → 真 performWorkAction 落 Event）
{
  const r = await runTurn(OWNER, { turnId: 'ev-turn-event-1', conversationId: 'ev-conv-1', text: '明天下午3点提醒我交周报' });
  check(evNames(r.events).includes('intent.route'), 'event 轮应有 intent.route');
  check(evNames(r.events).includes('event.created'), 'event 轮应有 event.created');
  check(r.modelCalls === 0, 'event 规则路由不应调用模型');
  turns.push({ turnId: 'ev-turn-event-1', label: 'event 规则路由', modelCalls: r.modelCalls, events: evNames(r.events).filter((n) => ['intent.route', 'event.created', 'reminder.created', 'chat.claim', 'artifact.created'].includes(n)) });
}
// ② task 路由（脚本化模型只回话、不调工具 → 只验路由留痕）
{
  const r = await runTurn(OWNER, { turnId: 'ev-turn-task-1', conversationId: 'ev-conv-2', text: '帮我建个任务：周五前交季度报告', responses: [textResp('好的，收到。')] });
  check(evNames(r.events).includes('intent.route'), 'task 轮应有 intent.route');
  check(r.modelCalls === 1, 'task 轮应调用脚本化模型 1 次');
  turns.push({ turnId: 'ev-turn-task-1', label: 'task 路由', modelCalls: r.modelCalls, events: evNames(r.events).filter((n) => ['intent.route', 'chat.claim', 'artifact.created'].includes(n)) });
}
// ③ 普通聊天 + chat.claim（用户自述；模型空口「记下了」→ unbackedMemoryClaim 更正）
{
  const r = await runTurn(OWNER, { turnId: 'ev-turn-chat-1', conversationId: 'ev-conv-3', text: '我最近在减肥', responses: [textResp('好的，记下了')] });
  const claims = r.events.filter((e) => e.event === 'chat.claim').map((e) => e.data);
  check(claims.length === 1 && claims[0].claim === '记下了' && claims[0].corrected === true, 'chat 轮应有 1 条 chat.claim 记下了/corrected: ' + JSON.stringify(claims));
  turns.push({ turnId: 'ev-turn-chat-1', label: 'chat.claim', modelCalls: r.modelCalls, events: evNames(r.events).filter((n) => ['intent.route', 'chat.claim', 'chat.guard', 'artifact.created'].includes(n)), claim: claims[0] });
}
// ④ generate_document 工具成功 → artifact（真 generateArtifact 落盘临时 artifacts 目录；无 artifact.created 事件）
let artifactHash = null;
{
  const r = await runTurn(OWNER, {
    turnId: 'ev-turn-artifact-1', conversationId: 'ev-conv-4', text: '帮我写一份文档',
    responses: [
      toolResp('generate_document', { format: 'docx', title: '季度工作复盘（证据样例）', markdown: '# 季度工作复盘\n\n- 完成 A 项\n- 完成 B 项' }, 'call-ev-doc'),
      textResp('文档已生成，下载卡在下面。'),
    ],
  });
  const toolResult = r.events.find((e) => e.event === 'tool.result' && e.data && e.data.tool === 'generate_document' && e.data.ok === true);
  check(!!toolResult, 'artifact 轮 generate_document 应成功: ' + JSON.stringify(evNames(r.events)));
  check(!evNames(r.events).includes('artifact.created'), 'generate_document 不产生 artifact.created 事件（留痕来自真实 tool result.data）');
  const marker = /【文件】[^｜\n]+｜\/api\/generate\/v1\/artifacts\/([A-Za-z0-9_-]{8,128})/.exec(deltas(r.events));
  check(!!marker, '回复应带真实下载卡标记: ' + deltas(r.events).slice(0, 300));
  artifactHash = marker[1];
  turns.push({ turnId: 'ev-turn-artifact-1', label: 'artifact（generate_document）', modelCalls: r.modelCalls, events: evNames(r.events).filter((n) => ['intent.route', 'tool.result', 'artifact.created', 'chat.claim'].includes(n)), artifactHash });
}
// ⑤ chat.guard（G7：模型输出夹带内部引导串 → 摘除并记 g7.* claim）
{
  const r = await runTurn(OWNER, { turnId: 'ev-turn-guard-1', conversationId: 'ev-conv-5', text: '今天天气怎么样', responses: [textResp('今天多云，适合出门【意图路由·文档】记得带伞【说话风格：温和】。')] });
  const guards = r.events.filter((e) => e.event === 'chat.guard').map((e) => e.data);
  check(guards.length === 1 && guards[0].filtered === true, 'guard 轮应有 chat.guard filtered');
  check(!deltas(r.events).includes('【意图路由·'), 'G7 应摘除内部引导串');
  turns.push({ turnId: 'ev-turn-guard-1', label: 'chat.guard', modelCalls: r.modelCalls, events: evNames(r.events).filter((n) => ['intent.route', 'chat.claim', 'chat.guard'].includes(n)), guardCodes: [...new Set(guards[0].violations.map((v) => v.code))] });
}
// ⑥ other owner 隔离轮（event 规则路由）
{
  const r = await runTurn(OTHER, { turnId: 'ev-turn-other-1', conversationId: 'ev-other-conv', text: '明天下午3点提醒我开会' });
  check(evNames(r.events).includes('intent.route'), 'other 轮应有 intent.route');
  turns.push({ turnId: 'ev-turn-other-1', label: 'other owner 隔离轮', modelCalls: r.modelCalls, events: evNames(r.events).filter((n) => ['intent.route', 'event.created'].includes(n)) });
}

// ── 落盘结果/读口/隔离/过滤 ─────────────────────────────────────────────────────────────────────
const ownerLog = readJudgmentLog(OWNER);
const otherLog = readJudgmentLog(OTHER);
check(ownerLog.ok && otherLog.ok, 'readJudgmentLog 失败');
const countBy = (items, key) => items.reduce((m, it) => { const k = key(it); m[k] = (m[k] || 0) + 1; return m; }, {});
const tally = (items) => ({ total: items.length, kinds: countBy(items, (it) => it.kind), sources: countBy(items, (it) => it.source) });
const ownerTally = tally(ownerLog.items);
const otherTally = tally(otherLog.items);
check(ownerLog.items.length === 6, 'OWNER 应恰好 6 条（3 route + 2 claim + 1 artifact）: ' + JSON.stringify(ownerTally));
check(ownerTally.kinds.route === 3, 'OWNER route 应 3 条（event/task/artifact；普通聊天未发 intent.route 不记）: ' + JSON.stringify(ownerTally));
check(ownerTally.kinds.claim === 2, 'OWNER claim 应 2 条（记下了 + g7.internal_guide）: ' + JSON.stringify(ownerTally));
check(ownerTally.kinds.artifact === 1, 'OWNER artifact 应 1 条: ' + JSON.stringify(ownerTally));
check(otherTally.total === 1 && otherTally.kinds.route === 1, 'OTHER 应恰好 1 条 route: ' + JSON.stringify(otherTally));
const ownerBlob = JSON.stringify(ownerLog.items);
const otherBlob = JSON.stringify(otherLog.items);
check(!ownerBlob.includes('ev-turn-other-1') && !ownerBlob.includes('p1e-evidence-other'), 'OWNER 不应读到 OTHER 的留痕');
check(!otherBlob.includes('ev-turn-event-1') && !otherBlob.includes('p1e-evidence-owner'), 'OTHER 不应读到 OWNER 的留痕');
// 脱敏：用户原文/回复正文/产物标题不得进 judgments.json。
for (const secret of ['减肥', '交周报', '季度报告', '季度工作复盘（证据样例）', '完成 A 项', '今天多云', '适合出门']) {
  check(!ownerBlob.includes(secret), 'judgments.json 不应包含用户原文/回复正文/产物标题: ' + secret);
}
const ownerArtifacts = ownerLog.items.filter((it) => it.kind === 'artifact');
check(ownerArtifacts.length === 1 && ownerArtifacts[0].refs.hash === artifactHash, 'artifact 留痕 hash 应等于真实下载卡 hash');
const routeItems = ownerLog.items.filter((it) => it.kind === 'route');
const claimItems = ownerLog.items.filter((it) => it.kind === 'claim');
check(routeItems.every((it) => it.source === 'chat.route' && it.refs.turnId && it.refs.reasonCode && it.refs.decision && it.refs.routeId), 'route 字段契约不完整');
check(claimItems.every((it) => it.source === 'chat.claim' && it.refs.claim && typeof it.refs.corrected === 'boolean'), 'claim 字段契约不完整');
check(claimItems.some((it) => it.refs.claim === '记下了' && it.refs.kind === 'memory' && it.refs.corrected === true), '应有 memory claim 记下了');
check(claimItems.some((it) => it.refs.kind === 'output_guard' && String(it.refs.claim).includes('g7.internal_guide')), '应有 guard claim g7.internal_guide');
check(ownerArtifacts[0].summary === '生成产物：文档（' + artifactHash.slice(0, 12) + '）', 'artifact summary 模板不符: ' + ownerArtifacts[0].summary);
check(ownerArtifacts[0].refs.artifactKind === 'document' && ownerArtifacts[0].refs.hash === artifactHash, 'artifact refs 不符');
check(ownerArtifacts[0].refs.turnId === 'ev-turn-artifact-1' && ownerArtifacts[0].refs.conversationId === 'ev-conv-4', 'artifact 应带轮次关联 turnId/conversationId');

// 读口：collectJudgments（真实 env=临时目录）+ GET 路由（owner 会话注入）按 kind/limit 读。
const collect = (actor, opts = {}) => collectJudgments(actor, opts);
const deps = (actor) => ({ ownerSession: () => ({ ok: true, actor, headers: {} }), judgments: (a, o) => collect(a, o) });
const get = async (actor, query) => { const res = getJudgments(new Request('http://local/api/tomorrow/judgments' + query), {}, deps(actor)); return { status: res.status, body: await res.json() }; };
const routeLimited = await get(OWNER, '?kind=route&limit=2');
check(routeLimited.status === 200 && routeLimited.body.kind === 'route' && routeLimited.body.count === 2 && routeLimited.body.total === 3, 'GET ?kind=route&limit=2 不符: ' + JSON.stringify({ status: routeLimited.status, body: routeLimited.body && { kind: routeLimited.body.kind, count: routeLimited.body.count, total: routeLimited.body.total } }));
check(routeLimited.body.items.every((it) => it.kind === 'route'), 'route 过滤混入其它 kind');
const claimAll = await get(OWNER, '?kind=claim');
check(claimAll.status === 200 && claimAll.body.total === 2 && claimAll.body.items.every((it) => it.kind === 'claim'), 'GET ?kind=claim 不符');
const artAll = await get(OWNER, '?kind=artifact');
check(artAll.status === 200 && artAll.body.total === 1 && artAll.body.items[0].refs.hash === artifactHash, 'GET ?kind=artifact 不符');
const otherRead = await get(OTHER, '?kind=route');
check(otherRead.status === 200 && otherRead.body.total === 1 && otherRead.body.items[0].refs.turnId === 'ev-turn-other-1', 'OTHER 读口应只见自己的 1 条 route');
const badKind = await get(OWNER, '?kind=nope');
check(badKind.status === 400 && badKind.body.code === 'demo.invalid_input', '非法 kind 应 400');
check(routeLimited.body.limitations.some((l) => /intent\.route/.test(l)) && !routeLimited.body.limitations.some((l) => /未落盘|claim 0 条/.test(l)), 'limitations 应已按新事实更新');

// ── 证据报告 ────────────────────────────────────────────────────────────────────────────────────
const evidence = {
  generatedAt: new Date().toISOString(),
  owner: OWNER,
  other: OTHER,
  evidenceDir: dir,
  judgmentsPath: judgmentLogPath(process.env),
  judgmentsFileExists: fs.existsSync(judgmentLogPath(process.env)),
  judgmentKinds: [...JUDGMENT_KINDS],
  turns,
  ownerTally,
  otherTally,
  artifact: ownerArtifacts[0],
  routeSamples: routeItems.map((it) => ({ summary: it.summary, refs: it.refs, basis: it.basis, source: it.source })),
  claimSamples: claimItems.map((it) => ({ summary: it.summary, refs: it.refs, basis: it.basis, source: it.source })),
  filters: {
    'kind=route&limit=2': { status: routeLimited.status, kind: routeLimited.body.kind, total: routeLimited.body.total, count: routeLimited.body.count, kinds: [...new Set(routeLimited.body.items.map((it) => it.kind))] },
    'kind=claim': { status: claimAll.status, total: claimAll.body.total, count: claimAll.body.count, claims: claimAll.body.items.map((it) => it.refs.claim) },
    'kind=artifact': { status: artAll.status, total: artAll.body.total, count: artAll.body.count, hash: artAll.body.items[0].refs.hash, summary: artAll.body.items[0].summary },
    'kind=nope': { status: badKind.status, code: badKind.body.code },
    otherRouteOnly: { status: otherRead.status, total: otherRead.body.total, turnIds: otherRead.body.items.map((it) => it.refs.turnId) },
  },
  limitations: JUDGMENT_LIMITATIONS,
};
const reportPath = path.join(dir, 'judgment-capture-evidence.json');
fs.writeFileSync(reportPath, JSON.stringify(evidence, null, 2), 'utf8');
console.log('P1-E 判断留痕接管线证据（临时副本；fakefetch；不联网）');
console.log('EVIDENCE_DIR=' + dir);
console.log('JUDGMENTS_PATH=' + evidence.judgmentsPath);
console.log('REPORT_PATH=' + reportPath);
console.log(JSON.stringify({
  ownerTally, otherTally,
  turns: turns.map((t) => ({ turnId: t.turnId, label: t.label, events: t.events, modelCalls: t.modelCalls })),
  artifact: { summary: evidence.artifact.summary, refs: evidence.artifact.refs, basis: evidence.artifact.basis },
  routeSamples: evidence.routeSamples.map((r) => r.summary),
  claimSamples: evidence.claimSamples.map((r) => r.summary),
  filters: evidence.filters,
}, null, 2));
try { globalThis.__todaySqlite?.close?.(); } catch { /* ignore */ }
process.exit(0);
