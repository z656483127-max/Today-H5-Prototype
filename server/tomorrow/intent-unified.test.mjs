// intent-unified.test.mjs —— DSH 2026-12-08 P0-4（采集→判断审计 #4）回归：
//   修前：输入框分流 composerRoute 与聊天层 routeIntent 是两套词表。危险方向「帮我记一件事。」——
//     输入框判 chat，聊天层却判 task（ak7-task-explicit，target=tasks.create，工具已开 → 可反向建任务）。
//     前端 composerRouteOf 还有 2.5s Promise.race：超时/失败静默用本地 wantsPlan 词表兜底（审计实测 36 句
//     里 15 句在降级时送错入口），既无提示也不可观测。
//   修后：① routeIntent 的 task 判定直接复用 composerRoute(s).route === 'plan'——同一判断，输入框判聊天的
//     句子聊天层绝不开 task_create；② 前端降级不再用本地词表猜：超时/失败 showToast 明确提示并按聊天处理，
//     交给聊天层做同一判断（不静默出草案）；③ /api/tomorrow/intent 响应同时带聊天层判定（可观测/语音桥复用）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { composerRoute, routeIntent } from './intentRouter.js';
import { COMPOSER_REPLAY } from '../../evals/intent/composer-replay.mjs';
import { COMPOSER_HOLDOUT } from '../../evals/intent/composer-holdout.mjs';
import { COMPOSER_RESIDUAL } from '../../evals/intent/composer-residual.mjs';
import { tomorrowPageSource } from '../../scripts/lib/page-source.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const html = () => tomorrowPageSource();
const ALL = [...COMPOSER_REPLAY, ...COMPOSER_HOLDOUT, ...COMPOSER_RESIDUAL];

test('P0-4 危险方向清零：输入框判 chat 的句子，聊天层一律不判 task（回放/留出/残留全量）', () => {
  const clash = ALL.filter(([t]) => composerRoute(t).route === 'chat' && routeIntent(t).intent === 'task').map(([t]) => t);
  assert.deepEqual(clash, [], '输入框 chat / 聊天层 task 的口径分叉必须为 0');
});

test('P0-4 同一判断：非文档/记忆/反问句上，聊天层 task ⇔ 输入框 plan', () => {
  const cases = [
    '帮我记一件事。', '帮我记一件事', '明天中午跟老张吃饭', '今晚聚餐', '明天上午视频', '下班顺路买菜',
    '一会儿去超市', '周末兴趣班', '明天要交报告', '明天下午三点提醒我开会', '能不能提醒我明天8点吃药？',
    '帮我整理今天的任务。', '明天的会我不想去', '明天不用提醒我了', '以后别提醒我开会', '帮我查一下明天天气',
    '明天下午有没有会？', '明天发工资', '下午发给老王', '帮我安排明天开会',
  ];
  for (const t of cases) {
    const c = composerRoute(t).route;
    const r = routeIntent(t);
    if (r.intent === 'document' || r.intent === 'memory' || r.intent === 'event' || r.intent === 'routine' || r.decision === 'ask') continue;
    assert.equal(r.intent === 'task', c === 'plan', t + ' → 输入框 ' + c + ' / 聊天层 ' + r.intent + '/' + r.reasonCode);
  }
});

test('P0-4 审计复现句：帮我记一件事不再反向建任务；「记一下」是显式存储意图 → 直接记忆（2026-12-14 手册口径）', () => {
  const r1 = routeIntent('帮我记一件事。');
  assert.equal(r1.intent, 'chat', '输入框 chat 的句子聊天层不得判 task');
  assert.equal(r1.target, 'chat.plain');
  assert.notEqual(r1.decision, 'ask');
  assert.equal(composerRoute('帮我记一件事。').route, 'chat');
  const r2 = routeIntent('帮我记一下，我喜欢猫');
  // 手册（3.0）：「记一下/记住/记一笔」是显式存储意图，不可被覆盖 → 直接走记忆，不再反问「建提醒还是记进备忘」。
  assert.equal(r2.decision, 'route');
  assert.equal(r2.intent, 'memory');
  assert.equal(r2.memoryKind, 'fact');
  assert.equal(r2.target, 'memory.append');
});

test('P0-4 前端降级：composerRouteOf 不再用本地词表猜，超时/失败静默按 chat 处理（不催用户重发）', () => {
  const source = html();
  const start = source.indexOf('function composerRouteOf(t){');
  const end = source.indexOf('function wantsPlan(t){', start);
  assert.ok(start > 0 && end > start, 'tomorrow.html 的 composerRouteOf/wantsPlan 锚点存在');
  const seg = source.slice(start, end);
  assert.match(seg, /\/api\/tomorrow\/intent/, '输入框分流仍只问服务端 composerRoute');
  assert.doesNotMatch(seg, /showToast\(/, '2026-12-15 用户口径：降级不再弹“意图判断超时/请重发”误导 toast');
  assert.match(seg, /console\.warn\(/, '降级留 console.warn 便于排查，不打扰用户');
  assert.match(seg, /2500/, '保留 2.5s 超时口径');
  assert.doesNotMatch(seg, /wantsPlan\(/, '降级不得再用本地 wantsPlan 词表另判一次（口径分叉根因）');
  assert.match(seg, /route === "plan" \? "plan" : "chat"/, '服务端 route 校验后 plan/chat 二值输出');
});

test('P0-4 聊天层 prepareReply 同口径：「帮我记一件事」即使前端 noTools 也不开 task_create', async () => {
  const { prepareReply } = await import('./chat/reply.js');
  const env = { REAL_MODEL_ENABLED: '1', DEEPSEEK_API_KEY: 'sk-c5-stub', DEEPSEEK_BASE_URL: 'https://provider.invalid' };
  const previous = {};
  for (const [k, v] of Object.entries(env)) { previous[k] = process.env[k]; process.env[k] = v; }
  try {
    const base = { taskTurns: null, replay: null, memory: null, noTools: true, toolContext: null, thinking: undefined };
    const replyOf = (text) => prepareReply({ ...base, history: [{ role: 'user', content: text }] });
    const record = replyOf('帮我记一件事。');
    assert.equal(record.ok, true);
    assert.equal(record.intent.intent, 'chat');
    assert.equal(record.tools, undefined, '聊天层不得因本地 explicitTask 词表开任务工具');
    assert.doesNotMatch(record.messages[0].content, /意图路由·任务/);
    // 输入框判 plan 的句子，聊天层按同一判断开工具（不再出现"输入框出草案、聊天层不建任务"的两层口径差）。
    // 2026-12-14：一次性时间+事件（吃饭）归 Event（规则模式确定性执行）；"要交报告"这类到点动作仍是 Task
    const task = replyOf('明天要交报告');
    assert.equal(task.intent.intent, 'task');
    assert.ok(Array.isArray(task.tools) && task.tools.some((x) => x.function.name === 'task_create'), '任务意图即使 noTools 也要开工具');
    assert.match(task.messages[0].content, /意图路由·任务/);
    const planReminder = replyOf('明天下午三点提醒我开会');
    assert.equal(planReminder.intent.intent, 'event');
    assert.equal(planReminder.model.requestMode, 'rule');
    assert.equal(planReminder.workAction.kind, 'event');
    const cancel = replyOf('明天的会我不想去');
    assert.equal(cancel.intent.intent, 'chat');
    assert.equal(cancel.tools, undefined);
  } finally {
    for (const [k, v] of Object.entries(previous)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test('灵感预设 6 句：可视化/复盘/整理安排不得被当成建任务草案（2026-12-14 真机翻车回归）', async () => {
  const { composerRoute, routeIntent } = await import('./intentRouter.js');
  // 6 条与 public/tomorrow-inspiration.js 的 PROMPTS 逐字一致（改文案须同步此测试）
  const presets = ['帮我记一件事', '整理今天的安排', '把这周复盘一下', '给这件事列个待办计划', '生成一份提案文档', '把今天的安排做成可视化页'];
  for (const t of presets) assert.equal(composerRoute(t).route, 'chat', t + ' 不得走 /plan 行动草案');
  // 可视化页：输入框分流=chat，同时聊天层必须仍判 document/page（走 generate_visual_page / 规则可视化产物）
  for (const t of ['把今天的安排做成可视化页', '帮我做一个可视化哎。', '做个可视化页面看看这周的安排']) {
    assert.equal(composerRoute(t).route, 'chat', t);
    const r = routeIntent(t);
    assert.equal(r.intent, 'document', t);
    assert.equal(r.formatHint, 'page', t);
  }
  // 整理/复盘：chat，不得被聊天层反向判 task
  for (const t of ['整理今天的安排', '帮我整理今天的安排', '把这周复盘一下', '帮我复盘一下这周']) {
    assert.equal(composerRoute(t).route, 'chat', t);
    assert.equal(routeIntent(t).intent, 'chat', t);
  }
  // 真 · 建任务/提醒不受影响
  assert.equal(composerRoute('明天下午提醒我交方案').route, 'plan');
  assert.equal(composerRoute('明天要交报告').route, 'plan');
  assert.equal(routeIntent('明天要交报告').intent, 'task');
});
