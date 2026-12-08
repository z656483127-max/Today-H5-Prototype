// ds-batch2-router.test.mjs —— 批次 2 反例（TDD 红灯）：T2.2 路由三档 M-02（L1 准入 route）
// 基线：19e5710（全量 1367 绿 + 批次 1 反例 7 组 46/46 绿）。
// 用途：TDD 红灯——现在应失败（server/tomorrow/router.js 未实现，属「缺功能」，不是夹具/语法错误）；
//       Codex 按本文件头契约接线后，同一命令应转绿。本文件只冻结验收口径，不改产品代码。
//
// 【目标行为（Today M-02 · 路由三档）】候选进入路由判定，返回三档之一：
//   fast   = 快车道直接处理（高价值，进投递准备）
//   queue  = 进队列等下一轮批量（普通候选）
//   refuse = 不处理（低质/明确拒绝），但必须带具体 reasonCode（原因签，不静默丢弃）
//   每条结果另带 confidence 0..1（置信签：要不要人工复核）。
//   refuse 的候选不得进入任何下游（不排队、不进 Feed、不进推送候选）。
//
// 【分层定位（VOCAB 规格，禁止混轴）】
//   L1 准入 route（本文件）= fast | queue | refuse + reasonCode + confidence 0..1 —— "这条信息值不值得看"
//   L2 期望 route（server/p5/router.js：drop/pool/fast/merge）= "这个意图走哪条执行管道" —— 不同轴，禁止合并
//   L3 呈现 decision（give_now/give_brief/later/skip）= "这张卡以什么形态呈现" —— 不同轴
//   依据：
//     - target/EXTRACT-架构总图-功能机制清单.json D2a（路由三档）/ D2b（9 值 outcome）/ J5.1（五种签）/ J5.2（签→动作）
//     - target/VOCAB-判断与呈现状态词汇分层规格-v1.md §一（L1 = fast/queue/refuse + confidence 0-1 + reasonCode；未实现）
//     - target/EXTRACT-可提取可用内容清单-v2.md §2.1（router：fast/queue/refuse + reasonCode + confidence 0–1，材料 S:202-204）
//     - target/CROSS-VALIDATE-完整交付包.md §3.1 判断管道（candidates → router → importance → act）
//
// 【冻结契约（Codex 按此接线；本文件是 M-02 的唯一验收口径）】
// 0) 模块：server/tomorrow/router.js（ESM，测试用动态 import）。
//    与 server/p5/router.js（L2 期望 route）分属两层：禁止把 L1 三个枚举塞进 p5/router.js，
//    也禁止改 p5/router.js 既有导出（本文件 j 组护栏会检查）。
//    候选形状与 T2.1 M-01 准入通过的 candidate 对齐（id/source/fact/evidences/freshUntil；
//    本模块只读 id/fact/freshUntil + 可选路由信号，其余字段忽略）。
//
// 1) 导出（缺任一 → 契约未接线）：
//      ROUTE_LANES         Object.freeze(['fast','queue','refuse'])
//      DEFAULT_ROUTE_RULES Object.freeze({ fastScore: 80, queueScore: 30 })
//      routeCandidate(candidate, { now, rules } = {})   → result（同步纯函数）
//      routeCandidates(list, { now, rules, queue } = {}) → result[]（同步纯函数；与输入同序同长）
//      createRouteQueue()                               → { enqueue(result) → boolean, list() → result[] }
//    result = { candidateId: string, lane: 'fast'|'queue'|'refuse',
//               reasonCode: string（非空 snake_case，原因签）, confidence: number（0..1，有限，不得 null） }
//    （允许附加字段；入队元数据不得写回 result）
//
// 2) candidate 字段（路由读取；全部字段只读不改写）：
//      id          string 必填非空                  候选 id（取自 M-01 candidate.id）
//      fact        string 必填非空 ≤ 32768 字符     事实正文
//      freshUntil  number(ms) | ISO string 必填可解析  时效截止
//      score       number 可选 0..100               价值信号（缺省/非 0..100 有限数 = 无信号）
//      quality     'high'|'normal'|'low' 可选       显式质量档（缺省/非法 = 无质量信号）
//      taboo       boolean 可选                     命中禁忌（产品硬红线）
//      suppressed  boolean 可选                     命中屏蔽链
//      duplicateOf string 可选非空                  与已有候选重复（同 Today duplicate 语义）
//
// 3) 判定顺序（冻结；先命中者生效，后项不再看）：
//      0 规范化关：非对象 / id 缺失或非空串 / fact 缺失或去空白为空或 >32768 / freshUntil 不可解析
//                     → lane='refuse'  reasonCode='refused_invalid'
//      1 taboo===true           → refuse  'refused_taboo'
//      2 suppressed===true      → refuse  'refused_suppressed'
//      3 duplicateOf 非空        → refuse  'refused_duplicate'
//      4 now >= freshUntil       → refuse  'refused_stale'（含边界：now 恰等于 freshUntil 即过期）
//      5 quality==='low' 或（score 为 0..100 有限数且 score < queueScore）
//                     → refuse  'refused_low_quality'
//      6 quality==='high' 或（score 为 0..100 有限数且 score >= fastScore）
//                     → lane='fast'  reasonCode='fast_high_value'
//      7 其余（含无任何 score/quality 信号）→ lane='queue'  reasonCode='queue_normal'
//    备注：拒绝规则先于快车道（一票否决）；score<queueScore 属低质拒绝，即使 quality='high' 也拒绝。
//    备注：reasonCode 是「为什么这么路由」的原因签——不得为空串、不得只是 lane 值回声；
//          不同拒绝原因必须落到不同原因签（Today 9 值 outcome 的 refused_normalize/refused_router 语义）。
//
// 4) confidence（置信签，0..1 有限数，永不 null/NaN）：
//    - 有明确判定信号（命中任一拒绝规则，或 score/quality 明确指向 fast/queue）→ confidence ≥ 0.5
//    - 无任何 score/quality 信号而落到默认 queue → confidence ≤ 0.5（缺证据不装自信）
//    - 同输入 + 同 rules + 同 now → 同结果（确定性：禁止读 Date.now()/随机/进程内状态）
//
// 5) 批量与下游队列视图（refuse 绝不进下游）：
//    routeCandidates(list, { now, rules, queue })：
//      - 每条 = routeCandidate(list[i], { now, rules })（逐字段一致）
//      - list 非数组 → []（不抛）；元素非法（null/数字/字符串…）→ 该条 refuse 'refused_invalid'（不抛）
//      - queue 存在时：仅 lane==='queue' 的 result 按输入顺序各入队一次；fast/refuse 永不入队
//    createRouteQueue()：
//      - enqueue(result) 只接受 lane==='queue' 且 candidateId 非空的 result → true 并追加；
//        其他（refuse/fast/无效）→ false 且不追加（下游最后一道防线）
//      - list() 返回入队顺序数组的副本（外部改返回值不影响内部）；条目至少可读回
//        { candidateId, lane:'queue', reasonCode, confidence }（允许附加字段）
//
// 6) 纯函数红线：routeCandidate / routeCandidates 不读写存储、不联网、不打印、不改写输入与 rules。
//
// 【反例断言（≥4；本文件冻结 0 + a–j 共 12 组）】
//   0) 契约存在性：三档枚举 / 默认阈值 / 五个入口导出；队列初始为空。
//   a) 高价值候选 → fast（score≥fastScore 或 quality=high；reasonCode 非空，confidence 有把握）。
//   b) 普通候选 → queue（30≤score<80 / quality=normal / 无信号默认 queue，不误杀也不装 fast）。
//   c) 低质/明确拒绝 → refuse（低分/低质/过期/重复/屏蔽/禁忌/规范化失败；拒绝原因具体，≥4 种原因签）。
//   d) refuse 不进下游队列：路由后队列视图只含 queue 档全集（不多不少）；enqueue 拒收 refuse/fast。
//   e) confidence ∈ [0,1] 且 reasonCode 非空/非回声/确定性；三档齐备。
//   f) 判定优先级：硬拒绝一票否决快车道（顺序冻结）。
//   g) rules 阈值可覆盖（必须真读 rules，不得写死阈值；不改写 rules）。
//   h) now 真实参与时效判定（now ≥ freshUntil → refuse；ISO 字符串同样可判）。
//   i) 批量与单条一致、非法元素不炸（逐条 refuse）、纯函数不改写输入。
//   j) 回归护栏（现在应为绿）：L2 期望 route（server/p5/router.js）既有语义不被 L1 准入改写。
//
// 现状（19e5710）：server/tomorrow/router.js 不存在 → 除 j 组护栏外应全红（缺功能）。
// 运行（仓库根）：node --test server/tomorrow/ds-batch2-router.test.mjs
// 接绿要求（Codex）：实现 router.js 后把本文件挂进 package.json 的 test:p5 列表（本文件不改 package.json）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REL_ROUTER = 'server/tomorrow/router.js';
const ROUTER_PATH = path.join(HERE, 'router.js');
const LANES = Object.freeze(['fast', 'queue', 'refuse']);

// 冻结时钟：路由判定必须显式吃 now，不得读墙钟（否则运行环境漂移会让验收不稳定）
const HOUR = 60 * 60 * 1000;
const NOW = Date.parse('2026-12-01T09:00:00.000Z');
const FRESH = NOW + 6 * HOUR;

const MISSING_MSG =
  '❌ 待接线：' + REL_ROUTER + ' 不存在 —— T2.2 路由三档（L1 准入 M-02）尚未实现。' +
  '需要导出 ROUTE_LANES / DEFAULT_ROUTE_RULES / routeCandidate / routeCandidates / createRouteQueue（契约见本文件头注释）。';

const preview = (value) => {
  try {
    const text = JSON.stringify(value);
    if (text === undefined) return String(value);
    return text.length > 300 ? text.slice(0, 300) + '…' : text;
  } catch (_) {
    return String(value);
  }
};

// ---------------- 模块装载（惰性）：模块缺失时每个用例给出「❌ 待接线」红字，而不是文件级崩溃 ----------------
let modulePromise = null;

function loadRouter() {
  if (modulePromise) return modulePromise;
  modulePromise = (async () => {
    assert.ok(fs.existsSync(ROUTER_PATH), MISSING_MSG);
    let mod;
    try {
      mod = await import(pathToFileURL(ROUTER_PATH).href);
    } catch (error) {
      assert.fail(MISSING_MSG + '（文件存在但加载失败：' + String((error && error.message) || error) + '）');
    }
    for (const name of ['ROUTE_LANES', 'DEFAULT_ROUTE_RULES', 'routeCandidate', 'routeCandidates', 'createRouteQueue']) {
      assert.ok(
        mod[name] !== undefined,
        '❌ 待接线：' + REL_ROUTER + ' 缺少导出 ' + name + '（实际导出=' + JSON.stringify(Object.keys(mod)) + '）',
      );
    }
    return mod;
  })();
  return modulePromise;
}

// ---------------- 判定与形状辅助 ----------------
function assertResultShape(result, label) {
  assert.ok(
    result && typeof result === 'object' && !Array.isArray(result),
    label + '：routeCandidate 必须返回结果对象，实际=' + preview(result),
  );
  assert.ok(
    LANES.includes(result.lane),
    label + '：lane 必须 ∈ [fast|queue|refuse]（L1 三档枚举），实际=' + JSON.stringify(result.lane),
  );
  assert.equal(
    typeof result.reasonCode,
    'string',
    label + '：reasonCode 必须是非空字符串（原因签），实际=' + JSON.stringify(result.reasonCode),
  );
  assert.ok(result.reasonCode.trim().length > 0, label + '：reasonCode 不得为空串/纯空白（不得静默拒绝）');
  assert.equal(result.reasonCode, result.reasonCode.trim(), label + '：reasonCode 不得带首尾空白');
  assert.equal(/\s/.test(result.reasonCode), false, label + '：reasonCode 是机器可读原因签，不得含空白');
  assert.match(
    result.reasonCode,
    /^[a-z][a-z0-9_]*$/,
    label + '：reasonCode 必须是稳定 snake_case 原因签，实际=' + JSON.stringify(result.reasonCode),
  );
  assert.notEqual(
    result.reasonCode,
    result.lane,
    label + '：reasonCode 是「为什么这么路由」的原因签，不得只是 lane 值回声（实际=' + result.reasonCode + '）',
  );
  assert.equal(typeof result.confidence, 'number', label + '：confidence 必须是 number（0..1），实际=' + JSON.stringify(result.confidence));
  assert.ok(Number.isFinite(result.confidence), label + '：confidence 必须是有限数（不得 NaN/Infinity），实际=' + preview(result.confidence));
  assert.ok(
    result.confidence >= 0 && result.confidence <= 1,
    label + '：confidence 必须落在 [0,1]，实际=' + result.confidence,
  );
  assert.equal(typeof result.candidateId, 'string', label + '：结果必须带 candidateId（字符串，逐条可追溯），实际=' + preview(result.candidateId));
  return result;
}

// 单条判定：必须同步纯函数（Promise 会让批量逐条契约失效），并做形状/取值校验
function judge(R, candidate, label) {
  const result = R.routeCandidate(candidate, { now: NOW });
  assert.ok(result && typeof result === 'object', label + '：routeCandidate 必须返回结果对象，实际=' + preview(result));
  assert.equal(typeof result.then, 'undefined', label + '：routeCandidate 必须是同步纯函数（不得返回 Promise）');
  return assertResultShape(result, label);
}

// 带额外参数的单条判定（rules / now 覆盖）
function judgeWith(R, candidate, options, label) {
  const result = R.routeCandidate(candidate, { now: NOW, ...options });
  assert.ok(result && typeof result === 'object', label + '：routeCandidate 必须返回结果对象，实际=' + preview(result));
  assert.equal(typeof result.then, 'undefined', label + '：routeCandidate 必须是同步纯函数（不得返回 Promise）');
  return assertResultShape(result, label);
}

// 批量判定：必须同步返回数组（逐条结果）
function judgeList(R, list, options, label) {
  const results = R.routeCandidates(list, { now: NOW, ...(options || {}) });
  assert.equal(typeof results?.then, 'undefined', label + '：routeCandidates 必须是同步纯函数（不得返回 Promise）');
  assert.ok(Array.isArray(results), label + '：routeCandidates 必须返回数组（逐条结果），实际=' + preview(results));
  return results.map((result, index) => assertResultShape(result, label + '/第' + index + '条'));
}

// ---------------- 候选夹具（形状对齐 T2.1 M-01 准入通过 candidate：id/fact/evidences/freshUntil） ----------------
const candidate = (overrides = {}) => ({
  id: 'cand-b2-1',
  fact: '明天下午三点和小李对齐方案',
  freshUntil: FRESH,
  ...overrides,
});

// ==================================================================================
// 0) 契约存在性 + 三档枚举 / 默认阈值 / 队列视图入口
// ==================================================================================
test('M-02-0 契约存在性：三档枚举冻结 + 默认阈值 + routeCandidate/routeCandidates/createRouteQueue', async () => {
  const R = await loadRouter();

  assert.deepEqual([...R.ROUTE_LANES], ['fast', 'queue', 'refuse'], 'ROUTE_LANES 必须恰好三档（D2a 路由三档）且顺序稳定');
  assert.ok(Object.isFrozen(R.ROUTE_LANES), 'ROUTE_LANES 必须冻结（运行时不得被聚合写入污染）');
  assert.equal(R.DEFAULT_ROUTE_RULES.fastScore, 80, '默认快车道阈值 fastScore=80（冻结口径）');
  assert.equal(R.DEFAULT_ROUTE_RULES.queueScore, 30, '默认队列/拒绝阈值 queueScore=30（冻结口径）');
  assert.ok(Object.isFrozen(R.DEFAULT_ROUTE_RULES), 'DEFAULT_ROUTE_RULES 必须冻结');

  const queue = R.createRouteQueue();
  assert.ok(queue && typeof queue.enqueue === 'function', 'createRouteQueue() 必须返回含 enqueue 的队列视图');
  assert.ok(typeof queue.list === 'function', 'createRouteQueue() 必须返回含 list 的队列视图（唯一读口）');
  assert.deepEqual(queue.list(), [], '新队列视图初始为空');
});

// ==================================================================================
// a) 高价值候选 → fast（快车道直接处理；reasonCode 非空）
// ==================================================================================
test('M-02-a 高价值候选 → fast（reasonCode 非空、confidence 有把握）', async () => {
  const R = await loadRouter();

  const fast = judge(R, candidate({ id: 'cand-high', score: 95 }), 'a/score=95');
  assert.equal(fast.lane, 'fast', 'score=95 ≥ fastScore → fast 快车道（不排队）');
  assert.equal(fast.candidateId, 'cand-high', 'fast 结果必须带候选 id（逐条可追溯）');
  assert.ok(fast.confidence >= 0.5, '明确高价值信号 → confidence ≥ 0.5，实际=' + fast.confidence);

  const byQuality = judge(R, candidate({ id: 'cand-high-quality', score: 55, quality: 'high' }), 'a/quality=high');
  assert.equal(byQuality.lane, 'fast', 'quality=high 是明确高价值信号 → fast（即使 score 只有 55）');

  const atThreshold = judge(R, candidate({ id: 'cand-fast-edge', score: 80 }), 'a/score=80');
  assert.equal(atThreshold.lane, 'fast', 'score == fastScore（80）含边界 → fast');
});

// ==================================================================================
// b) 普通候选 → queue（进队列等下一轮批量）
// ==================================================================================
test('M-02-b 普通候选 → queue（30≤score<80 / quality=normal / 无信号默认 queue）', async () => {
  const R = await loadRouter();

  const normal = judge(R, candidate({ id: 'cand-normal', score: 55 }), 'b/score=55');
  assert.equal(normal.lane, 'queue', '30 ≤ score=55 < 80 → queue（等下一轮批量）');
  assert.ok(normal.confidence >= 0.5, '有明确 score 信号 → confidence ≥ 0.5，实际=' + normal.confidence);

  const atFloor = judge(R, candidate({ id: 'cand-queue-edge', score: 30 }), 'b/score=30');
  assert.equal(atFloor.lane, 'queue', 'score == queueScore（30）含边界 → queue（不拒绝）');

  const byQuality = judge(R, candidate({ id: 'cand-normal-quality', quality: 'normal' }), 'b/quality=normal');
  assert.equal(byQuality.lane, 'queue', 'quality=normal → queue');

  const noSignal = judge(R, candidate({ id: 'cand-no-signal' }), 'b/无任何价值信号');
  assert.equal(noSignal.lane, 'queue', '无 score/quality 信号默认 queue（缺信号不误杀，也不装 fast）');

  const malformedScore = judge(R, candidate({ id: 'cand-bad-score', score: 150 }), 'b/score 越界');
  assert.equal(malformedScore.lane, 'queue', 'score 非 0..100 有限数 → 视为无信号（不按 150 判 fast，也不误判 refuse）');
});

// ==================================================================================
// c) 低质/明确拒绝候选 → refuse（不处理，但原因具体，不静默）
// ==================================================================================
test('M-02-c 低质/明确拒绝候选 → refuse（低分/低质/过期/重复/屏蔽/禁忌/规范化失败）', async () => {
  const R = await loadRouter();

  const cases = [
    ['score<queueScore（10）', candidate({ id: 'cand-low-score', score: 10 })],
    ['score=29（queueScore 下方一条）', candidate({ id: 'cand-low-edge', score: 29 })],
    ['quality=low（即使 score=95）', candidate({ id: 'cand-low-quality', score: 95, quality: 'low' })],
    ['freshUntil 已过', candidate({ id: 'cand-stale', freshUntil: NOW - 1 })],
    ['duplicateOf 命中重复', candidate({ id: 'cand-dup', duplicateOf: 'cand-old' })],
    ['suppressed 命中屏蔽链', candidate({ id: 'cand-sup', suppressed: true })],
    ['taboo 命中禁忌', candidate({ id: 'cand-taboo', taboo: true })],
    ['id 为空串（规范化失败）', candidate({ id: '' })],
    ['fact 纯空白（规范化失败）', candidate({ fact: '  \n\t ' })],
    ['freshUntil 不可解析（规范化失败）', candidate({ freshUntil: 'not-a-date' })],
  ];

  const codes = [];
  for (const [label, input] of cases) {
    const result = judge(R, input, 'c/' + label);
    assert.equal(result.lane, 'refuse', label + ' 必须 refuse（不处理），实际 lane=' + result.lane);
    codes.push(result.reasonCode);
  }

  // 非对象候选同样必须显式 refuse（规范化关），不得 throw
  const notObject = judge(R, null, 'c/null');
  assert.equal(notObject.lane, 'refuse', '非对象候选必须 refuse（规范化关），不得 throw');
  codes.push(notObject.reasonCode);

  // 原因签必须具体：不同拒绝原因落到不同原因签（不得一律 'refused'）
  assert.ok(
    new Set(codes).size >= 4,
    '拒绝原因必须具体：≥4 种不同 reasonCode（原因签回答「为什么这么路由」），实际=' + preview(codes),
  );
});

// ==================================================================================
// d) refuse 的候选不进下游队列：路由后队列视图只含 queue 档全集（不多不少）
// ==================================================================================
test('M-02-d refuse 候选不进下游队列：路由后 list 只含 queue 档，refuse/fast 均缺席', async () => {
  const R = await loadRouter();
  const queue = R.createRouteQueue();

  const batch = [
    candidate({ id: 'cand-d-high', score: 95 }),
    candidate({ id: 'cand-d-normal', score: 55 }),
    candidate({ id: 'cand-d-low', score: 10 }),
    candidate({ id: 'cand-d-stale', freshUntil: NOW - 1 }),
    candidate({ id: 'cand-d-taboo', taboo: true }),
  ];
  const results = judgeList(R, batch, { queue }, 'd/混合批次');
  assert.equal(results.length, batch.length, 'routeCandidates 必须逐条返回结果（与输入同长）');
  assert.deepEqual(
    results.map((result) => result.lane),
    ['fast', 'queue', 'refuse', 'refuse', 'refuse'],
    '混合批次逐条分档：高价值→fast，普通→queue，低质/过期/禁忌→refuse',
  );

  const listed = queue.list();
  assert.equal(listed.length, 1, '下游队列只应收到 queue 档 1 条（fast 直接处理、refuse 不处理）');
  const queuedIds = results.filter((result) => result.lane === 'queue').map((result) => result.candidateId);
  assert.deepEqual(
    listed.map((entry) => entry.candidateId),
    queuedIds,
    '队列视图必须等于路由结果里 queue 档的全集（不多不少）',
  );
  assert.equal(listed.some((entry) => entry.candidateId === 'cand-d-low'), false, 'refuse 候选严禁进入下游队列（不排队）');
  assert.equal(listed.some((entry) => entry.candidateId === 'cand-d-stale'), false, '过期 refuse 严禁进入下游队列');
  assert.equal(listed.some((entry) => entry.candidateId === 'cand-d-taboo'), false, '禁忌 refuse 严禁进入下游队列');
  assert.equal(listed.some((entry) => entry.candidateId === 'cand-d-high'), false, 'fast 不进队列（快车道直接处理）');
  assert.equal(listed.some((entry) => entry.lane !== 'queue'), false, '队列视图里不得出现任何非 queue 档条目');

  // 队列条目核心四字段可读回（下游/人工复核可追溯）
  const entry = listed[0];
  assert.equal(entry.candidateId, 'cand-d-normal');
  assert.equal(entry.lane, 'queue');
  assert.equal(typeof entry.reasonCode, 'string');
  assert.ok(entry.reasonCode.trim().length > 0, '队列条目必须保留原因签（原因签不得因入队丢失）');
  assert.equal(typeof entry.confidence, 'number');
});

// ==================================================================================
// d2) 下游队列是最后一道防线：误传 refuse/fast 也进不去；list 副本；跨批保序累积
// ==================================================================================
test('M-02-d2 enqueue 拒收 refuse/fast（最后防线）；list 返回副本；跨批保持入队顺序', async () => {
  const R = await loadRouter();
  const queue = R.createRouteQueue();

  const refused = judge(R, candidate({ id: 'cand-enq-refused', score: 10 }), 'd2/refuse');
  const fast = judge(R, candidate({ id: 'cand-enq-fast', score: 95 }), 'd2/fast');
  const queued = judge(R, candidate({ id: 'cand-enq-q1', score: 55 }), 'd2/queue');

  assert.equal(queue.enqueue(refused), false, 'enqueue(refuse) 必须拒收并返回 false（refuse 不进任何下游）');
  assert.equal(queue.enqueue(fast), false, 'enqueue(fast) 必须拒收（快车道不进队列）');
  assert.equal(queue.list().length, 0, '被拒收的结果不得出现在队列视图里');
  assert.equal(queue.enqueue(queued), true, 'enqueue(queue) 必须收下并返回 true');
  assert.equal(queue.list().length, 1, '收到的 queue 档应进入队列视图');

  const copy = queue.list();
  copy.push({ candidateId: 'cand-fake' });
  assert.equal(queue.list().length, 1, 'list() 必须返回副本（外部改返回值不得污染内部队列）');

  judgeList(R, [candidate({ id: 'cand-enq-q2', score: 55 }), candidate({ id: 'cand-enq-q3', score: 55 })], { queue }, 'd2/第二批');
  assert.deepEqual(
    queue.list().map((entry) => entry.candidateId),
    ['cand-enq-q1', 'cand-enq-q2', 'cand-enq-q3'],
    '队列必须按路由/入队顺序累积（下一轮批量按此顺序消费）',
  );

  // 不注入 queue 时也必须正常工作（队列视图是可选下游，不是硬依赖）
  assert.doesNotThrow(
    () => R.routeCandidates([candidate({ id: 'cand-enq-nq', score: 55 })], { now: NOW }),
    'routeCandidates 未注入 queue 时不得抛错',
  );
});

// ==================================================================================
// e) confidence ∈ [0,1]、reasonCode 非空/非回声/确定性；三档齐备
// ==================================================================================
test('M-02-e confidence ∈ [0,1] 且 reasonCode 非空、确定、不回声 lane（全矩阵）', async () => {
  const R = await loadRouter();

  const matrix = [
    ['fast/score=95', candidate({ id: 'cand-e-fast', score: 95 })],
    ['queue/score=55', candidate({ id: 'cand-e-normal', score: 55 })],
    ['queue/无信号', candidate({ id: 'cand-e-nosignal' })],
    ['refuse/低分', candidate({ id: 'cand-e-low', score: 10 })],
    ['refuse/低质', candidate({ id: 'cand-e-lowq', quality: 'low' })],
    ['refuse/过期', candidate({ id: 'cand-e-stale', freshUntil: NOW - 1 })],
    ['refuse/重复', candidate({ id: 'cand-e-dup', duplicateOf: 'cand-old' })],
    ['refuse/屏蔽', candidate({ id: 'cand-e-sup', suppressed: true })],
    ['refuse/禁忌', candidate({ id: 'cand-e-taboo', taboo: true })],
    ['refuse/规范化失败', candidate({ id: 'cand-e-invalid', fact: '' })],
  ];

  const seenLanes = new Set();
  for (const [label, input] of matrix) {
    const result = judge(R, input, 'e/' + label);
    seenLanes.add(result.lane);
    const again = judge(R, input, 'e/' + label + '（重复判定）');
    assert.deepEqual(again, result, label + '：同一输入 + 同 rules + 同 now 必须得到同一结果（确定性，不读墙钟/随机）');
  }
  assert.deepEqual(
    [...seenLanes].sort(),
    [...LANES].sort(),
    '三档必须齐备：矩阵应覆盖 fast/queue/refuse 全部三档，实际=' + preview([...seenLanes]),
  );

  // confidence 语义：明确信号有把握；无信号默认 queue 不装自信
  assert.ok(judge(R, candidate({ id: 'cand-e-h', score: 95 }), 'e/high').confidence >= 0.5, '明确高价值信号 → confidence ≥ 0.5');
  assert.ok(judge(R, candidate({ id: 'cand-e-n', score: 55 }), 'e/normal').confidence >= 0.5, '明确 score 信号 → confidence ≥ 0.5');
  assert.ok(judge(R, candidate({ id: 'cand-e-t', taboo: true }), 'e/taboo').confidence >= 0.5, '明确拒绝信号 → confidence ≥ 0.5');
  assert.ok(
    judge(R, candidate({ id: 'cand-e-ns' }), 'e/no-signal').confidence <= 0.5,
    '无任何价值信号而默认 queue：confidence ≤ 0.5（缺证据不装自信，交下一层复核）',
  );
});

// ==================================================================================
// f) 判定优先级：硬拒绝一票否决快车道（顺序冻结）
// ==================================================================================
test('M-02-f 判定优先级：硬拒绝先于快车道（顺序冻结）', async () => {
  const R = await loadRouter();

  const hardRefusals = [
    ['taboo + score=95', candidate({ id: 'cand-f-taboo', score: 95, taboo: true })],
    ['suppressed + score=95', candidate({ id: 'cand-f-sup', score: 95, suppressed: true })],
    ['duplicateOf + score=95', candidate({ id: 'cand-f-dup', score: 95, duplicateOf: 'cand-old' })],
    ['过期 + score=95', candidate({ id: 'cand-f-stale', score: 95, freshUntil: NOW - 1 })],
    ['quality=low + score=95', candidate({ id: 'cand-f-lowq', score: 95, quality: 'low' })],
    ['规范化失败 + score=95', candidate({ id: '', score: 95 })],
  ];
  for (const [label, input] of hardRefusals) {
    assert.equal(judge(R, input, 'f/' + label).lane, 'refuse', label + ' 必须先于快车道被拒绝（拒绝规则一票否决）');
  }

  const both = judge(R, candidate({ id: 'cand-f-mixed', score: 95, quality: 'low' }), 'f/quality=low + score=95');
  assert.equal(both.lane, 'refuse', '低质否决优先于高分快车道（矛盾输入保守拒绝，不混档）');

  const highQualityLowScore = judge(R, candidate({ id: 'cand-f-mixed-2', score: 10, quality: 'high' }), 'f/quality=high + score=10');
  assert.equal(highQualityLowScore.lane, 'refuse', 'score<queueScore 的低分否决同样优先于 quality=high（矛盾输入保守拒绝）');
});

// ==================================================================================
// g) rules 阈值可覆盖：必须真读 rules，不得写死阈值；不改写 rules
// ==================================================================================
test('M-02-g rules 阈值可覆盖（不得写死 80/30；部分覆盖保留默认；不改写 rules）', async () => {
  const R = await loadRouter();

  const midScore = candidate({ id: 'cand-g-mid', score: 50 });
  assert.equal(judge(R, midScore, 'g/默认').lane, 'queue', '默认阈值：score=50 → queue');
  assert.equal(
    judgeWith(R, midScore, { rules: { fastScore: 40 } }, 'g/fastScore=40').lane,
    'fast',
    'fastScore 覆盖为 40 后 score=50 → fast（证明 rules 被真读，不是写死阈值）',
  );

  const lowScore = candidate({ id: 'cand-g-low', score: 20 });
  assert.equal(judge(R, lowScore, 'g/默认低分').lane, 'refuse', '默认阈值：score=20 < 30 → refuse');
  assert.equal(
    judgeWith(R, lowScore, { rules: { queueScore: 10 } }, 'g/queueScore=10').lane,
    'queue',
    'queueScore 覆盖为 10 后 score=20 → queue（不再低质拒绝）',
  );

  assert.equal(
    judgeWith(R, lowScore, { rules: { fastScore: 90 } }, 'g/仅覆盖 fastScore').lane,
    'refuse',
    '只覆盖 fastScore 时 queueScore 保持默认（部分覆盖不重置其它阈值）',
  );

  const rules = { fastScore: 40 };
  judgeWith(R, midScore, { rules }, 'g/rules 不被改写');
  assert.deepEqual(rules, { fastScore: 40 }, 'routeCandidate 不得改写调用方传入的 rules 对象');
});

// ==================================================================================
// h) now 真实参与时效判定（含边界；ISO 字符串同样可判）
// ==================================================================================
test('M-02-h now 真实参与时效判定：now ≥ freshUntil → refuse；未过期不受影响', async () => {
  const R = await loadRouter();

  const barelyFresh = candidate({ id: 'cand-h-fresh', freshUntil: NOW + 1 });
  assert.equal(judge(R, barelyFresh, 'h/未过期 1ms').lane, 'queue', 'freshUntil=NOW+1ms 未过期 → 不拒绝（无价值信号 → queue）');

  const atBoundary = candidate({ id: 'cand-h-boundary', freshUntil: NOW });
  assert.equal(judge(R, atBoundary, 'h/恰好到期').lane, 'refuse', 'now 恰好等于 freshUntil（含边界）→ 过期拒绝');

  const shifted = candidate({ id: 'cand-h-shifted', freshUntil: NOW });
  assert.equal(
    judgeWith(R, shifted, { now: NOW - HOUR }, 'h/now 回拨').lane,
    'queue',
    '同一个候选 now 更早（未到期）→ 不拒绝（证明 now 被真用，不是写死 Date.now）',
  );

  const isoFresh = candidate({ id: 'cand-h-iso', freshUntil: new Date(NOW + HOUR).toISOString() });
  assert.equal(judge(R, isoFresh, 'h/ISO freshUntil').lane, 'queue', 'freshUntil 为 ISO 字符串时同样可解析判定');

  const isoStale = candidate({ id: 'cand-h-iso-stale', freshUntil: new Date(NOW - HOUR).toISOString() });
  assert.equal(judge(R, isoStale, 'h/ISO 已过期').lane, 'refuse', 'ISO 字符串已过期同样 refuse');
});

// ==================================================================================
// i) 批量与单条一致、非法元素不炸（逐条 refuse）、纯函数不改写输入
// ==================================================================================
test('M-02-i 批量逐条与单条一致；非法元素逐条 refuse 不炸；纯函数不改写输入', async () => {
  const R = await loadRouter();

  const list = [candidate({ id: 'cand-i-1', score: 55 }), candidate({ id: 'cand-i-2', score: 95 }), candidate({ id: 'cand-i-3', score: 10 })];
  const listSnapshot = JSON.stringify(list);
  const batch = judgeList(R, list, null, 'i/批次');
  assert.equal(batch.length, list.length, 'routeCandidates 结果长度必须等于输入长度');
  for (let index = 0; index < list.length; index += 1) {
    assert.deepEqual(
      batch[index],
      judge(R, list[index], 'i/单条 ' + index),
      '第 ' + index + ' 条批量结果必须与单条 routeCandidate 逐字段一致',
    );
  }
  assert.equal(JSON.stringify(list), listSnapshot, 'routeCandidates 不得改写输入候选数组/候选对象');

  const single = candidate({ id: 'cand-i-pure', score: 55 });
  const singleSnapshot = JSON.stringify(single);
  judge(R, single, 'i/纯函数');
  assert.equal(JSON.stringify(single), singleSnapshot, 'routeCandidate 不得改写输入候选（纯函数）');

  // 非数组入参 → []（不抛；准入面不得因上游脏数据崩）
  assert.deepEqual(judgeList(R, null, null, 'i/null 入参'), [], 'routeCandidates(list 非数组) → []，不得抛错');
  assert.deepEqual(judgeList(R, undefined, null, 'i/undefined 入参'), [], 'routeCandidates(undefined) → []，不得抛错');

  // 非法元素：逐条 refuse（不抛、不静默跳过、不改变条数）
  const mixed = judgeList(R, [null, 42, 'garbage', candidate({ id: 'cand-i-4' })], null, 'i/混合脏数据');
  assert.equal(mixed.length, 4, '脏数据不得让批次少条/炸掉（逐条给出 refuse 结果）');
  for (const result of mixed.slice(0, 3)) {
    assert.equal(result.lane, 'refuse', '非法元素必须逐条 refuse（规范化关），不得静默跳过');
    assert.equal(typeof result.candidateId, 'string', '非法元素的结果也必须带 candidateId 字符串（取不到 id 时为 ""）');
  }
  assert.equal(mixed[3].lane, 'queue', '脏数据不得影响同批合法候选的判定');
});

// ==================================================================================
// j) 回归护栏（现在应为绿）：L2 期望 route（server/p5/router.js）既有语义不被 L1 准入改写
//    L1（本文件）与 L2 不同轴：不得把 fast/queue/refuse 塞进 p5 的 drop/pool/fast/merge，
//    也不得改 p5/router.js 既有导出（abstain → reasonCode='tag_abstain'、confidence=null）。
// ==================================================================================
test('M-02-j 回归护栏：server/p5/router.js 的 L2 既有语义保持不变', async () => {
  const { route } = await import('../p5/router.js');
  assert.equal(typeof route, 'function', 'L2 期望 route（p5/router.js）必须仍导出 route 函数');

  const abstained = route({ abstain: true, abstainReason: 'no_signal' });
  assert.equal(abstained.ok, true, 'L2 abstain 结果 ok:true 保持不变');
  assert.equal(abstained.abstained, true, 'L2 abstain 语义保持不变');
  assert.equal(abstained.reasonCode, 'tag_abstain', "L2 abstain 的 reasonCode='tag_abstain' 保持不变（不得被 L1 原因签覆盖）");
  assert.equal(abstained.confidence, null, 'L2 规则路由 confidence:null（L1 才有 0..1 置信签），不得被改写');

  const noRule = route({ eventId: 'ev-ds-b2-router', intent: 'unknown_intent', urgency: 'low' });
  assert.equal(noRule.ok, true, 'L2 无规则时仍返回 ok:true（不抛）');
  assert.equal(noRule.abstained, true, 'L2 未知 intent 仍 abstain（既有语义不被 L1 改写）');
  assert.equal(noRule.confidence, null, 'L2 无规则结果 confidence 仍为 null');
});
