// P1-E 判断留痕接管线（2026-12-14）：聊天管线真实判断 → judgments.json → GET /api/tomorrow/judgments。
// 覆盖：
//   ① route：prepareReply 规则路由（event）→ generateReply emit intent.route → kind=route（枚举/依据/无用户原文/不改 SSE）；
//   ② claim：chat.claim（模型空口「记下了」→ 枚举 code）与 chat.guard（输出守卫 → g7.* code）→ kind=claim（只存枚举摘要）；
//   ③ artifact：generate_document 工具成功（无 artifact.created 事件也从 result.data 取 hash）、确定性工作产物（artifact.created）、
//      artifact_generate 工具 → kind=artifact（hash/模板/文档/来源数/缺口/版本，不存标题/正文）；
//   ④ 读口：collect 合并新 kind、owner 隔离、kind/limit 过滤、API 白名单自动跟随、limitations 不再说 claim 0/路由未落盘；
//   ⑤ 有界（summary≤300/refs≤200/basis≤8）、脱敏（动态 claim 归一固定码）、fail-open（存储坏/写入抛错不影响生成）、
//      同轮重试幂等（同 owner+turn+claim/hash 只记一条；换 turn 仍各记一条）。
// 全部在 os.tmpdir() 临时 STORE_DATA_DIR 内，脚本化 fetch（不联网、不调真模型），不写仓库 data/、不写生产。
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'judgment-capture-'));
const STORE_DIR = path.join(dir, 'store');
fs.mkdirSync(STORE_DIR, { recursive: true });
Object.assign(process.env, {
  STORE_DATA_DIR: STORE_DIR,
  REAL_MODEL_ENABLED: '1',
  DEEPSEEK_BASE_URL: 'https://provider.invalid',
  DEEPSEEK_API_KEY: 'sk-judgment-capture-stub',
  TOMORROW_CHAT_TOOL_LOOP: '1',
});
delete process.env.TOMORROW_CHAT_NATIVE_STREAM;
delete process.env.TOMORROW_CHAT_HANDOFF;
delete process.env.TOMORROW_BILLING_ENABLED;
delete process.env.TOMORROW_QUALITY_V1;
delete process.env.TOMORROW_PROMPT_PREFIX_CACHE;
delete process.env.TOMORROW_MEMORY_AUTO_COMMIT;

const { createMemoryStore } = await import('./memory.js');
const { generateReply, prepareReply } = await import('./chat/reply.js');
const {
  JUDGMENT_KINDS, JUDGMENT_SUMMARY_MAX, readJudgmentLog, resetJudgmentCaptureDedupe, captureChatJudgmentEvent,
} = await import('./judgmentLog.js');
const { collectJudgments, JUDGMENT_LIMITATIONS } = await import('./application/judgments.js');
const { GET: getJudgments } = await import('../../app/api/tomorrow/judgments/route.js');

const memoryStore = createMemoryStore({ filePath: path.join(dir, 'memory.json'), now: () => Date.parse('2026-12-14T10:00:00Z'), fts: false });
const OWNER_A = 'cap-owner-a';
const OWNER_B = 'cap-owner-b';

beforeEach(() => { resetJudgmentCaptureDedupe(); });
after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } });

const sys = (content) => ({ role: 'system', content });
const usr = (content) => ({ role: 'user', content });
const replySignal = () => new AbortController().signal;
const collectDeps = {
  env: process.env,
  store: memoryStore,
  tasks: [], taskEvents: [], runs: [], agentTasks: [], runLedger: [], scheduleEvents: [],
  workArtifacts: [], verifierRows: [],
};
const collectFor = (actor, opts = {}) => collectJudgments(actor, { ...collectDeps, logEntries: undefined, ...opts });
const session = (actor) => ({ ok: true, actor, headers: {} });
const routeGet = async (actor, query) => {
  const res = getJudgments(new Request('http://local/api/tomorrow/judgments' + query), {},
    { ownerSession: () => session(actor), judgments: (a, o) => collectFor(a, o) });
  return { status: res.status, body: await res.json() };
};
const itemsOf = (actor, kind) => readJudgmentLog(actor).items.filter((it) => !kind || it.kind === kind);

// 脚本化模型：按调用序号返回 OpenAI 形状；只允许 provider.invalid，防真联网。
function mockModel(t, responses) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(String(url), 'https://provider.invalid/chat/completions', '只允许脚本化模型替身');
    const body = options && typeof options.body === 'string' ? JSON.parse(options.body) : null;
    calls.push(body);
    assert.equal(typeof responses, 'function', 'must be function');
    return Response.json(responses(calls.length, body));
  });
  return calls;
}
const textResp = (content) => ({ choices: [{ message: { content } }], usage: { prompt_tokens: 8, completion_tokens: 3 } });
const toolResp = (name, args, id = 'call-1') => ({
  choices: [{ message: { content: '', tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }],
  usage: { prompt_tokens: 8, completion_tokens: 3 },
});

function handcraftedReply({ actor, turnId, conversationId = 'cap-conv', user = '你好', tools = undefined, toolContext = null, intent = null } = {}) {
  return {
    messages: [sys('测试人格'), usr(user)],
    maxTokens: 256,
    model: { requestMode: 'real' },
    tools,
    included: [],
    questions: [],
    toolContext,
    thinking: false,
    intent: intent || { ok: true, intent: 'chat', decision: 'route', target: 'chat.plain', reasonCode: 'ak7-chat-fallback', confidence: 'high', asks: [], formatHint: null, memoryKind: null, routeId: 'rt-handcrafted' },
    workMeta: { actor, turnId, conversationId },
  };
}

// ── ① route ─────────────────────────────────────────────────────────────────────────────────────
test('P1-E route：规则意图路由 → intent.route + judgments kind=route（枚举/依据/无用户原文/不改 SSE/owner 隔离）', async (t) => {
  const secret = '明天下午三点去协和医院复查甲状腺';
  const events = [];
  const reply = prepareReply({
    history: [usr(secret)], noTools: true, taskTurns: null, replay: null, memory: null, thinking: false,
    toolContext: { runWorkAction: async () => ({ ok: true, kind: 'event', events: [], receiptText: '已记到日程。' }) },
    workMeta: { actor: OWNER_A, turnId: 'cap-turn-route-1', conversationId: 'cap-conv-1' },
  });
  assert.equal(reply.ok, true);
  assert.equal(reply.intent.intent, 'event');
  assert.equal(reply.intent.decision, 'route');
  assert.equal(reply.intent.reasonCode, 'ak7-event-time');
  assert.equal(reply.workMeta && reply.workMeta.turnId, 'cap-turn-route-1', 'prepareReply 带回内部 workMeta 供留痕 refs/去重');
  // 规则路由不调模型：若调用 fetch 直接失败。
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('规则路由不得调用模型'); });
  const out = await generateReply({ actor: OWNER_A, reply, signal: replySignal(), dispatch: null, emit: (e, d) => events.push([e, d]), onUsage: () => {} });
  assert.equal(out.ok, true);
  assert.match(out.text, /已记到日程/);

  // SSE 既有事件名/字段/顺序不变：仍只有 intent.route + message.delta，无新增 judgment/leak 事件；
  // intent.route 的载荷与 reply.intent 逐字段一致（捕获不改事件）。
  const names = events.map(([e]) => e);
  assert.deepEqual([...new Set(names)], ['intent.route', 'message.delta']);
  assert.equal(names.filter((n) => n === 'intent.route').length, 1);
  const routeEv = events.find(([e]) => e === 'intent.route')[1];
  assert.deepEqual(routeEv, { ...reply.intent });
  assert.ok(!JSON.stringify(events).includes('协和'), 'SSE 本来就不含用户原文（只路由元数据）');

  const routes = itemsOf(OWNER_A, 'route');
  assert.equal(routes.length, 1);
  const it = routes[0];
  assert.equal(it.source, 'chat.route');
  assert.equal(it.summary, '意图路由 → event（ak7-event-time；高置信；命中规则 ak7-event-time（一次性时间 + 事件动作 → 建日程，不建任务））');
  assert.ok(it.summary.length <= JUDGMENT_SUMMARY_MAX);
  assert.deepEqual(it.refs, {
    target: 'events.create', decision: 'route', reasonCode: 'ak7-event-time', routeId: reply.intent.routeId,
    turnId: 'cap-turn-route-1', conversationId: 'cap-conv-1', confidence: 'high', intent: 'event',
    hop: 0, maxHops: 3,
  });
  assert.ok(it.basis.includes('规则：ak7-event-time'));
  assert.ok(it.basis.includes('目标：events.create'));
  assert.ok(it.basis.includes('决策：route'));
  assert.ok(it.basis.includes('置信：high'));
  assert.ok(it.basis.some((b) => b.startsWith('理由：')));
  assert.ok(it.basis.length <= 8);
  assert.equal(Object.hasOwn(it, 'actor'), false, '读口不回传 actor');
  const blob = JSON.stringify(itemsOf(OWNER_A));
  assert.equal(blob.includes('协和'), false, '不存用户原文');
  assert.equal(blob.includes('甲状腺'), false, '不存用户原文');
  assert.equal(blob.includes('复查'), false, '路由理由不夹带用户原文');

  // owner 隔离：另一个 actor 读不到。
  assert.equal(readJudgmentLog(OWNER_B).items.length, 0);
  assert.equal(itemsOf(OWNER_B, 'route').length, 0);
});

// ── ② claim / guard ─────────────────────────────────────────────────────────────────────────────
test('P1-E claim：chat.claim 只落 claim code/corrected/kind 枚举摘要，不存用户原文/回复正文', async (t) => {
  const secretUser = '我最近在偷偷准备跳槽去火星';
  const events = [];
  const reply = handcraftedReply({ actor: OWNER_A, turnId: 'cap-turn-claim-1', conversationId: 'cap-conv-claim', user: secretUser });
  mockModel(t, () => textResp('好的，记下了'));
  const out = await generateReply({ actor: OWNER_A, reply, signal: replySignal(), dispatch: null, emit: (e, d) => events.push([e, d]), onUsage: () => {} });
  assert.equal(out.ok, true);
  const claimEv = events.filter(([e]) => e === 'chat.claim').map(([, d]) => d);
  assert.equal(claimEv.length, 1);
  assert.deepEqual(claimEv[0], { claim: '记下了', corrected: true, kind: 'memory' });
  assert.ok(!events.some(([e]) => e === 'chat.guard'));

  const claims = itemsOf(OWNER_A, 'claim');
  assert.equal(claims.length, 1);
  const it = claims[0];
  assert.equal(it.source, 'chat.claim');
  assert.equal(it.summary, '声明纠正：记下了（corrected）');
  assert.deepEqual(it.refs, { claim: '记下了', corrected: true, kind: 'memory', routeId: reply.intent.routeId, turnId: 'cap-turn-claim-1', conversationId: 'cap-conv-claim' });
  assert.deepEqual(it.basis, ['claim:记下了', 'corrected:true', 'kind:memory']);
  const blob = JSON.stringify(itemsOf(OWNER_A));
  assert.equal(blob.includes('跳槽'), false, '不存用户原文');
  assert.equal(blob.includes('火星'), false, '不存用户原文');
  assert.equal(blob.includes('好的，'), false, '不存回复正文');
  assert.ok(!blob.includes('这条还没长期记住'), '不存更正正文');
  assert.ok(it.summary.length <= JUDGMENT_SUMMARY_MAX);
});

test('P1-E guard：chat.guard（G7 输出守卫）落 kind=claim，只含 g7.* 枚举码/计数，不存回复正文', async (t) => {
  const events = [];
  const reply = handcraftedReply({ actor: OWNER_A, turnId: 'cap-turn-guard-1', conversationId: 'cap-conv-guard', user: '今天天气怎么样' });
  // 说明：<tool_call> 在 visibleChunks 已先被剥掉（走不到 G7）；内部引导串（【意图路由·/【说话风格：）
  // 不会被 visibleChunks 处理，是真实会触发 G7 chat.guard 的路径。
  mockModel(t, () => textResp('普通回答【意图路由·文档】继续【说话风格：直接】尾部'));
  const out = await generateReply({ actor: OWNER_A, reply, signal: replySignal(), dispatch: null, emit: (e, d) => events.push([e, d]), onUsage: () => {} });
  assert.equal(out.ok, true);
  const guardEv = events.filter(([e]) => e === 'chat.guard').map(([, d]) => d);
  assert.equal(guardEv.length, 1);
  assert.equal(guardEv[0].filtered, true);
  assert.ok(guardEv[0].violations.some((v) => v.code === 'g7.internal_guide'));

  const claims = itemsOf(OWNER_A, 'claim').filter((x) => x.refs.kind === 'output_guard');
  assert.equal(claims.length, 1);
  const it = claims[0];
  assert.equal(it.source, 'chat.claim');
  assert.equal(it.summary, '输出守卫：g7.internal_guide（filtered=true）');
  assert.equal(it.refs.claim, 'g7.internal_guide');
  assert.equal(it.refs.corrected, true);
  assert.equal(it.refs.kind, 'output_guard');
  assert.equal(it.refs.guards, 'G7');
  assert.equal(it.refs.violationCount, 2);
  assert.equal(it.refs.turnId, 'cap-turn-guard-1');
  assert.equal(it.refs.conversationId, 'cap-conv-guard');
  assert.ok(it.basis.includes('claim:g7.internal_guide'));
  assert.ok(it.basis.includes('filtered:true'));
  const blob = JSON.stringify(itemsOf(OWNER_A));
  assert.equal(blob.includes('普通回答'), false, '不存回复正文');
  assert.equal(blob.includes('尾部'), false, '不存回复正文');
  assert.equal(blob.includes('文档'), false, '不存被摘除片段内容');
});

// ── ③ artifact ──────────────────────────────────────────────────────────────────────────────────
test('P1-E artifact（generate_document）：无 artifact.created 事件也从工具结果取 hash 落盘；不存标题/正文；同轮重试不重复', async (t) => {
  const HASH = 'a'.repeat(64);
  const secretTitle = '机密标题-季度规划';
  const secretBody = '# 机密正文\n这里是不该进留痕的正文';
  const docArgs = { title: secretTitle, markdown: secretBody };
  let docCalls = 0;
  const toolContext = {
    generateDocument: async (args) => {
      docCalls += 1;
      assert.equal(args.title, secretTitle);
      return {
        ok: true, filename: 'plan.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        buffer: Buffer.from('docx-bytes'), hash: HASH, downloadUrl: '/api/generate/v1/artifacts/' + HASH,
        previewUrl: null, docId: 'doc-cap-1', docVersion: 2,
      };
    },
  };
  const reply = handcraftedReply({
    actor: OWNER_A, turnId: 'cap-turn-art-1', conversationId: 'cap-conv-art',
    user: '帮我写一份文档', toolContext,
    tools: [{ type: 'function', function: { name: 'generate_document', description: '生成文档', parameters: { type: 'object', properties: {} } } }],
  });
  const events = [];
  mockModel(t, (i) => (i === 1 ? toolResp('generate_document', docArgs, 'call-doc-1') : textResp('文档已经准备好了。')));
  const out = await generateReply({ actor: OWNER_A, reply, signal: replySignal(), dispatch: null, emit: (e, d) => events.push([e, d]), onUsage: () => {} });
  assert.equal(out.ok, true);
  assert.equal(docCalls, 1);
  assert.ok(out.text.includes('【文件】plan.docx｜/api/generate/v1/artifacts/' + HASH), '真实下载卡照常补');
  // 关键：generate_document 没有 artifact.created 事件；留痕来自 runTools 的真实 result.data。
  assert.equal(events.some(([e]) => e === 'artifact.created'), false);
  assert.ok(events.some(([e]) => e === 'tool.result'));

  const arts = itemsOf(OWNER_A, 'artifact');
  assert.equal(arts.length, 1);
  const it = arts[0];
  assert.equal(it.source, 'chat.artifact');
  assert.equal(it.summary, '生成产物：文档（' + HASH.slice(0, 12) + '）');
  assert.deepEqual(it.refs, { hash: HASH, artifactKind: 'document', docId: 'doc-cap-1', docVersion: 2, turnId: 'cap-turn-art-1', conversationId: 'cap-conv-art' });
  assert.ok(it.basis.includes('模板：文档'));
  assert.ok(it.basis.includes('文档：doc-cap-1 v2'));
  assert.ok(it.basis.length <= 8);
  const blob = JSON.stringify(itemsOf(OWNER_A));
  assert.equal(blob.includes(secretTitle), false, '不存标题原文');
  assert.equal(blob.includes('机密正文'), false, '不存正文');
  assert.equal(blob.includes('docx-bytes'), false, '不存产物字节');

  // 同轮重试幂等：同 reply 再跑一次，仍只 1 条 artifact。
  const before = itemsOf(OWNER_A, 'artifact').length;
  mockModel(t, (i) => (i === 1 ? toolResp('generate_document', docArgs, 'call-doc-2') : textResp('文档已经准备好了。')));
  const out2 = await generateReply({ actor: OWNER_A, reply, signal: replySignal(), dispatch: null, emit: () => {}, onUsage: () => {} });
  assert.equal(out2.ok, true);
  assert.equal(docCalls, 2, '工具确实又执行了一次（留痕去重不改工具执行）');
  assert.equal(itemsOf(OWNER_A, 'artifact').length, before, '同 owner+turn+hash 只记一条');
});

test('P1-E artifact（确定性工作产物 + artifact_generate 工具）：模板/来源数/缺口/版本入 basis；不存标题', async (t) => {
  const HASH_RULE = 'b'.repeat(64);
  // (a) 规则分支 workAction artifact：worked.artifact 字段最全（sourcesCount + template + gaps + docId/docVersion + taskId）。
  const events = [];
  const toolContext = {
    runWorkAction: async ({ kind }) => {
      assert.equal(kind, 'artifact');
      return {
        ok: true, kind: 'artifact',
        artifact: {
          hash: HASH_RULE, kind: 'document', template: 'proposal', title: '绝密客户提案标题', filename: 'proposal.docx',
          downloadUrl: '/api/generate/v1/artifacts/' + HASH_RULE, gaps: [{ sectionId: 'pricing', need: '报价' }],
          sourcesCount: 3, docId: 'doc-cap-2', docVersion: 2, taskId: 'task-cap-9', projectId: 'proj-cap-1',
        },
        events: [{
          event: 'artifact.created',
          data: {
            object: 'artifact', hash: HASH_RULE, template: 'proposal', title: '绝密客户提案标题', kind: 'document',
            downloadUrl: '/api/generate/v1/artifacts/' + HASH_RULE, gaps: [{ sectionId: 'pricing', need: '报价' }],
            docId: 'doc-cap-2', docVersion: 2,
          },
        }],
        receiptText: '已生成「绝密客户提案标题」：proposal.docx。\n\n【文件】proposal.docx｜/api/generate/v1/artifacts/' + HASH_RULE,
      };
    },
  };
  // R7 P1-A：常见关键词默认走模型；本条验证规则模板分支的留痕契约 → 用显式模板（脚手架）请求。
  const reply = prepareReply({
    history: [usr('用提案模板给客户提案生成一份提案文档')], noTools: true, taskTurns: null, replay: null, memory: null, thinking: false,
    toolContext, workMeta: { actor: OWNER_B, turnId: 'cap-turn-art-rule', conversationId: 'cap-conv-b' },
  });
  assert.equal(reply.workAction.kind, 'artifact');
  const out = await generateReply({ actor: OWNER_B, reply, signal: replySignal(), dispatch: null, emit: (e, d) => events.push([e, d]), onUsage: () => {} });
  assert.equal(out.ok, true);
  assert.equal(events.filter(([e]) => e === 'artifact.created').length, 1, 'artifact.created 事件照发且只照发 1 次');
  assert.ok(events.some(([e]) => e === 'intent.route'));

  const routes = itemsOf(OWNER_B, 'route');
  assert.equal(routes.length, 1);
  assert.equal(routes[0].refs.target, 'documents.generate');
  assert.equal(routes[0].refs.turnId, 'cap-turn-art-rule');
  const arts = itemsOf(OWNER_B, 'artifact');
  assert.equal(arts.length, 1, 'worked.artifact 直接捕获 + artifact.created 事件同轮去重 → 1 条');
  const it = arts[0];
  assert.equal(it.summary, '生成产物：proposal（' + HASH_RULE.slice(0, 12) + '）');
  assert.deepEqual(it.refs, {
    hash: HASH_RULE, template: 'proposal', artifactKind: 'document', docId: 'doc-cap-2',
    taskId: 'task-cap-9', projectId: 'proj-cap-1', docVersion: 2, turnId: 'cap-turn-art-rule', conversationId: 'cap-conv-b',
  });
  assert.ok(it.basis.includes('模板：proposal'));
  assert.ok(it.basis.includes('来源：3 条'));
  assert.ok(it.basis.includes('缺口：1 项'));
  assert.ok(it.basis.includes('文档：doc-cap-2 v2'));
  assert.equal(JSON.stringify(itemsOf(OWNER_B)).includes('绝密客户提案标题'), false, '不存标题原文');

  // (b) artifact_generate 工具：result.data 丢了 kind/sourcesCount，仍按 hash/template/gaps/docId/docVersion 落盘，细节从模板族反推。
  const HASH_TOOL = 'c'.repeat(64);
  const toolReply = handcraftedReply({
    actor: OWNER_B, turnId: 'cap-turn-art-tool', conversationId: 'cap-conv-b2', user: '帮我做个周报',
    toolContext: {
      generateWorkArtifact: async () => ({
        ok: true, hash: HASH_TOOL, kind: 'document', template: 'weekly', title: '绝密周报标题', filename: 'weekly.docx',
        downloadUrl: '/api/generate/v1/artifacts/' + HASH_TOOL, previewUrl: null,
        gaps: [{ sectionId: 'this-week', need: '本周进展' }], docId: 'doc-cap-3', docVersion: 1, sourcesCount: 4,
      }),
    },
    tools: [{ type: 'function', function: { name: 'artifact_generate', description: '生成结构化产物', parameters: { type: 'object', properties: {} } } }],
  });
  const toolEvents = [];
  mockModel(t, (i) => (i === 1
    ? toolResp('artifact_generate', { kind: 'document', template: 'weekly', title: '绝密周报标题' }, 'call-art-1')
    : textResp('周报已经生成。')));
  const out2 = await generateReply({ actor: OWNER_B, reply: toolReply, signal: replySignal(), dispatch: null, emit: (e, d) => toolEvents.push([e, d]), onUsage: () => {} });
  assert.equal(out2.ok, true);
  assert.equal(toolEvents.filter(([e]) => e === 'artifact.created').length, 1);
  const toolArts = itemsOf(OWNER_B, 'artifact').filter((x) => x.refs.hash === HASH_TOOL);
  assert.equal(toolArts.length, 1);
  assert.equal(toolArts[0].summary, '生成产物：weekly（' + HASH_TOOL.slice(0, 12) + '）');
  assert.equal(toolArts[0].refs.template, 'weekly');
  assert.equal(toolArts[0].refs.artifactKind, 'document');
  assert.equal(toolArts[0].refs.docId, 'doc-cap-3');
  assert.equal(toolArts[0].refs.docVersion, 1);
  assert.ok(toolArts[0].basis.includes('模板：weekly'));
  assert.ok(toolArts[0].basis.includes('缺口：1 项'));
  assert.ok(toolArts[0].basis.includes('文档：doc-cap-3 v1'));
  assert.equal(toolArts[0].basis.some((b) => b.startsWith('来源：')), false, '工具结果未回传 sourcesCount 时不臆造来源数');
  assert.equal(JSON.stringify(itemsOf(OWNER_B)).includes('绝密周报标题'), false, '不存标题原文');
});

// ── ④ 读口：合并/隔离/过滤/白名单/limitations ───────────────────────────────────────────────────
test('P1-E 读口：collect 合并 route/claim/artifact 新 kind；owner 隔离；kind/limit 过滤；API 白名单跟随；limitations 更新', async () => {
  assert.deepEqual([...JUDGMENT_KINDS], ['memory', 'task', 'event', 'artifact', 'claim', 'verifier', 'route'], '旧 6 种保留，只增 route');
  const SEED = 'cap-filter-owner';
  const OTHER = 'cap-filter-other';
  const seed = (event, data, turnId, routeId) => {
    const res = captureChatJudgmentEvent(SEED, event, data, { turnId, conversationId: 'conv-filter', routeId });
    assert.equal(res.ok, true, 'seed ' + event + ': ' + JSON.stringify(res));
  };
  const routeData = (code, target) => ({ ok: true, intent: 'event', decision: 'route', target, reasonCode: code, confidence: 'high', reason: '命中规则 ' + code, routeId: 'rt-' + code });
  seed('intent.route', routeData('ak7-event-time', 'events.create'), 'seed-route-1', 'rt-seed-1');
  seed('intent.route', routeData('ak7-event-reminder', 'events.create'), 'seed-route-2', 'rt-seed-2');
  seed('route.failed', { target: null, reasonCode: 'ak7-hop-limit-exceeded', reason: '路由链深 hop=9 已超过部署端上限', routeId: 'rt-seed-3' }, 'seed-route-3', 'rt-seed-3');
  seed('chat.claim', { claim: 'artifact_unbacked', corrected: true }, 'seed-claim-1', 'rt-seed-1');
  seed('chat.guard', { guards: ['G7'], violations: [{ code: 'g7.tool_syntax' }, { code: 'g7.tool_syntax' }, { code: 'g7.internal_guide' }], filtered: true }, 'seed-claim-2', 'rt-seed-1');
  seed('artifact.created', { hash: 'd'.repeat(64), kind: 'visual', template: 'timeline', gaps: [{ sectionId: 'x' }], docId: 'doc-v' }, 'seed-art-1', 'rt-seed-1');
  const otherRes = captureChatJudgmentEvent(OTHER, 'chat.claim', { claim: 'task_capability_denied', corrected: true }, { turnId: 'other-claim-1', conversationId: 'other-conv' });
  assert.equal(otherRes.ok, true);

  const all = collectFor(SEED);
  assert.equal(all.ok, true);
  const body = all.body;
  assert.equal(body.object, 'judgments');
  assert.equal(body.total, 6);
  assert.equal(body.count, 6);
  assert.equal(body.counts.route, 3);
  assert.equal(body.counts.claim, 2);
  assert.equal(body.counts.artifact, 1);
  for (const k of JUDGMENT_KINDS) assert.equal(typeof body.counts[k], 'number');
  for (const it of body.items) {
    assert.ok(JUDGMENT_KINDS.includes(it.kind));
    assert.equal(typeof it.at, 'string');
    assert.ok(it.summary.length > 0 && it.summary.length <= 300);
    assert.equal(typeof it.refs, 'object');
    assert.ok(Array.isArray(it.basis) && it.basis.length <= 8);
    assert.equal(typeof it.source, 'string');
    assert.equal(Object.hasOwn(it, 'actor'), false);
  }
  // route.failed：失败摘要用固定中文说明，不把 dynamic reason 带进留痕；decision/routeId/turnId 仍在。
  const failed = body.items.find((it) => it.kind === 'route' && it.refs.reasonCode === 'ak7-hop-limit-exceeded');
  assert.ok(failed);
  assert.ok(failed.summary.startsWith('意图路由失败 → route_failed（ak7-hop-limit-exceeded；'));
  assert.ok(failed.basis.includes('理由：路由链深超过部署端上限（超限拒绝，不继续转发）'));
  assert.equal(failed.refs.turnId, 'seed-route-3');
  // guard 去重了重复 violation code。
  const guardClaim = body.items.find((it) => it.kind === 'claim' && it.refs.kind === 'output_guard');
  assert.ok(guardClaim);
  assert.equal(guardClaim.refs.claim, 'g7.tool_syntax,g7.internal_guide');
  assert.equal(guardClaim.refs.violationCount, 3);
  // owner 隔离：别人只看到自己的 1 条 claim，看不到 SEED 的任何记录。
  const otherBody = collectFor(OTHER).body;
  assert.equal(otherBody.total, 1);
  assert.equal(otherBody.counts.claim, 1);
  assert.equal(otherBody.counts.route, 0);
  assert.equal(JSON.stringify(otherBody.items).includes('cap-filter-owner'), false);
  assert.equal(JSON.stringify(body.items).includes('task_capability_denied'), false);

  // collect kind/limit 过滤。
  const routeOnly = collectFor(SEED, { kind: 'route', limit: 2 });
  assert.equal(routeOnly.body.kind, 'route');
  assert.equal(routeOnly.body.total, 3);
  assert.equal(routeOnly.body.count, 2);
  assert.ok(routeOnly.body.items.every((it) => it.kind === 'route'));
  assert.equal(routeOnly.body.counts.claim, 2, 'counts 是全量口径，不受 kind 过滤影响');
  const claimOnly = collectFor(SEED, { kind: 'claim' });
  assert.equal(claimOnly.body.total, 2);
  assert.ok(claimOnly.body.items.every((it) => it.kind === 'claim'));
  const artOnly = collectFor(SEED, { kind: 'artifact' });
  assert.equal(artOnly.body.total, 1);
  assert.equal(artOnly.body.items[0].source, 'chat.artifact');
  assert.equal(artOnly.body.items[0].refs.hash, 'd'.repeat(64));
  assert.equal(collectFor(SEED, { kind: 'route', limit: 9999 }).body.limit, 500, 'limit 上限 500');
  assert.deepEqual(collectFor(SEED, { kind: 'not-a-kind' }), { ok: false, code: 'invalid_input', message: 'kind 必须是 ' + JUDGMENT_KINDS.join(' / ') });

  // HTTP 读口：kind=route|claim|artifact 可读；limit 透传；非法 kind 400。
  const rRoute = await routeGet(SEED, '?kind=route&limit=2');
  assert.equal(rRoute.status, 200);
  assert.equal(rRoute.body.object, 'judgments');
  assert.equal(rRoute.body.kind, 'route');
  assert.equal(rRoute.body.total, 3);
  assert.equal(rRoute.body.count, 2);
  assert.ok(rRoute.body.items.every((it) => it.kind === 'route'));
  const rClaim = await routeGet(SEED, '?kind=claim&limit=1');
  assert.equal(rClaim.status, 200);
  assert.equal(rClaim.body.kind, 'claim');
  assert.equal(rClaim.body.total, 2);
  assert.equal(rClaim.body.count, 1);
  assert.equal(rClaim.body.items[0].kind, 'claim');
  const rArt = await routeGet(SEED, '?kind=artifact');
  assert.equal(rArt.status, 200);
  assert.equal(rArt.body.kind, 'artifact');
  assert.equal(rArt.body.total, 1);
  assert.equal(rArt.body.items[0].refs.hash, 'd'.repeat(64));
  const rBad = await routeGet(SEED, '?kind=judgment');
  assert.equal(rBad.status, 400);
  assert.equal(rBad.body.code, 'demo.invalid_input');
  assert.match(rBad.body.message, /route/);

  // limitations 按新事实更新：不再说 claim 0 条/路由未落盘，不再出现误导旧口径。
  const lim = body.limitations.join('\n');
  assert.match(lim, /chat\.claim/);
  assert.match(lim, /SSE/);
  assert.match(lim, /intent\.route/);
  assert.match(lim, /judgments\.json/);
  assert.match(lim, /任务改期无独立历史表/);
  assert.equal(/claim 0 条/.test(lim), false, '旧「claim 0 条」误导文案已移除');
  assert.equal(/未落盘/.test(lim), false, '旧「路由未落盘」误导文案已移除');
  assert.ok(JUDGMENT_LIMITATIONS.length >= 6);
  assert.equal(collectFor(SEED).body.limitations.some((l) => /本次读取失败/.test(l)), false, '读取无错误');
});

// ── ⑤ 有界/脱敏/fail-open/幂等 ─────────────────────────────────────────────────────────────────
test('P1-E 有界脱敏：summary≤300、refs 标量≤200、basis≤8 条；动态 claim 归一固定码，不带回复片段', () => {
  const actor = 'cap-bound-owner';
  const longReason = '很长的规则理由'.repeat(80);
  const r1 = captureChatJudgmentEvent(actor, 'intent.route', {
    ok: true, intent: 'event', decision: 'route', target: 'events.create', reasonCode: 'ak7-event-reminder', confidence: 'high',
    reason: longReason, routeId: 'rt-bound',
  }, { turnId: 'bound-turn-1', conversationId: 'c'.repeat(500) });
  assert.equal(r1.ok, true);
  const route = itemsOf(actor, 'route')[0];
  assert.ok(route.summary.length <= JUDGMENT_SUMMARY_MAX, 'summary≤300');
  for (const v of Object.values(route.refs)) if (typeof v === 'string') assert.ok(v.length <= 200, 'refs 标量≤200: ' + v.length);
  assert.equal(route.refs.conversationId.length, 80, '超长 context 先截断到 80');
  assert.ok(route.basis.length <= 8);
  for (const b of route.basis) assert.ok(b.length <= 200, 'basis 每条≤200');

  // unbackedActionClaim 的「改到<动态文本>了」不得把任务名/日期原文原样写入；归一成固定 claim code。
  const r2 = captureChatJudgmentEvent(actor, 'chat.claim', { claim: '改到和绝密客户王总吃保密饭了', corrected: true }, { turnId: 'bound-turn-2', conversationId: 'c2' });
  assert.equal(r2.ok, true);
  const claim = itemsOf(actor, 'claim')[0];
  assert.equal(claim.refs.claim, 'unbacked_reschedule');
  assert.equal(claim.summary, '声明纠正：unbacked_reschedule（corrected）');
  assert.ok(claim.basis.includes('claim:unbacked_reschedule'));
  assert.equal(JSON.stringify(claim).includes('绝密客户'), false, '动态 claim 不存回复片段');
  assert.equal(JSON.stringify(claim).includes('王总'), false, '动态 claim 不存回复片段');

  // 已知固定 claim code 保留。
  const r3 = captureChatJudgmentEvent(actor, 'chat.claim', { claim: 'artifact_unbacked', corrected: true }, { turnId: 'bound-turn-3' });
  assert.equal(r3.ok, true);
  const known = itemsOf(actor, 'claim').find((x) => x.refs.claim === 'artifact_unbacked');
  assert.ok(known && known.summary === '声明纠正：artifact_unbacked（corrected）');

  // 无 hash / 无法解析 hash 的 artifact 不伪造记录。
  const r4 = captureChatJudgmentEvent(actor, 'artifact.created', { template: 'proposal', title: '无 hash' }, { turnId: 'bound-turn-4' });
  assert.equal(r4.ok, true);
  assert.equal(r4.skipped, true);
  assert.equal(itemsOf(actor, 'artifact').length, 0);

  // generate_visual_page 的 result.data 只有 url（无 hash）：从 /api/generate/v1/artifacts/<hash> 解析，格式名作 label。
  const VIS_HASH = 'e'.repeat(64);
  const r5 = captureChatJudgmentEvent(actor, 'artifact.generated', { filename: '绝密页面.html', url: '/api/generate/v1/artifacts/' + VIS_HASH, size: 321 },
    { turnId: 'bound-turn-5', conversationId: 'c-visual', artifactKind: 'visual' });
  assert.equal(r5.ok, true);
  const vis = itemsOf(actor, 'artifact').find((x) => x.refs.hash === VIS_HASH);
  assert.ok(vis, 'url 里的 hash 可解析并落盘');
  assert.equal(vis.summary, '生成产物：可视化页面（' + VIS_HASH.slice(0, 12) + '）');
  assert.deepEqual(vis.refs, { hash: VIS_HASH, artifactKind: 'visual', turnId: 'bound-turn-5', conversationId: 'c-visual' });
  assert.ok(vis.basis.includes('模板：可视化页面'));
  assert.equal(JSON.stringify(vis).includes('绝密页面'), false, '不存页面文件名/标题');
});

test('P1-E fail-open：存储不可用/record 抛错都不影响生成结果与 SSE；写入失败不占去重位', async (t) => {
  const actor = 'cap-fail-owner';
  const savedDir = process.env.STORE_DATA_DIR;
  const badDir = path.join(dir, 'bad-store');
  fs.mkdirSync(badDir, { recursive: true });
  fs.writeFileSync(path.join(badDir, 'judgments.json'), '{ this is not valid json', 'utf8');
  process.env.STORE_DATA_DIR = badDir;
  try {
    const events = [];
    const reply = prepareReply({
      history: [usr('明天下午3点提醒我开会')], noTools: true, taskTurns: null, replay: null, memory: null, thinking: false,
      toolContext: { runWorkAction: async () => ({ ok: true, kind: 'event', events: [], receiptText: '已记到日程。' }) },
      workMeta: { actor, turnId: 'cap-turn-fail-store', conversationId: 'cap-conv-fail' },
    });
    t.mock.method(globalThis, 'fetch', async () => { throw new Error('规则路由不得调用模型'); });
    const out = await generateReply({ actor, reply, signal: replySignal(), dispatch: null, emit: (e, d) => events.push([e, d]), onUsage: () => {} });
    assert.equal(out.ok, true, '存储坏时生成照常成功');
    assert.match(out.text, /已记到日程/);
    assert.deepEqual([...new Set(events.map(([e]) => e))], ['intent.route', 'message.delta'], 'SSE 事件序列/字段不受影响');
    assert.equal(itemsOf(actor).length, 0);
    const read = readJudgmentLog(actor);
    assert.equal(read.ok, false);
    assert.equal(read.code, 'judgment.storage_error');
  } finally {
    process.env.STORE_DATA_DIR = savedDir;
  }
  // 存储恢复后同一轮重试可补记（失败不占去重位）。
  const events2 = [];
  const reply2 = prepareReply({
    history: [usr('明天下午3点提醒我开会')], noTools: true, taskTurns: null, replay: null, memory: null, thinking: false,
    toolContext: { runWorkAction: async () => ({ ok: true, kind: 'event', events: [], receiptText: '已记到日程。' }) },
    workMeta: { actor, turnId: 'cap-turn-fail-store', conversationId: 'cap-conv-fail' },
  });
  const out2 = await generateReply({ actor, reply: reply2, signal: replySignal(), dispatch: null, emit: (e, d) => events2.push([e, d]), onUsage: () => {} });
  assert.equal(out2.ok, true);
  assert.equal(itemsOf(actor, 'route').length, 1, '存储恢复后同轮可补记 1 条');

  // record 抛错：capture 不抛，返回 fail-open 结果。
  const thrown = captureChatJudgmentEvent('cap-fail-helper', 'chat.claim', { claim: 'artifact_unbacked', corrected: true }, { turnId: 'turn-throw' }, { record: () => { throw new Error('boom'); } });
  assert.equal(thrown.ok, false);
  assert.equal(thrown.code, 'judgment.capture_failed');
  // record 返回 storage_error：不抛、不占位；随后健康写入成功，再写同轮同 claim 被去重。
  let healthy = 0;
  const healthyRecord = () => { healthy += 1; return { ok: true, item: { at: new Date().toISOString() } }; };
  const first = captureChatJudgmentEvent('cap-fail-helper', 'chat.claim', { claim: 'artifact_unbacked', corrected: true }, { turnId: 'turn-retry-ok' }, { record: () => ({ ok: false, code: 'judgment.storage_error', message: 'bad' }) });
  assert.equal(first.ok, false);
  const second = captureChatJudgmentEvent('cap-fail-helper', 'chat.claim', { claim: 'artifact_unbacked', corrected: true }, { turnId: 'turn-retry-ok' }, { record: healthyRecord });
  assert.equal(second.ok, true);
  assert.equal(healthy, 1);
  const third = captureChatJudgmentEvent('cap-fail-helper', 'chat.claim', { claim: 'artifact_unbacked', corrected: true }, { turnId: 'turn-retry-ok' }, { record: healthyRecord });
  assert.equal(third.ok, true);
  assert.equal(third.duplicate, true);
  assert.equal(healthy, 1, '已记录后同轮同 claim 不再写');
});

test('P1-E 幂等：同轮 route/claim 重试只记一条；换 turnId 仍每条 route 记 1 条', async (t) => {
  const actor = 'cap-dedupe-owner';
  const runRuleTurn = async (turnId) => {
    const events = [];
    const reply = prepareReply({
      history: [usr('明天下午3点提醒我开会')], noTools: true, taskTurns: null, replay: null, memory: null, thinking: false,
      toolContext: { runWorkAction: async () => ({ ok: true, kind: 'event', events: [], receiptText: '已记到日程。' }) },
      workMeta: { actor, turnId, conversationId: 'cap-conv-dedupe' },
    });
    const out = await generateReply({ actor, reply, signal: replySignal(), dispatch: null, emit: (e, d) => events.push([e, d]), onUsage: () => {} });
    assert.equal(out.ok, true);
    return events;
  };
  // 同一轮重试两次（同一 reply 对象 / 同一 turnId）→ route 只 1 条，SSE 照常每次发 intent.route。
  const replyOnce = prepareReply({
    history: [usr('明天下午3点提醒我开会')], noTools: true, taskTurns: null, replay: null, memory: null, thinking: false,
    toolContext: { runWorkAction: async () => ({ ok: true, kind: 'event', events: [], receiptText: '已记到日程。' }) },
    workMeta: { actor, turnId: 'cap-turn-retry-route', conversationId: 'cap-conv-dedupe' },
  });
  for (let i = 0; i < 2; i++) {
    const evs = [];
    const out = await generateReply({ actor, reply: replyOnce, signal: replySignal(), dispatch: null, emit: (e, d) => evs.push([e, d]), onUsage: () => {} });
    assert.equal(out.ok, true);
    assert.equal(evs.filter(([e]) => e === 'intent.route').length, 1, 'SSE 每次仍照发 intent.route');
  }
  assert.equal(itemsOf(actor, 'route').length, 1, '同 owner+turn+routeId 重试只记 1 条');
  // 新的 turnId（新的真实路由判定）→ 每条 route 记 1 条，不被上一条吞掉。
  await runRuleTurn('cap-turn-retry-route-2');
  assert.equal(itemsOf(actor, 'route').length, 2, '新轮次照记 1 条');

  // claim 同轮重试：模型每次都说「记下了」→ 同 turn 只记 1 条 claim。
  const mkClaimReply = (turnId) => handcraftedReply({ actor, turnId, conversationId: 'cap-conv-dedupe', user: '我最近在减肥' });
  t.mock.method(globalThis, 'fetch', async () => Response.json(textResp('好的，记下了')));
  const claimReply = mkClaimReply('cap-turn-retry-claim');
  for (let i = 0; i < 2; i++) {
    const evs = [];
    const out = await generateReply({ actor, reply: claimReply, signal: replySignal(), dispatch: null, emit: (e, d) => evs.push([e, d]), onUsage: () => {} });
    assert.equal(out.ok, true);
    assert.equal(evs.filter(([e]) => e === 'chat.claim').length, 1, 'SSE 每次仍照发 chat.claim');
  }
  assert.equal(itemsOf(actor, 'claim').length, 1, '同 owner+turn+claim 重试只记 1 条');
  const evs2 = [];
  const out2 = await generateReply({ actor, reply: mkClaimReply('cap-turn-retry-claim-2'), signal: replySignal(), dispatch: null, emit: (e, d) => evs2.push([e, d]), onUsage: () => {} });
  assert.equal(out2.ok, true);
  assert.equal(itemsOf(actor, 'claim').length, 2, '换 turnId 的新 claim 照记');
});
