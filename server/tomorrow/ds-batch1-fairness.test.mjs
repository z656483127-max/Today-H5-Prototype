// ds-batch1-fairness.test.mjs —— 批次 1 反例（TDD 红灯）：aged_fairness 选择策略 + 判断重要度二分。
// 基线 c2de26e（全量 1324 全绿）现状：
//   1) judge4 只输出 keep/reform/defer/drop 四态 + 三档 item.imp，没有 important/not_important 二值重要度；
//   2) proactiveScheduler 只有固定顺序（buildProactiveSnapshot 按输入顺序进 pushQueue），
//      没有 selectionStrategy，更没有 aging 公平 —— 低分老任务会被高分新任务永远压住。
// 接线后（Codex）本文件应全绿。纯函数用例，不需要临时数据目录 / actor 隔离 / SQLite 迁移（同 proactiveScheduler.test.mjs）。
// 依据（Today 客户端决策痕迹 schema 字节直证，见 target/AUDIT-4确定性终审-v1.md E3/E4、chunk 1c2kt779c_qjf.js）：
//   selectionStrategy: enum(["none","model_priority","aged_fairness"])
//   assessments[].verdict: enum(["important","not_important"])
import test from 'node:test';
import assert from 'node:assert/strict';
import { judge4 } from './judge/judge4.js';

// ---------------- 共用夹具（冻结时钟 / 冻结阈值 / 全部参数组合） ----------------
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = Date.parse('2026-12-01T09:00:00.000Z');
// 公平阈值显式传参，测试不依赖实现里的默认值：等待 ≥ maxWaitMs 的候选必须优先于未达阈值的候选，
// 否则「低分任务永远排不上」。7 天是冻结的验收口径。
const MAX_WAIT_MS = 7 * DAY;
const BASE_P = { capacity: 'ok', context: 'work', relation: 'core', timing: 'yes' };
const ALL_P = [];
for (const capacity of ['ok', 'tight', 'full']) {
  for (const context of ['work', 'commute', 'home', 'rest']) {
    for (const relation of ['core', 'mid', 'low']) {
      for (const timing of ['yes', 'later', 'no']) ALL_P.push({ capacity, context, relation, timing });
    }
  }
}
const item = (imp) => ({ imp, cap: 'low', ctx: ['工作'], rel: 'core' });
const NO_SIGNAL_ITEM = { cap: 'low', ctx: ['工作'], rel: 'core' }; // 无 imp 信号 = 没有重要度证据

// 二值重要度读取器：允许 { important: true|false } 或 { importance: 'important'|'not_important' } 两种表示。
// 三档 mid/low/high 残留、或布尔与枚举互相矛盾，都判红（「布尔混用」不许留）。
const BINARY_IMPORTANCE = ['important', 'not_important'];
function importanceOf(j, where = '') {
  const at = where ? '（' + where + '）' : '';
  assert.ok(j && typeof j === 'object', 'judge4 未返回对象' + at + '：' + JSON.stringify(j));
  const hasBool = typeof j.important === 'boolean';
  const hasEnum = j.importance !== undefined;
  assert.ok(
    hasBool || hasEnum,
    'judge4 返回结构缺少二值重要度' + at + '：需要 important: boolean 或 importance: "important"|"not_important"；' +
      '当前字段 ' + JSON.stringify(Object.keys(j)),
  );
  if (hasEnum) {
    assert.ok(
      BINARY_IMPORTANCE.includes(j.importance),
      'importance 必须是二值 important|not_important' + at + '，实际 ' + JSON.stringify(j.importance) +
        '（不许保留 high/mid/low 三档或其它中间档）',
    );
  }
  if (hasBool && hasEnum) {
    assert.equal(
      j.importance,
      j.important ? 'important' : 'not_important',
      '布尔 important 与枚举 importance 自相矛盾（布尔混用）' + at + '：' +
        JSON.stringify({ important: j.important, importance: j.importance }),
    );
  }
  return hasBool ? (j.important ? 'important' : 'not_important') : j.importance;
}

// ==================================================================================
// 一、重要度二分：judge4 输出 important / not_important 二值
// 契约：无重要度信号（无 imp / 空条目）默认 not_important；有高重要度信号 → important；
//       输出只能是二值，不出现 mid 第三档；重要度是条目信号，不随此刻四参数翻转。
// ==================================================================================

test('重要度二分：高重要度信号 → important（返回结构含二值字段）', () => {
  const j = judge4(item('high'), BASE_P);
  assert.equal(importanceOf(j), 'important', '高重要度信号（item.imp=high）应输出 important');
});

test('重要度二分：没有重要度信号 → 默认 not_important', () => {
  assert.equal(
    importanceOf(judge4(NO_SIGNAL_ITEM, BASE_P)),
    'not_important',
    '无 imp 信号应默认 not_important（不猜成重要）',
  );
  assert.equal(
    importanceOf(judge4({}, BASE_P)),
    'not_important',
    '空条目无任何信号应默认 not_important',
  );
});

test('重要度二分：三档 mid/low/high 都收敛进二值，不出现第三档', () => {
  for (const imp of ['high', 'mid', 'low']) {
    const got = importanceOf(judge4(item(imp), BASE_P), 'item.imp=' + imp);
    assert.ok(BINARY_IMPORTANCE.includes(got), 'item.imp=' + imp + ' 的输出必须落在 important/not_important 二值内');
  }
});

test('重要度二分是条目信号，不随此刻四参数（108 组合）翻转', () => {
  for (const P of ALL_P) {
    assert.equal(
      importanceOf(judge4(item('high'), P), 'P=' + JSON.stringify(P)),
      'important',
      '高重要度信号在任何 P 下都应是 important',
    );
    assert.equal(
      importanceOf(judge4(NO_SIGNAL_ITEM, P), 'P=' + JSON.stringify(P)),
      'not_important',
      '无信号在任何 P 下都应默认 not_important',
    );
  }
});

// ==================================================================================
// 二、aged_fairness 选择策略：等待越久优先级越高，防「低分任务永远排不上」
//
// 契约（本文件冻结；proactiveScheduler.js 需新增导出）：
//   SELECTION_STRATEGIES = ['none','model_priority','aged_fairness']（与 Today 客户端 selectionStrategy 同枚举）
//   selectByStrategy(candidates, { strategy='none', now=Date.now(), limit=1, maxWaitMs=7*DAY })
//     candidates: [{ taskId, score:number, queuedAt:number|ISO }]；score 越大越优先，queuedAt 越早等待越久
//     返回：按本轮选择顺序排列的候选（最多 limit 条；不改写输入对象）
//       none           = 输入顺序（既有固定排序，兼容旧行为）
//       model_priority = 按 score 降序（同分保持输入顺序），不看等待时长
//       aged_fairness  = 等待 ≥ maxWaitMs 的候选视为「饥饿」，必须先于未达阈值的候选被选中；
//                        未达阈值的候选之间仍按 score 降序，同分者等待更久的在前
//   buildProactiveSnapshot({ tasks, strategy, maxWaitMs, now }) 需接线同一策略决定 pushQueue 顺序
//   （tasks 用 { id, topicKey, state, score, queuedAt }；strategy 缺省/'none' 保持既有输入顺序）
// ==================================================================================

// 动态载入调度器：缺导出时给出「功能未接线」的人话，而不是让整个文件挂成语法错误。
async function scheduler() {
  const mod = await import('./proactiveScheduler.js');
  const missing = ['SELECTION_STRATEGIES', 'selectByStrategy'].filter((k) => typeof mod[k] === 'undefined');
  assert.deepEqual(
    missing,
    [],
    'aged_fairness 尚未接线：proactiveScheduler.js 缺少导出 ' + missing.join('、') +
      '（需新增 SELECTION_STRATEGIES 与 selectByStrategy）',
  );
  return mod;
}

const candidate = (taskId, score, ageMs) => ({ taskId, score, queuedAt: NOW - ageMs });

test('选择策略枚举：none / model_priority / aged_fairness（与 Today 客户端 selectionStrategy 同枚举）', async () => {
  const { SELECTION_STRATEGIES } = await scheduler();
  assert.deepEqual([...SELECTION_STRATEGIES], ['none', 'model_priority', 'aged_fairness']);
  assert.equal(new Set(SELECTION_STRATEGIES).size, 3, '只允许三种选择策略，不许出现第四种');
});

test('策略 none = 既有固定排序（输入顺序），不偷偷改旧行为', async () => {
  const { selectByStrategy } = await scheduler();
  const input = [candidate('new-1', 100, 0), candidate('old-low', 1, 10 * DAY)];
  const frozen = JSON.stringify(input);
  const out = selectByStrategy(input, { strategy: 'none', now: NOW, limit: 2, maxWaitMs: MAX_WAIT_MS });
  assert.deepEqual(out.map((c) => c.taskId), ['new-1', 'old-low'], 'none 必须保持输入顺序（旧固定排序）');
  assert.equal(JSON.stringify(input), frozen, 'selectByStrategy 不得改写输入候选');
});

test('策略 model_priority = 只看分数（高分新任务先）', async () => {
  const { selectByStrategy } = await scheduler();
  const pool = [candidate('old-low', 1, 10 * DAY), candidate('new-1', 100, 0), candidate('new-2', 90, 0)];
  const out = selectByStrategy(pool, { strategy: 'model_priority', now: NOW, limit: 2, maxWaitMs: MAX_WAIT_MS });
  assert.deepEqual(out.map((c) => c.taskId), ['new-1', 'new-2'], 'model_priority 应按 score 降序，忽略等待时长');
});

test('aged_fairness：低分老任务（等待超阈值）与多个高分新任务同时排队 → 老任务先被选中', async () => {
  const { selectByStrategy } = await scheduler();
  const pool = [candidate('new-1', 100, 0), candidate('new-2', 90, 0), candidate('old-low', 1, 10 * DAY)];
  const frozen = JSON.stringify(pool);
  const out = selectByStrategy(pool, { strategy: 'aged_fairness', now: NOW, limit: 1, maxWaitMs: MAX_WAIT_MS });
  assert.deepEqual(
    out.map((c) => c.taskId),
    ['old-low'],
    '等待 10 天已超 maxWaitMs=7 天：低分老任务必须先于高分新任务（否则低分任务永远排不上）',
  );
  assert.equal(JSON.stringify(pool), frozen, 'aged_fairness 选择不得改写输入候选');
});

test('aged_fairness：高分新任务每轮都来，低分老任务仍在 3 轮内被选中（防饿死）', async () => {
  const { selectByStrategy } = await scheduler();
  let pool = [candidate('old-low', 1, 10 * DAY)];
  const picked = [];
  for (let round = 0; round < 6; round += 1) {
    pool = [...pool, candidate('new-high-' + round, 100, 0)]; // 每轮都有新的高分任务插队
    const chosen = selectByStrategy(pool, {
      strategy: 'aged_fairness',
      now: NOW + round * HOUR,
      limit: 1,
      maxWaitMs: MAX_WAIT_MS,
    });
    assert.equal(chosen.length, 1, '每轮应恰好选出 1 条候选');
    picked.push(chosen[0].taskId);
    pool = pool.filter((c) => c.taskId !== chosen[0].taskId);
  }
  const at = picked.indexOf('old-low');
  assert.ok(at >= 0 && at < 3, '低分老任务应在 3 轮内被选中，实际选择顺序：' + picked.join(' → '));
});

test('aged_fairness：未达阈值不打乱分数优先；同分时等待更久的在前', async () => {
  const { selectByStrategy } = await scheduler();
  const priority = selectByStrategy(
    [candidate('old-low', 1, 1 * HOUR), candidate('fresh-high', 100, 0)],
    { strategy: 'aged_fairness', now: NOW, limit: 1, maxWaitMs: MAX_WAIT_MS },
  );
  assert.equal(
    priority[0].taskId,
    'fresh-high',
    '未达 maxWaitMs 时仍按 score 优先（老化必须有上限，不能反转明确的高分优先）',
  );
  const sameScore = selectByStrategy(
    [candidate('younger', 50, 1 * HOUR), candidate('older', 50, 5 * HOUR)],
    { strategy: 'aged_fairness', now: NOW, limit: 2, maxWaitMs: MAX_WAIT_MS },
  );
  assert.deepEqual(
    sameScore.map((c) => c.taskId),
    ['older', 'younger'],
    '同分时候选等待越久越靠前（等待越久优先级越高）',
  );
});

test('aged_fairness 必须接线到 buildProactiveSnapshot 排队（现实现只有固定顺序）', async () => {
  const { buildProactiveSnapshot } = await import('./proactiveScheduler.js');
  const iso = (ms) => new Date(ms).toISOString();
  const tasks = [
    { id: 'new-1', topicKey: 'k1', state: 'pending', score: 100, queuedAt: iso(NOW) },
    { id: 'new-2', topicKey: 'k2', state: 'pending', score: 90, queuedAt: iso(NOW) },
    { id: 'old-low', topicKey: 'k3', state: 'pending', score: 1, queuedAt: iso(NOW - 10 * DAY) },
    { id: 'muted', topicKey: 'k4', state: 'muted', score: 100, queuedAt: iso(NOW) },
  ];
  const snap = buildProactiveSnapshot({ tasks, strategy: 'aged_fairness', maxWaitMs: MAX_WAIT_MS, now: () => NOW });
  assert.ok(
    !snap.pushQueue.some((e) => e.taskId === 'muted'),
    'aged_fairness 不得绕过既有拦截：muted 永不调度',
  );
  assert.equal(
    snap.pushQueue[0] && snap.pushQueue[0].taskId,
    'old-low',
    'buildProactiveSnapshot 必须按 aged_fairness 排队：等待超阈值的低分老任务排第一（现在只有固定输入顺序）',
  );
  const legacy = buildProactiveSnapshot({ tasks, strategy: 'none', now: () => NOW });
  assert.deepEqual(
    legacy.pushQueue.map((e) => e.taskId),
    ['new-1', 'new-2', 'old-low'],
    "strategy:'none' 必须保持既有固定顺序（兼容旧行为）",
  );
});

// ==================================================================================
// 三、回归护栏（现在应为绿：接线不得破坏既有契约）
// ==================================================================================

test('回归护栏：judge4 既有四态 verdict / steps 契约不因加二值重要度而破坏', () => {
  const j = judge4(item('high'), BASE_P);
  assert.ok(['keep', 'reform', 'defer', 'drop'].includes(j.verdict), 'verdict 仍是 keep|reform|defer|drop 四态');
  assert.ok(Array.isArray(j.steps) && j.steps.length >= 6, 'steps 六步结构仍在');
  assert.equal(typeof j.code, 'string', 'code 仍在');
});
