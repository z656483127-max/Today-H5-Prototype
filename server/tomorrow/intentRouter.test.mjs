import assert from 'node:assert/strict';
import { test } from 'node:test';
import { routeIntent } from './intentRouter.js';

// A-K7 验收样本：四类意图正确路由 / 歧义反问 / 普通聊天不误路由 / 路由结果可解释（决策+理由）。

const TASK_SAMPLES = [
  '帮我记一下：明天交水电费',
  '建个任务：周三前把方案定稿',
  '建个任务：明天开会',
  '下午三点有会',
  '明天要交报告',
  '今晚帮我订外卖',
];
// 2026-12-14 工作闭环：一次性时间+事件 → Event；显式「提醒我」→ Event(reminders)；每天/每周 → Routine
const EVENT_SAMPLES = [
  '明天下午三点提醒我开会',
  '明天下午三点开会',
  '明天中午跟老张吃饭',
  '今晚聚餐',
  '能不能提醒我明天8点吃药？',
  '帮我安排明天开会',
  '我明天9点上课',
  '明天8点半提醒我上课',
];
const ROUTINE_SAMPLES = [
  '以后每天9点提醒我上课',
  '每周一9点提醒我开周会',
];
const MEMORY_SAMPLES = [
  '我养了一只猫',
  '别推荐辣的餐厅',
  '以后别打扰我',
  '记住：我喜欢喝美式',
  '我住在浦东',
];
const DOC_SAMPLES = [
  '生成一份项目PPT',
  '生成文档：本周总结',
  '帮我写个方案',
  '写一份周报',
  '做个本月开销表格',
];
const CHAT_SAMPLES = [
  '今天天气怎么样',
  '给我讲讲时间管理',
  '早上好',
  '你在干嘛呢',
  '我好累',
  '把客厅装一下吧',
];
const AMBIGUOUS_SAMPLES = [
  '明天下午三点',
  '明天',
];

test('A-K7 四类意图样本各正确路由', () => {
  for (const text of TASK_SAMPLES) {
    const r = routeIntent(text);
    assert.equal(r.ok, true, text);
    assert.equal(r.intent, 'task', text);
    assert.equal(r.target, 'tasks.create', text);
    assert.equal(r.decision, 'route', text);
    assert.ok(['ak7-task-explicit', 'ak7-task-time-action'].includes(r.reasonCode), text);
    assert.ok(r.reason && r.reason.length > 0, text);
  }
  // 2026-12-14：Event/Routine 归位（不再一刀切建 Task）
  for (const text of EVENT_SAMPLES) {
    const r = routeIntent(text);
    assert.equal(r.ok, true, text);
    assert.equal(r.intent, 'event', text);
    assert.equal(r.target, 'events.create', text);
    assert.equal(r.decision, 'route', text);
    assert.ok(['ak7-event-reminder', 'ak7-event-time'].includes(r.reasonCode), text);
    assert.ok(r.reason && r.reason.length > 0, text);
  }
  for (const text of ROUTINE_SAMPLES) {
    const r = routeIntent(text);
    assert.equal(r.ok, true, text);
    assert.equal(r.intent, 'routine', text);
    assert.equal(r.target, 'routines.create', text);
    assert.equal(r.reasonCode, 'ak7-routine-create', text);
    assert.ok(r.reason && r.reason.length > 0, text);
  }
  for (const text of MEMORY_SAMPLES) {
    const r = routeIntent(text);
    assert.equal(r.ok, true, text);
    assert.equal(r.intent, 'memory', text);
    assert.equal(r.target, 'memory.append', text);
    assert.equal(r.decision, 'route', text);
    assert.ok(['ak7-memory-statement', 'ak7-memory-taboo'].includes(r.reasonCode), text);
    assert.ok(r.reason && r.reason.length > 0, text);
  }
  for (const text of DOC_SAMPLES) {
    const r = routeIntent(text);
    assert.equal(r.ok, true, text);
    assert.equal(r.intent, 'document', text);
    assert.equal(r.target, 'documents.generate', text);
    assert.equal(r.decision, 'route', text);
    assert.ok(['ak7-document-generate', 'ak7-document-artifact-only'].includes(r.reasonCode), text);
    assert.ok(r.reason && r.reason.length > 0, text);
  }
  for (const text of CHAT_SAMPLES) {
    const r = routeIntent(text);
    assert.equal(r.ok, true, text);
    assert.equal(r.intent, 'chat', text);
    assert.equal(r.target, 'chat.plain', text);
    assert.equal(r.decision, 'route', text);
    assert.equal(r.reasonCode, 'ak7-chat-fallback', text);
  }
});

test('A-K7 歧义样本反问，不硬走任何服务', () => {
  for (const text of AMBIGUOUS_SAMPLES) {
    const r = routeIntent(text);
    assert.equal(r.ok, true, text);
    assert.equal(r.decision, 'ask', text);
    assert.equal(r.target, null, text);
    assert.ok(r.asks.length > 0 && r.asks.every((a) => typeof a === 'string' && a.length > 0), text);
    assert.ok(['ak7-ask-time-only', 'ak7-ask-conflict'].includes(r.reasonCode), text);
  }
  // 冲突歧义点名两类解释；纯时间歧义说明“没说做什么”。
  // 2026-12-14：显式存储意图词（记一下/记住/记一笔…）→ 直接记忆（手册：存储意图不可被覆盖，不再反问）
  const keep = routeIntent('帮我记一下，我喜欢猫');
  assert.equal(keep.intent, 'memory');
  assert.equal(keep.memoryKind, 'fact');
  assert.equal(keep.decision, 'route');
  assert.equal(routeIntent('明天下午三点').reasonCode, 'ak7-ask-time-only');
});

test('A-K7 路由结果可解释：每个决定都有 reasonCode + 中文 reason + 稳定形状', () => {
  const KEYS = ['ok', 'intent', 'decision', 'target', 'reasonCode', 'reason', 'confidence', 'asks', 'formatHint', 'memoryKind'];
  for (const text of [...TASK_SAMPLES, ...EVENT_SAMPLES, ...ROUTINE_SAMPLES, ...MEMORY_SAMPLES, ...DOC_SAMPLES, ...CHAT_SAMPLES, ...AMBIGUOUS_SAMPLES, '', '   ', '文档', 'PPT']) {
    const r = routeIntent(text);
    assert.deepEqual(Object.keys(r).sort(), [...KEYS].sort(), text);
    assert.equal(typeof r.reasonCode, 'string');
    assert.equal(typeof r.reason, 'string');
    assert.ok(r.reason.length > 0, text);
    assert.ok(['route', 'ask'].includes(r.decision), text);
    assert.ok(['task', 'memory', 'document', 'chat', 'event', 'routine'].includes(r.intent), text);
    assert.ok(['high', 'low'].includes(r.confidence), text);
    assert.ok(Array.isArray(r.asks), text);
  }
  // 确定性：同一输入两次结果完全一致（纯规则，无随机）。
  for (const text of TASK_SAMPLES) {
    assert.deepEqual(routeIntent(text), routeIntent(text), text);
  }
});

test('A-K7 细节：格式推断、记忆类型、空输入与“要交”不误判为文档', () => {
  assert.equal(routeIntent('生成一份PPT').formatHint, 'pptx');
  assert.equal(routeIntent('做个表格').formatHint, 'xlsx');
  assert.equal(routeIntent('转成PDF给我').formatHint, 'pdf');
  assert.equal(routeIntent('生成文档：本周总结').formatHint, 'docx');
  assert.equal(routeIntent('别推荐辣的餐厅').memoryKind, 'taboo');
  assert.equal(routeIntent('我养了一只猫').memoryKind, 'fact');
  assert.equal(routeIntent('记住：我喜欢喝美式').memoryKind, 'fact');
  assert.equal(routeIntent('').intent, 'chat');
  assert.equal(routeIntent('明天要交报告').intent, 'task', '“要交报告”是到点动作，不是生成文档请求');
  // 2026-12-19（收敛 T1 / DSH V4.1 / RL7）：只说要一个容器（「文档」「生成一份PPT」「做个表格」）没给内容 → 先问内容，不硬生成；
  // 格式推断照旧带出（上面 formatHint 断言不变）。给了内容或指代前文的照常走文档。
  for (const t of ['文档', 'PDF', '生成一份PPT', '做个表格', '帮我生成一个 PDF']) {
    const r = routeIntent(t);
    assert.equal(r.decision, 'ask', t);
    assert.equal(r.reasonCode, 'ak7-ask-artifact-content', t);
  }
  for (const t of ['把上面的做成PDF', '转成PDF给我', '生成文档：本周总结', '帮我写周报', '帮我做个三页PPT讲AI']) assert.equal(routeIntent(t).intent, 'document', t);
  // 超长输入截断后仍可判定（route.js 有 2000 字上限，这里只保证不抛错）。
  assert.equal(routeIntent('生成一份PPT' + '生'.repeat(3000)).intent, 'document');
});

test('A-K7 接入聊天链路：意图影响工具开关与规则反问（prepareReply 层面）', async () => {
  const { prepareReply } = await import('./chat/reply.js');
  const env = { REAL_MODEL_ENABLED: '1', DEEPSEEK_API_KEY: 'sk-c5-stub', DEEPSEEK_BASE_URL: 'https://provider.invalid' };
  const previous = {};
  for (const [k, v] of Object.entries(env)) { previous[k] = process.env[k]; process.env[k] = v; }
  try {
    const base = { taskTurns: null, replay: null, memory: null, noTools: true, toolContext: null, thinking: undefined };
    const replyOf = (text) => prepareReply({ ...base, history: [{ role: 'user', content: text }] });

    const task = replyOf('建个任务：周三前把方案定稿');
    assert.equal(task.ok, true);
    assert.equal(task.intent.intent, 'task');
    assert.ok(Array.isArray(task.tools) && task.tools.some((t) => t.function.name === 'task_create'), '任务意图即使前端 noTools 也要开工具（“明明让它做事，它却只回答”的根因修复）');
    assert.match(task.messages[0].content, /意图路由·任务|直接执行/);

    // 2026-12-14：Event/Routine → 规则模式确定性执行（回执=落库，由 entry 注入 runWorkAction）
    const ev = replyOf('明天下午三点提醒我开会');
    assert.equal(ev.ok, true);
    assert.equal(ev.intent.intent, 'event');
    assert.equal(ev.model.requestMode, 'rule');
    assert.equal(ev.workAction.kind, 'event');

    const doc = replyOf('生成一份项目PPT');
    assert.equal(doc.ok, true);
    assert.equal(doc.intent.intent, 'document');
    assert.ok(Array.isArray(doc.tools) && doc.tools.some((t) => t.function.name === 'generate_document'), '文档意图强制开工具');
    // R7 P1-A：默认材料请求走模型 + 真实来源（活材料规则）；不再被固定模板截胡。
    assert.match(doc.messages[0].content, /活材料/);
    assert.equal(doc.workAction, undefined, 'PPT 请求不再被规则模板截胡');
    // 显式要模板/脚手架时仍走规则模板管线（workAction.artifact → 确定性产物）。
    const docTpl = replyOf('用提案模板生成一份提案文档');
    assert.equal(docTpl.model.requestMode, 'rule');
    assert.equal(docTpl.workAction && docTpl.workAction.kind, 'artifact');

    const memory = replyOf('我养了一只猫');
    assert.equal(memory.ok, true);
    assert.equal(memory.intent.intent, 'memory');
    assert.match(memory.messages[0].content, /意图路由·记忆/);

    const ask = replyOf('明天下午三点');
    assert.equal(ask.ok, true);
    assert.equal(ask.intent.decision, 'ask');
    assert.equal(ask.model.requestMode, 'rule', '歧义反问走规则模式，不叫模型、不硬走');
    assert.equal(ask.tools, undefined, '反问轮不开工具');
    assert.ok(ask.questions.length > 0);

    const chat = replyOf('今天天气怎么样');
    assert.equal(chat.ok, true);
    assert.equal(chat.intent.intent, 'chat');
    assert.equal(chat.tools, undefined, '普通聊天尊重前端 noTools');
  } finally {
    for (const [k, v] of Object.entries(previous)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test('12-09 交叉验证：汇报做过的事（「我今天去跑步了，跑了5公里」）走聊天，不建任务草案；带意图/将来的照旧', async () => {
  const { composerRoute: cr } = await import('./intentRouter.js');
  assert.equal(cr('我今天去跑步了，跑了5公里').route, 'chat');
  assert.equal(cr('今天下午开会开完了，好累').route, 'chat');
  assert.equal(cr('今天下午要去跑步').route, 'plan');
  assert.equal(cr('今天下午三点开会，记得提醒我').route, 'plan');
  assert.equal(cr('明天下午三点开会').route, 'plan');
});
