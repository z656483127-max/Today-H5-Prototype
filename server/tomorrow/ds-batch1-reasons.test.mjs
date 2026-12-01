// ds-batch1-reasons.test.mjs —— T1.8 卡片反馈 12 原因码（DSH 冻结验收反例）
// 基线：923a00f（功能已实现，全量 1367 全绿）。本文件为「冻结验收」：应直接全绿；
// 若变红，说明实现与本文件冻结口径不符（或断言超出验收口径），报告即可，不改产品代码。
//
// 验收口径（至少 a–d；本文件另冻结 e）：
//  a) 枚举冻结 12 个可选原因：数量 = 12，每项有稳定 code 与可读 label；Feed 原样下发同一目录。
//     code 与 Today 原版 zod 枚举一致（target/DISTILL-today-功能清单与实现说明.md §8：12 码）。
//  b) Muse 选择 → POST /api/tomorrow/feedback 带合法 reasonCode → 200 → Feed 显示 reasonCode + reasonLabel
//     → 刷新读回（再次 GET，服务端每次读盘）→ 磁盘 JSON 持久化 reasonCode。
//  c) 非法 reasonCode（未知码 / 原型链 key / 空串 / 非字符串 / 显式 null / 消息反馈误带）→ 400，
//     且不得静默存成空：无新记录、无 pending、Feed 不新增、枚举不被污染。
//  d) 旧客户端省略 reasonCode → 200，读回不含 reasonCode/reasonLabel（不得写成 null/空串）。
//  e) 按条撤回：只删该条，其余原因保留；not_interested 同样接受原因；原因按 actor 隔离不串号。
//
// 夹具模式（对齐 routes-core.test.mjs）：临时数据目录（mkdtemp，不写主仓 data）
//   + SQLite 迁移触发 + HMAC 会话/单 owner 边界 + 直调 route handler
//   （node registerHooks 映射 next/server 与 @/ 别名），不启服务、不联网、不调供应商。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-b1-reasons-'));

// ---- 隔离环境：必须在动态 import 产品模块之前设置（store/sqlite 在模块加载期读环境）----
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_SCENE_PATH = path.join(dir, 'scene-state.json');
process.env.P5_SESSION_SECRET = 'ds-b1-reasons-session-secret';
process.env.TOMORROW_DEMO_SESSION = '1';
process.env.TOMORROW_AUTHN_ENABLED = '0'; // 演示单 owner 边界（非账号模式）；显式覆盖宿主环境
process.env.SCHEDULER_ENABLED = '0';
delete process.env.TOMORROW_DEMO_ACTOR;
delete process.env.RATE_LIMIT_MAX; // 用默认 120/分钟；本文件写次数远低于阈值
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });
// store/sqlite.js 的迁移/夹具目录按 process.cwd() 解析：要求从仓库根执行 node --test
if (process.cwd() !== ROOT) process.chdir(ROOT);

// 产品代码用 Next 别名/裸包名 import：测试侧注册解析钩子，直调 route handler（同 routes-core 夹具）
if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') {
        return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      }
      if (specifier.startsWith('@/')) {
        const base = path.join(ROOT, specifier.slice(2));
        for (const cand of [base + '.js', path.join(base, 'index.js')]) {
          if (fs.existsSync(cand)) return { url: pathToFileURL(cand).href, shortCircuit: true };
        }
        return { url: pathToFileURL(base).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

// ---- 触发迁移（tomorrow_events / tomorrow_projections 等；POST 反馈的投影需要）----
const { ensureSqlite } = await import(pathToFileURL(path.join(ROOT, 'server', 'store', 'sqlite.js')).href);
ensureSqlite();

const auth = await import(pathToFileURL(path.join(ROOT, 'server', 'p5', 'auth.js')).href);
const store = await import(pathToFileURL(path.join(ROOT, 'server', 'store', 'index.js')).href);
const { CARD_FEEDBACK_REASONS, cardFeedbackItem } = await import('./cardFeedbackReasons.js');
const route = async (p) => import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', ...p.split('/'), 'route.js')).href);
const feedRoute = await route('feed');
const feedbackRoute = await route('feedback');
const feedbackIdRoute = await route('feedback/[id]');

const ACTOR = 'demo-operator';
const TOKEN = auth.issueSession(ACTOR);
assert.ok(TOKEN, '夹具：P5_SESSION_SECRET 已配置，应能签发会话');
const stateFile = path.join(dir, 'tomorrow-state.json');

// Today 原版 zod 枚举 12 码（顺序即冻结顺序；见 target/DISTILL-today-功能清单与实现说明.md §8）
const REASON_CODES = [
  'incorrect', 'poor_wording', 'irrelevant', 'incoherent', 'unsupported_fact',
  'over_selected', 'under_selected', 'wrong_urgency_expression', 'bug', 'effect',
  'unresolved', 'non_actionable',
];

// ---------------- 夹具 helpers ----------------
const mk = (method, url, { body, token = TOKEN, headers = {} } = {}) => new Request('http://local' + url, {
  method,
  headers: {
    ...(token ? { 'x-p5-session': token } : {}),
    ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    ...headers,
  },
  body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
});
const call = async (res) => ({ status: res.status, body: await res.json().catch(() => null) });
const p = (id) => ({ params: Promise.resolve({ id }) });

const callFeed = async (token = TOKEN) => call(await feedRoute.GET(mk('GET', '/api/tomorrow/feed', { token })));
const getFeed = async (token = TOKEN) => {
  const r = await callFeed(token);
  assert.equal(r.status, 200, 'GET /api/tomorrow/feed 应 200：' + JSON.stringify(r.body));
  return r.body;
};
const getCard = async (taskId, token = TOKEN) => {
  const feed = await getFeed(token);
  const card = (Array.isArray(feed.items) ? feed.items : []).find((it) => it.id === taskId);
  assert.ok(card, 'Feed 应包含卡片 ' + taskId + '（实际 cards=' + (feed.items || []).map((i) => i.id).join(',') + '）');
  return card;
};
const postFeedback = async (body, token = TOKEN) =>
  call(await feedbackRoute.POST(mk('POST', '/api/tomorrow/feedback', { body, token })));
const revokeFeedback = async (feedbackId, token = TOKEN) =>
  call(await feedbackIdRoute.DELETE(mk('DELETE', '/api/tomorrow/feedback/' + feedbackId, { token }), p(feedbackId)));
const readState = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));

// 建一张最小可进 Feed 的已完成计划卡（只造数据、不测计划执行链；同 routes-core 夹具）
let taskSeq = 0;
const seedTask = (text) => {
  const id = 'plan-ds-b1-reasons-' + (++taskSeq);
  store.store.tasks.create({
    id, name: text, description: text, status: 'queued', taskType: 'plan', labels: ['tomorrow-plan'],
  });
  const claimed = store.store.tasks.claimQueued({ taskId: id, now: Date.now(), leaseMs: 60_000, workerId: 'ds-b1-reasons' });
  assert.ok(claimed, '夹具：任务应可被领取（' + id + '）');
  const finished = store.store.tasks.finishRun({
    taskId: id,
    leaseToken: claimed.lease_token,
    status: 'succeeded',
    result: {
      title: text, items: [{ what: text }], uncertainties: [],
      evidence: { sourceText: text, quotes: [text], refs: ['item:0'] },
      runId: 'run-ds-b1-reasons', sourceText: text,
    },
    now: Date.now(),
  });
  assert.ok(finished.ok, '夹具：任务应落成 succeeded（' + id + '）');
  return id;
};

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch (_) { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
});

// ==================================================================================
// a) 枚举冻结：12 个原因码，每项有稳定 code 与可读 label；Feed 原样下发同一目录
// ==================================================================================
test('a) 枚举冻结：12 个原因码（code+可读 label），Feed 下发同一目录', async () => {
  assert.equal(Object.keys(CARD_FEEDBACK_REASONS).length, 12, '可选反馈原因必须恰好 12 个');
  assert.ok(Object.isFrozen(CARD_FEEDBACK_REASONS), '原因枚举必须冻结（运行时不得被聚合写入污染）');
  assert.deepEqual(Object.keys(CARD_FEEDBACK_REASONS), REASON_CODES,
    '12 个 code 应与 Today 原版 zod 枚举一致且顺序稳定');

  const labels = Object.values(CARD_FEEDBACK_REASONS);
  for (const [code, label] of Object.entries(CARD_FEEDBACK_REASONS)) {
    assert.match(code, /^[a-z][a-z0-9_]*$/, '原因码必须是稳定 snake_case：' + code);
    assert.equal(typeof label, 'string', '原因码 ' + code + ' 必须有 label');
    assert.ok(label.trim() === label && label.length >= 2,
      '原因码 ' + code + ' 的 label 必须非空且可读（实际 ' + JSON.stringify(label) + '）');
    assert.ok(label.length <= 30, 'label 应是短文案而非长句：' + code + '=' + label);
    assert.ok(label !== code && !label.includes('_'), 'label 必须是可读文案而非机器码：' + code + '=' + label);
  }
  assert.equal(new Set(labels).size, 12, '12 个原因 label 互不重复（客户端可据此渲染原因菜单）');

  // 读口：Feed 下发的目录与源枚举同源同值（Muse 菜单的唯一真源）
  const feed = await getFeed();
  assert.deepEqual(feed.cardFeedbackReasons, CARD_FEEDBACK_REASONS, 'Feed.cardFeedbackReasons 必须与枚举同源');
  assert.equal(Object.keys(feed.cardFeedbackReasons || {}).length, 12, 'Feed 下发的目录也必须恰好 12 项');

  // 读侧派生：合法 code 同时给 code + label；未知/原型链 key 不得被当作原因
  assert.deepEqual(cardFeedbackItem({ feedbackId: 'fb-x', kind: 'dismiss', reasonCode: 'bug' }),
    { id: 'fb-x', kind: 'dismiss', reasonCode: 'bug', reasonLabel: CARD_FEEDBACK_REASONS.bug });
  assert.deepEqual(cardFeedbackItem({ feedbackId: 'fb-y', kind: 'dismiss', reasonCode: 'constructor' }),
    { id: 'fb-y', kind: 'dismiss' }, '原型链 key 不得被当作合法原因透出');
});

// ==================================================================================
// b) Muse 选择 12 原因 → POST 200 → Feed 显示 code+label → 刷新读回 → 磁盘持久化
// ==================================================================================
test('b) 12 原因逐个 POST 200 → Feed 显示 code+label → 刷新读回 → JSON 持久化', async () => {
  const taskId = seedTask('核对卡片反馈原因');
  assert.deepEqual((await getCard(taskId)).feedbackItems, [], '初始无反馈');

  // Muse 选择 → API 校验保存：12 个合法原因逐个保存
  const created = [];
  for (const reasonCode of REASON_CODES) {
    const r = await postFeedback({ taskId, kind: 'dismiss', reasonCode });
    assert.equal(r.status, 200, '合法原因 ' + reasonCode + ' 应 200：' + JSON.stringify(r.body));
    assert.equal(r.body.object, 'feedback');
    assert.equal(r.body.created, true);
    assert.ok(typeof r.body.feedback.feedbackId === 'string' && r.body.feedback.feedbackId, '服务端应生成 feedbackId');
    assert.equal(r.body.feedback.taskId, taskId);
    assert.equal(r.body.feedback.kind, 'dismiss');
    assert.equal(r.body.feedback.actor, ACTOR, 'actor 由服务端会话提供');
    assert.equal(r.body.feedback.reasonCode, reasonCode, '保存的 reasonCode 必须与选择一致');
    created.push(r.body.feedback.feedbackId);
  }

  // Feed 显示原因：每张卡的 feedbackItems 同时给 code 与可读 label
  const card = await getCard(taskId);
  assert.equal(card.feedbackItems.length, 12, 'Feed 应读回 12 条原因反馈');
  assert.deepEqual(card.feedbackItems.map((f) => f.reasonCode).sort(), [...REASON_CODES].sort(),
    'Feed 读回的 12 个 reasonCode 应覆盖全部合法原因');
  for (const item of card.feedbackItems) {
    assert.equal(item.kind, 'dismiss');
    assert.ok(created.includes(item.id), 'feedbackItems.id 必须是保存的 feedbackId：' + item.id);
    assert.equal(item.reasonLabel, CARD_FEEDBACK_REASONS[item.reasonCode], '读回 label 必须与枚举一致');
  }

  // 刷新读回：再次 GET（服务端每次直接读盘，无进程内缓存）→ 内容不丢不变
  assert.deepEqual((await getCard(taskId)).feedbackItems, card.feedbackItems, '刷新后原因读回必须一致');

  // 磁盘持久化：JSON 中每条反馈都带 reasonCode，未写成空值
  const persisted = readState().feedbacks.filter((f) => f.taskId === taskId);
  assert.equal(persisted.length, 12, '磁盘应持久化 12 条反馈');
  assert.deepEqual(persisted.map((f) => f.reasonCode).sort(), [...REASON_CODES].sort(), '磁盘 reasonCode 应覆盖 12 码');
  for (const rec of persisted) {
    assert.ok(REASON_CODES.includes(rec.reasonCode), '持久化 reasonCode 必须是合法码：' + JSON.stringify(rec.reasonCode));
    assert.equal(rec.reasonLabel, undefined, 'label 由读侧派生，不随记录落盘');
  }

  // 主题锚点（无 taskId）同样接受合法原因并持久化（反馈记录契约：taskId 与 theme 至少一个）
  const themed = await postFeedback({ theme: 'ds-b1-reasons-topic', kind: 'dismiss', reasonCode: 'wrong_urgency_expression' });
  assert.equal(themed.status, 200);
  assert.equal(themed.body.feedback.reasonCode, 'wrong_urgency_expression');
  const themedRec = readState().feedbacks.find((f) => f.feedbackId === themed.body.feedback.feedbackId);
  assert.ok(themedRec, '主题锚点反馈应持久化');
  assert.equal(themedRec.reasonCode, 'wrong_urgency_expression');
});

// ==================================================================================
// c) 非法 reasonCode → 400，且不得静默存成空
// ==================================================================================
test('c) 非法 reasonCode → 400，不落库、不写 pending、不污染枚举', async () => {
  const taskId = seedTask('非法原因不落盘');

  // 先落一条「旧客户端省略原因」的反馈作为基线，证明文件存在且写入路径正常
  const baseline = await postFeedback({ taskId, kind: 'dismiss' });
  assert.equal(baseline.status, 200, '基线写入应成功：' + JSON.stringify(baseline.body));
  const baselineId = baseline.body.feedback.feedbackId;
  const baselineState = readState();
  const baselineCount = baselineState.feedbacks.length;
  const baselineItems = (await getCard(taskId)).feedbackItems.length;
  assert.equal(baselineItems, 1);

  const invalidCases = [
    ['未知码', { reasonCode: 'not_a_reason' }],
    ['原型链 key constructor', { reasonCode: 'constructor' }],
    ['原型链 key __proto__', { reasonCode: '__proto__' }],
    ['空字符串', { reasonCode: '' }],
    ['纯空白字符串', { reasonCode: '   ' }],
    ['非字符串（数字）', { reasonCode: 42 }],
    ['非字符串（数组）', { reasonCode: ['bug'] }],
    ['显式 null', { reasonCode: null }],
  ];
  for (const [label, extra] of invalidCases) {
    const r = await postFeedback({ taskId, kind: 'dismiss', ...extra });
    assert.equal(r.status, 400, label + ' 必须 400（不得静默接收）：' + JSON.stringify(r.body));
    assert.equal(r.body.ok, false, label + ' 响应必须 ok:false');
    assert.equal(r.body.object, 'error', label + ' 响应必须是错误对象');
    assert.equal(r.body.code, 'demo.invalid_input', label + ' 错误码应为 demo.invalid_input');
    assert.equal(r.body.feedbackId, undefined, label + ' 被拒绝的写入不得留下 feedbackId 回执');
  }

  // 消息反馈（rating）不接受卡片原因：不得被静默当成卡片反馈保存
  const wrongKind = await postFeedback({ taskId, kind: 'rating', rating: 'up', reasonCode: 'incorrect' });
  assert.equal(wrongKind.status, 400, 'rating 误带 reasonCode 应 400：' + JSON.stringify(wrongKind.body));
  assert.equal(wrongKind.body.code, 'demo.invalid_input');

  // 不落盘：记录数不变、无 pending、Feed 不新增、被拒原因没被「存成空」
  const state = readState();
  assert.equal(state.feedbacks.length, baselineCount, '非法原因不得新增反馈记录');
  assert.deepEqual(state.pendingFeedbacks, [], '非法原因不得留下 pending 反馈');
  assert.equal(state.feedbacks.filter((f) => f.taskId === taskId).length, 1, '该任务只应有基线那一条反馈');
  const baselineRec = state.feedbacks.find((f) => f.feedbackId === baselineId);
  assert.ok(baselineRec, '基线反馈应仍在');
  assert.equal('reasonCode' in baselineRec, false, '省略原因不得被补写成空值');
  assert.equal((await getCard(taskId)).feedbackItems.length, baselineItems, 'Feed 不得因非法写入新增原因');

  // 枚举不被污染：原型链 key 尝试后 12 码与目录不变，且不继承原型属性
  assert.equal(Object.keys(CARD_FEEDBACK_REASONS).length, 12, '非法写入不得污染原因枚举');
  assert.equal(Object.prototype.hasOwnProperty.call(CARD_FEEDBACK_REASONS, 'constructor'), false);
  assert.deepEqual((await getFeed()).cardFeedbackReasons, CARD_FEEDBACK_REASONS, 'Feed 目录不得被污染');
});

// ==================================================================================
// d) 旧客户端省略 reasonCode → 200；读回不含原因字段（不写成 null/空串）
// ==================================================================================
test('d) 旧客户端省略 reasonCode → 200，读回不含 reasonCode/reasonLabel', async () => {
  const taskId = seedTask('旧客户端省略原因');

  // 旧客户端只发 taskId+kind：省略原因必须被接受（兼容）
  const r = await postFeedback({ taskId, kind: 'dismiss' });
  assert.equal(r.status, 200, '省略 reasonCode 应 200（旧客户端兼容）：' + JSON.stringify(r.body));
  assert.equal(r.body.object, 'feedback');
  const feedbackId = r.body.feedback.feedbackId;
  assert.ok(feedbackId);
  assert.equal('reasonCode' in r.body.feedback, false, '省略时响应不得写成 reasonCode: null/""');

  // Feed 读回旧形状：只有 id/kind，没有 reasonCode/reasonLabel（旧客户端契约不破坏）
  const card = await getCard(taskId);
  assert.equal(card.feedbackItems.length, 1);
  assert.deepEqual(card.feedbackItems[0], { id: feedbackId, kind: 'dismiss' }, '省略原因读回必须是旧形状');
  assert.equal('reasonCode' in card.feedbackItems[0], false);
  assert.equal('reasonLabel' in card.feedbackItems[0], false);

  // 刷新读回仍在；磁盘记录同样无原因字段
  assert.deepEqual((await getCard(taskId)).feedbackItems[0], { id: feedbackId, kind: 'dismiss' });
  const persisted = readState().feedbacks.find((f) => f.feedbackId === feedbackId);
  assert.ok(persisted, '省略原因的反馈应持久化');
  assert.equal('reasonCode' in persisted, false, '磁盘不得补写空 reasonCode');
  assert.equal('reasonLabel' in persisted, false, '磁盘不存 label');

  // 主题锚点的旧客户端同样可省略原因
  const themed = await postFeedback({ kind: 'not_interested', theme: 'ds-b1-legacy-theme' });
  assert.equal(themed.status, 200, '主题锚点省略原因应 200');
  assert.equal('reasonCode' in themed.body.feedback, false);
  const themedRec = readState().feedbacks.find((f) => f.feedbackId === themed.body.feedback.feedbackId);
  assert.ok(themedRec);
  assert.equal('reasonCode' in themedRec, false);
});

// ==================================================================================
// e) 按条撤回：只删该条，其余原因保留；not_interested 接受原因；原因按 actor 隔离
// ==================================================================================
test('e) 按条撤回只删该条原因；not_interested 接受原因；原因按 actor 隔离', async () => {
  const taskId = seedTask('按条撤回原因');

  const made = [];
  for (const reasonCode of ['incorrect', 'bug', 'effect']) {
    const r = await postFeedback({ taskId, kind: 'dismiss', reasonCode });
    assert.equal(r.status, 200, 'dismiss+' + reasonCode + ' 应 200：' + JSON.stringify(r.body));
    made.push({ id: r.body.feedback.feedbackId, reasonCode });
  }
  // Muse 的另一类卡片反馈 not_interested 同样接受原因
  const notInterested = await postFeedback({ taskId, kind: 'not_interested', reasonCode: 'irrelevant' });
  assert.equal(notInterested.status, 200, 'not_interested 带合法原因应 200：' + JSON.stringify(notInterested.body));
  assert.equal(notInterested.body.feedback.reasonCode, 'irrelevant');

  const card = await getCard(taskId);
  assert.equal(card.feedbackItems.length, 4, '四类原因反馈都应在卡片上读回');
  assert.deepEqual(card.feedbackItems.map((f) => f.reasonCode).sort(),
    ['bug', 'effect', 'incorrect', 'irrelevant'], '两条卡片反馈 kind 的原因都应显示');

  // 按条撤回第 2 条（bug）：只删该条，其余 3 条原因不动
  const target = made[1];
  const del = await revokeFeedback(target.id);
  assert.equal(del.status, 200, '撤回单条应 200：' + JSON.stringify(del.body));
  assert.equal(del.body.removed, true);
  assert.equal(del.body.feedback.feedbackId, target.id);

  const after = await getCard(taskId);
  assert.equal(after.feedbackItems.length, 3, '撤回后应只剩 3 条');
  assert.equal(after.feedbackItems.some((f) => f.id === target.id), false, '被撤回那一条必须消失');
  assert.deepEqual(after.feedbackItems.map((f) => f.reasonCode).sort(), ['effect', 'incorrect', 'irrelevant'],
    '其他条的原因不得被连带撤回');
  for (const f of after.feedbackItems) {
    assert.equal(f.reasonLabel, CARD_FEEDBACK_REASONS[f.reasonCode], '撤回后剩余原因 label 仍可读');
  }

  // 刷新读回：磁盘只剩 3 条，其他任务的反馈不受影响
  const persisted = readState().feedbacks.filter((f) => f.taskId === taskId);
  assert.equal(persisted.length, 3, '磁盘应只剩 3 条');
  assert.equal(persisted.some((f) => f.feedbackId === target.id), false);
  assert.equal((await revokeFeedback(target.id)).status, 404, '重复撤回同一条 → 404（按条边界）');

  // actor 隔离：另一个 owner 的 Feed 看不到本 actor 的原因反馈
  const previousActor = process.env.TOMORROW_DEMO_ACTOR;
  process.env.TOMORROW_DEMO_ACTOR = 'ds-b1-reasons-alt-owner';
  try {
    const altFeed = await getFeed(auth.issueSession('ds-b1-reasons-alt-owner'));
    const altCard = altFeed.items.find((it) => it.id === taskId);
    assert.ok(altCard, '另一 actor 也应能看到任务卡（演示单 owner 数据面）');
    assert.deepEqual(altCard.feedbackItems, [], '反馈原因必须按 actor 隔离，不得串到另一 actor');
  } finally {
    if (previousActor === undefined) delete process.env.TOMORROW_DEMO_ACTOR;
    else process.env.TOMORROW_DEMO_ACTOR = previousActor;
  }
  // 恢复后本 actor 读回仍为 3 条（隔离读写无副作用）
  assert.equal((await getCard(taskId)).feedbackItems.length, 3);
});
