// ds-batch3-bundle.test.mjs —— 批次 3 反例（TDD 红灯）：T3.2 打捆 relationReason 可解释
// 基线：2787d13（全量 1493 绿；批次 1/2 共 12 组冻结反例全绿）。
// 用途：TDD 红灯——现在应「部分红」（打捆已半实现：bundlePlan 能成捆，但产出物没有 relationReason，
//       且无人物/无主题的机器键候选仍会被打包）；Codex 按本文件头契约接线后，同一命令应转绿。
//       本文件只冻结验收口径，不改产品代码、不改 package.json。
//
// 【目标行为（Today 真机 schema · 批次 3 加工面 T3.2）】
//   相关几件事打成 bundle 时必须带 relationReason（为什么放一起，可读文案）；无 reason 不得出 bundle。
//   依据：Today 真机 bundle schema 含 {relationReason, selected}
//   （复盘/CURRENT-STATE.md §四十九：「assessments{verdict,reasonCode} · bundles{relationReason, selected}」）。
//
// 【代码位置（基线 2787d13 用 grep 定位）】
//   - 全仓 `relationReason` 0 命中（待接线）。
//   - 打捆实现唯一落点：server/tomorrow/midLoop.js 的 bundlePlan() / bundleSuggest()；
//     消费端 app/api/tomorrow/insight/bundles/route.js（GET /api/tomorrow/insight/bundles，原样透传 plan.bundles）。
//   - server/tomorrow/insightL1.js 是「事实回溯」主题聚合（topic/count/sources），不是打捆；
//     故本契约落点 = midLoop.bundlePlan 产出 + insight/bundles 路由产出物。
//
// 【冻结契约（Codex 按此接线；本文件是 T3.2 的唯一验收口径）】
// 1) server/tomorrow/midLoop.js 的 bundlePlan({ events, now }) 保持既有返回形状 { bundles, note }；
//    bundles 每项新增字段：
//      relationReason : string —— 非空、去首尾空白后长度 > 2、人类可读中文文案，写出「为什么这几件事放一起」：
//        - 有 person 的捆：文案必须含该人物名（如「王总」）；
//        - 只有主题的捆：文案必须含该主题词（如「会议安排」）；
//        - 不得是机器代号（'related' / 'same_topic' / 'bundle' …）、不得是 key/person/topic 的原样回声、
//          不得是 snake_case 代码（不得只由 ASCII 字母数字下划线组成）；
//        - 同输入 + 同 now → 同 relationReason（纯函数确定性）。
// 2) 「无 reason 不得出 bundle」：
//    - 产出的每个 bundle 必须带合法 relationReason（缺一不可）；
//    - 无关联依据的候选组不得产出 bundle：既无人物、又无人类可读主题（identity_key 主题段为空 / 'misc' /
//      纯机器键如 '||||feedback:xxx'）的候选组 → 不出 bundle；
//    - 允许实现改为「显式拒绝并带 reason」：在返回里加 refused / rejected / skipped 列表（任选其一），
//      每项带非空可读 reason/relationReason（不得静默丢弃）——出现该拒绝通道并带原因同样过关。
// 3) 回归护栏：既有打捆语义不得回归——bundle 既有字段 { key, person, topic, count, lastAt, channels } 保留；
//    ≥2 条同 identity_key 且最近一条在 24h 内才成捆；按 count 降序；MAX_BUNDLES=8 截断；纯函数不改写输入；
//    bundleSuggest 仍输出人话建议（无评分/百分比/置信度）。
// 4) 路由产出物：GET /api/tomorrow/insight/bundles 返回
//    { object:'insight-bundles', bundles, suggestions, note } 的每个 bundle 也必须带 relationReason
//    （不得在路由层丢失）。
//
// 【反例断言（≥3；本文件冻结 0 + a–e 共 8 组）】
//   0) 契约存在性（现在应绿）：bundlePlan 存在且返回 {bundles,note}；bundles 路由存在并接 bundlePlan。
//   a) 有共同主题/人物 → 成捆，且每个 bundle 的 relationReason 非空、去空白长度>2、含中文
//      （现在应红：产出物没有 relationReason 字段）。
//   b) relationReason 是具体原因：人物捆含人物名、主题捆含主题词；不是代号/不是 key 回声；
//      不同依据的捆原因不同（现在应红）。
//   c) 无关联依据 → 不成捆（或显式拒绝带 reason）：机器键/无主题无人物组（现在应红：仍成捆）；
//      单条 / 异主题 / 超 24h 不成捆（现在应绿）。
//   d) 回归护栏（现在应绿）：既有字段/24h 阈值/排序/MAX_BUNDLES/纯函数/bundleSuggest 不回归。
//   e) 路由产出物（现在应红）：GET /insight/bundles 的每个 bundle 带合法 relationReason，且与
//      suggestions 同长、意图字段保留。
//
// 【状态（基线 2787d13）】bundlePlan 已存在（半实现）→ 0/d 组绿；a/b/c(机器键)/e 组红（缺 reason /
//   无依据仍打包）。Codex 接线后应全绿；接绿后把本文件挂进 package.json 的 test:p5 列表
//   （本文件不改 package.json）。
// 运行（仓库根）：node --test server/tomorrow/ds-batch3-bundle.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const REL_MIDLOOP = 'server/tomorrow/midLoop.js';
const REL_ROUTE = 'app/api/tomorrow/insight/bundles/route.js';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-b3-bundle-'));

// ---- 隔离环境：必须在动态 import 产品模块之前设置（store/sqlite 在模块加载期读环境）----
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.P5_SESSION_SECRET = 'ds-b3-bundle-session-secret';
process.env.TOMORROW_DEMO_SESSION = '1';
process.env.TOMORROW_AUTHN_ENABLED = '0'; // 演示单 owner 边界（非账号模式）；显式覆盖宿主环境
process.env.SCHEDULER_ENABLED = '0';
delete process.env.TOMORROW_DEMO_ACTOR;
delete process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED; // 本文件只冻结打捆产出，不掺候选管线
delete process.env.RATE_LIMIT_MAX;
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });
// store/sqlite.js 的迁移/夹具目录按 process.cwd() 解析：要求从仓库根执行 node --test
if (process.cwd() !== ROOT) process.chdir(ROOT);

// 产品代码用 Next 别名/裸包名 import：测试侧注册解析钩子，直调 route handler（同 batch1/2 夹具）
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

// ---- 触发迁移（tomorrow_events 等；路由读事件流需要）----
try {
  const sqlite = await import(pathToFileURL(path.join(ROOT, 'server', 'store', 'sqlite.js')).href);
  sqlite.ensureSqlite?.();
} catch (error) {
  // 存储不可用不应让「纯函数」组陪葬：路由组会以显式「待接线/环境不可用」红字报告
  console.warn('[ds-b3-bundle] sqlite 迁移未触发：' + String((error && error.message) || error));
}

const auth = await import(pathToFileURL(path.join(ROOT, 'server', 'p5', 'auth.js')).href);
const { recordEvent } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'events', 'record.js')).href);
const bundlesRoute = await import(pathToFileURL(path.join(ROOT, REL_ROUTE)).href);

// 纯函数落点（待 Codex 补 relationReason；现在已存在，本文件按契约验收其产出物）
const { bundlePlan, bundleSuggest, MAX_BUNDLES } = await import(
  pathToFileURL(path.join(ROOT, REL_MIDLOOP)).href
);

const ACTOR = 'demo-operator';
const TOKEN = auth.issueSession(ACTOR);
assert.ok(TOKEN, '夹具：P5_SESSION_SECRET 已配置，应能签发会话');

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch (_) { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
});

// ==================================================================================
// 工具与夹具
// ==================================================================================
const H = 60 * 60 * 1000;
// 冻结时钟：bundlePlan 必须显式吃 now，不得读墙钟（与 midLoop 纯函数口径一致）
const NOW = Date.parse('2026-12-01T12:00:00.000Z');

const preview = (value) => {
  try {
    const text = JSON.stringify(value);
    if (text === undefined) return String(value);
    return text.length > 400 ? text.slice(0, 400) + '…' : text;
  } catch (_) {
    return String(value);
  }
};

// 事件夹具：形状对齐 eventReader.listEventsFor 的返回行（至少 identity_key/channel/recorded_at）
const ev = (over = {}) => ({
  identity_key: '会议安排|2026-12-01',
  channel: 'memory',
  recorded_at: new Date(NOW - H).toISOString(),
  ...over,
});

// 人物捆：不同 identity_key 都带同一人物段 → 聚合为一捆（count=4，覆盖 memory/task/plan 渠道）
const personEvents = () => [
  ev({ identity_key: '和王总对齐方案|王总' }),
  ev({ identity_key: '和王总对齐方案|王总', channel: 'task' }),
  ev({ identity_key: '和王总确认时间|王总' }),
  ev({ identity_key: '和王总确认时间|王总', channel: 'plan' }),
];

// 主题捆：identity_key 无人物段（第 2 段是日键），主题段 = 会议安排
const themeEvents = () => [
  ev({ identity_key: '会议安排|2026-12-01' }),
  ev({ identity_key: '会议安排|2026-12-01', channel: 'plan' }),
];

const planOf = (events) => bundlePlan({ events, now: NOW });

// “还有依据”的反面：机器键/退化身份（无人物、无人类可读主题）
const machineKeyGroups = () => [
  {
    label: 'c/无主题退化为 misc',
    events: [
      ev({ identity_key: 'misc|2026-12-01|1' }),
      ev({ identity_key: 'misc|2026-12-01|1', channel: 'task' }),
    ],
  },
  {
    label: 'c/空主题段的纯机器键（feedback 内部键）',
    events: [
      ev({ identity_key: '||||feedback:abc123' }),
      ev({ identity_key: '||||feedback:abc123', channel: 'task' }),
    ],
  },
];

// 代号/占位值黑名单：relationReason 不得只是这些分类标签或机器代号
const BANNED_REASON_VALUES = new Set([
  'related', 'relation', 'bundle', 'bundles', 'same', 'same_topic', 'same_person', 'same_day',
  'group', 'grouped', 'topic', 'person', 'reason', 'reasoncode', 'related_items', 'related_topic',
  '相关', '同主题', '同人物', '同类', '一样', '聚合', '打捆', '可以并起来',
]);
const HUMAN_TEXT = /[\u4e00-\u9fff]/;

// 冻结断言：bundle.relationReason 必须是「可读、具体、非代号」的原因文案。
// 返回去空白后的文案，供 b) 组做进一步具体性断言。
function assertRelationReason(bundle, label) {
  assert.ok(
    bundle && typeof bundle === 'object',
    label + '：bundle 必须是对象，实际=' + preview(bundle),
  );
  assert.equal(
    typeof bundle.relationReason,
    'string',
    label + '：bundle 必须带 relationReason 字符串（回答「为什么放一起」，可读文案）；实际=' + preview(bundle),
  );
  const reason = bundle.relationReason;
  const trimmed = reason.trim();
  assert.ok(
    trimmed.length > 2,
    label + '：relationReason 去首尾空白后长度必须 > 2（不得空串/单字），实际=' + JSON.stringify(reason),
  );
  assert.equal(reason, trimmed, label + '：relationReason 不得带首尾空白，实际=' + JSON.stringify(reason));
  assert.match(
    trimmed,
    HUMAN_TEXT,
    label + '：relationReason 必须是人类可读中文文案（不是机器代号），实际=' + JSON.stringify(reason),
  );
  assert.equal(
    /^[a-z][a-z0-9_]*$/i.test(trimmed),
    false,
    label + "：relationReason 不得是 snake_case/ASCII 机器代号（如 'related'/'same_topic'），实际=" + JSON.stringify(reason),
  );
  assert.equal(
    BANNED_REASON_VALUES.has(trimmed.toLowerCase()),
    false,
    label + '：relationReason 不得只是通用分类标签/占位词，实际=' + JSON.stringify(reason),
  );
  // 不是 key/person/topic 的原样回声：原因要解释「为什么」，不是复述聚合键
  for (const field of ['key', 'person', 'topic']) {
    const value = bundle[field];
    if (typeof value === 'string' && value.trim()) {
      assert.notEqual(
        trimmed,
        value.trim(),
        label + '：relationReason 不得只是 ' + field + ' 的原样回声（实际=' + JSON.stringify(reason) + '）',
      );
    }
  }
  // 具体要素：有人物必须点名人物；只有主题必须点名主题（“含主题/人物/时间等要素”的机器可验部分）
  if (typeof bundle.person === 'string' && bundle.person.trim()) {
    assert.ok(
      trimmed.includes(bundle.person.trim()),
      label + '：有人物的捆，relationReason 必须点名该人物「' + bundle.person + '」；实际=' + JSON.stringify(reason),
    );
  } else if (typeof bundle.topic === 'string' && bundle.topic.trim()) {
    assert.ok(
      trimmed.includes(bundle.topic.trim()),
      label + '：只有主题的捆，relationReason 必须点名该主题「' + bundle.topic + '」；实际=' + JSON.stringify(reason),
    );
  }
  return trimmed;
}

// 无依据组的「不成捆」断言：不得出现在 bundles；若实现选择显式拒绝通道，则每条拒绝必须带可读原因。
function assertNoBundle(plan, label) {
  assert.ok(plan && typeof plan === 'object' && Array.isArray(plan.bundles), label + '：bundlePlan 必须返回 {bundles}');
  assert.equal(
    plan.bundles.length,
    0,
    label + '：无关联依据的候选不得产出 bundle（无 reason 不得出 bundle）；实际=' + preview(plan.bundles),
  );
  const rejectLists = ['refused', 'rejected', 'skipped']
    .map((key) => ({ key, list: plan[key] }))
    .filter(({ list }) => Array.isArray(list));
  for (const { key, list } of rejectLists) {
    for (const entry of list) {
      const reason = [entry?.relationReason, entry?.reason, entry?.message]
        .find((value) => typeof value === 'string' && value.trim());
      assert.ok(
        reason && reason.trim().length > 2,
        label + '：显式拒绝通道 plan.' + key + ' 的每条拒绝必须带非空可读 reason（不得静默丢弃）；实际=' + preview(entry),
      );
    }
  }
}

// ==================================================================================
// 0) 契约存在性（现在应绿）：打捆纯函数 + bundles 路由接线
// ==================================================================================
test('T3.2-0 契约存在性：bundlePlan 返回 {bundles,note}；insight/bundles 路由已接 bundlePlan', () => {
  assert.equal(typeof bundlePlan, 'function', '❌ 待接线：' + REL_MIDLOOP + ' 必须导出 bundlePlan（打捆唯一落点）');
  assert.equal(typeof bundleSuggest, 'function', '❌ 待接线：' + REL_MIDLOOP + ' 必须导出 bundleSuggest');
  assert.ok(Number.isInteger(MAX_BUNDLES) && MAX_BUNDLES > 0, 'MAX_BUNDLES 必须是正整数上限');

  const empty = bundlePlan({ events: [], now: NOW });
  assert.ok(empty && typeof empty === 'object', 'bundlePlan 必须返回对象，实际=' + preview(empty));
  assert.ok(Array.isArray(empty.bundles), 'bundlePlan 必须返回 bundles 数组，实际=' + preview(empty));
  assert.deepEqual(empty.bundles, [], '无事件 → 无 bundle');
  assert.equal(typeof empty.note, 'string', 'bundlePlan 必须保留 note（人话说明），实际=' + preview(empty.note));

  const routeSrc = (() => {
    try { return fs.readFileSync(path.join(ROOT, REL_ROUTE), 'utf8'); } catch (_) { return ''; }
  })();
  assert.ok(routeSrc.length > 0, '❌ 待接线：' + REL_ROUTE + ' 不存在（GET /api/tomorrow/insight/bundles）');
  assert.match(routeSrc, /bundlePlan/, '❌ 待接线：bundles 路由必须调用 bundlePlan（禁止另写一套打捆口径）');
  assert.match(routeSrc, /insight-bundles/, "bundles 路由产出必须保留 object:'insight-bundles' 形状");
  assert.equal(typeof bundlesRoute.GET, 'function', '❌ 待接线：' + REL_ROUTE + ' 必须导出 GET（路由 handler 直调）');
});

// ==================================================================================
// a) 有共同主题/人物 → 成捆，且每个 bundle relationReason 非空、长度>2、含中文
//    现在应红：bundlePlan 产出没有 relationReason 字段
// ==================================================================================
test('T3.2-a 有共同人物/主题 → 成捆且 relationReason 非空可读（长度>2、中文文案）', () => {
  // a1 人物捆（不同 identity_key，同一人物段聚合）
  const personPlan = planOf(personEvents());
  assert.equal(personPlan.bundles.length, 1, '同一人物段的多条事件应聚成一捆，实际=' + preview(personPlan.bundles));
  const personBundle = personPlan.bundles[0];
  assert.equal(personBundle.person, '王总', '人物捆必须保留 person（回归锚点）');
  assert.equal(personBundle.count, 4, '人物捆 count=4（回归锚点）');
  assertRelationReason(personBundle, 'a/人物捆');

  // a2 主题捆（无人物段，按主题聚合）
  const themePlan = planOf(themeEvents());
  assert.equal(themePlan.bundles.length, 1, '同主题的多条事件应聚成一捆，实际=' + preview(themePlan.bundles));
  const themeBundle = themePlan.bundles[0];
  assert.equal(themeBundle.topic, '会议安排', '主题捆必须保留 topic（回归锚点）');
  assert.equal(themeBundle.person, '', '无人物段时 person 为空串（回归锚点）');
  assertRelationReason(themeBundle, 'a/主题捆');

  // a3 同一批里多捆：每一个 bundle 都必须带合法 relationReason（缺一不可）
  const mixedPlan = planOf([...personEvents(), ...themeEvents()]);
  assert.equal(mixedPlan.bundles.length, 2, '一批里应有 2 捆（人物 + 主题），实际=' + preview(mixedPlan.bundles));
  for (const bundle of mixedPlan.bundles) {
    assertRelationReason(bundle, 'a3/' + String(bundle.key || bundle.topic || bundle.person || '?'));
  }
});

// ==================================================================================
// b) relationReason 是具体原因（含主题/人物要素，不是代号/回声；不同依据不同原因）
//    现在应红（无 relationReason）
// ==================================================================================
test('T3.2-b relationReason 具体：人物捆点名人物、主题捆点名主题；代号/回声/通用模板不合格', () => {
  const plan = planOf([...personEvents(), ...themeEvents()]);
  assert.equal(plan.bundles.length, 2, '夹具应产出 2 捆，实际=' + preview(plan.bundles));

  const byPerson = plan.bundles.find((bundle) => bundle.person === '王总');
  const byTheme = plan.bundles.find((bundle) => !bundle.person && bundle.topic === '会议安排');
  assert.ok(byPerson, '夹具缺少人物捆，实际=' + preview(plan.bundles));
  assert.ok(byTheme, '夹具缺少主题捆，实际=' + preview(plan.bundles));

  const personReason = assertRelationReason(byPerson, 'b/人物捆');
  const themeReason = assertRelationReason(byTheme, 'b/主题捆');

  // 具体性：原因必须写出具体要素（不是模板一句「相关」）
  assert.ok(personReason.includes('王总'), '人物捆原因必须写出人物要素「王总」，实际=' + JSON.stringify(personReason));
  assert.ok(themeReason.includes('会议安排'), '主题捆原因必须写出主题要素「会议安排」，实际=' + JSON.stringify(themeReason));

  // 差异性：不同依据的捆不得给同一句通用模板
  assert.notEqual(
    personReason,
    themeReason,
    '不同依据（王总 vs 会议安排）的 relationReason 不得是同一句通用模板，实际=' + JSON.stringify([personReason, themeReason]),
  );

  // 原因必须是「对用户解释」的文案：含中文、不是机器代号（helper 已验）
  for (const [label, reason] of [['人物', personReason], ['主题', themeReason]]) {
    assert.match(reason, HUMAN_TEXT, label + '：relationReason 必须是中文可读文案，实际=' + JSON.stringify(reason));
  }
});

// ==================================================================================
// c1) 无关联依据 → 不成捆（或显式拒绝带 reason）
//     现在应红：机器键/无主题无人物候选组仍会被打成 bundle
// ==================================================================================
test('T3.2-c1 无关联依据的机器键候选 → 不成捆（或显式拒绝带 reason）', () => {
  for (const { label, events } of machineKeyGroups()) {
    const plan = bundlePlan({ events, now: NOW });
    assertNoBundle(plan, label);
  }

  // 混合场景：有依据的组照常成捆（不得因修复「无依据不打包」而误杀正常捆），
  // 无依据的组一条都不能漏进 bundles。
  const mixedPlan = bundlePlan({ events: [...themeEvents(), ...machineKeyGroups()[0].events], now: NOW });
  const normal = mixedPlan.bundles.filter((bundle) => !bundle.person && bundle.topic === '会议安排');
  assert.equal(normal.length, 1, '正常主题捆必须保留，实际=' + preview(mixedPlan.bundles));
  assertRelationReason(normal[0], 'c1/混合场景正常主题捆');
  const machineLeak = mixedPlan.bundles.filter((bundle) =>
    String(bundle.topic || '') === 'misc'
    || String(bundle.key || '') === 'misc'
    || String(bundle.key || '').includes('feedback:')
    || String(bundle.topic || '').includes('feedback:'));
  assert.deepEqual(machineLeak, [], '机器键/无依据候选组不得出现在 bundles（无 reason 不得出 bundle），实际=' + preview(machineLeak));
});

// ==================================================================================
// c2) 既有负例口径（现在应绿）：单条 / 异主题 / 超 24h 不成捆
// ==================================================================================
test('T3.2-c2 既有负例不变（现在应绿）：单条/异主题/超 24h 不成捆', () => {
  // 单条事件不成捆
  const single = bundlePlan({ events: [ev({ identity_key: '只有一次的事|' })], now: NOW });
  assert.deepEqual(single.bundles, [], '单条事件不得成捆，实际=' + preview(single.bundles));

  // 异主题、条数不足各自不成捆
  const unrelated = bundlePlan({
    events: [ev({ identity_key: '开会|' }), ev({ identity_key: '报销|' })],
    now: NOW,
  });
  assert.deepEqual(unrelated.bundles, [], '异主题且各自只有 1 条不得成捆，实际=' + preview(unrelated.bundles));

  // 最近一条超出 24h → 不成捆（即使同 identity_key 有 ≥2 条）
  const stale = new Date(NOW - 25 * H).toISOString();
  const stalePlan = bundlePlan({
    events: [
      ev({ identity_key: '过期的事|', recorded_at: stale }),
      ev({ identity_key: '过期的事|', recorded_at: stale }),
    ],
    now: NOW,
  });
  assert.deepEqual(stalePlan.bundles, [], '24h 外的事件不得成捆，实际=' + preview(stalePlan.bundles));
});

// ==================================================================================
// d) 回归护栏（现在应绿）：既有字段/24h 边界/排序/MAX_BUNDLES/纯函数/bundleSuggest 不回归
// ==================================================================================
test('T3.2-d 回归护栏：既有打捆语义（字段/阈值/排序/上限/纯函数）不得回归', () => {
  // d1 既有字段保留
  const { bundles } = planOf(personEvents());
  assert.equal(bundles.length, 1);
  const bundle = bundles[0];
  for (const field of ['key', 'person', 'topic', 'count', 'lastAt', 'channels']) {
    assert.ok(field in bundle, 'bundle 既有字段 ' + field + ' 不得丢失，实际=' + preview(bundle));
  }
  assert.equal(typeof bundle.key, 'string');
  assert.equal(typeof bundle.person, 'string');
  assert.equal(typeof bundle.topic, 'string');
  assert.equal(typeof bundle.count, 'number');
  assert.equal(typeof bundle.lastAt, 'number');
  assert.ok(Array.isArray(bundle.channels), 'channels 必须是数组');
  assert.deepEqual(bundle.channels, ['memory', 'plan', 'task'], 'channels 去重后按字典序，实际=' + preview(bundle.channels));

  // d2 24h 边界：恰好 24h 仍成捆（含边界）
  const edge = new Date(NOW - 24 * H).toISOString();
  const edgePlan = bundlePlan({
    events: [ev({ identity_key: '边界|', recorded_at: edge }), ev({ identity_key: '边界|', recorded_at: edge })],
    now: NOW,
  });
  assert.equal(edgePlan.bundles.length, 1, '恰好 24h 边界应成捆（含边界，回归口径），实际=' + preview(edgePlan.bundles));

  // d3 上限 MAX_BUNDLES + count 降序
  const manyEvents = [];
  for (let i = 0; i < 12; i += 1) {
    const key = '主题' + i + '|人物' + i;
    manyEvents.push(ev({ identity_key: key }), ev({ identity_key: key, channel: 'task' }));
  }
  manyEvents.push(ev({ identity_key: '主题0|人物0', channel: 'plan' }), ev({ identity_key: '主题0|人物0', channel: 'plan' }));
  const manyPlan = bundlePlan({ events: manyEvents, now: NOW });
  assert.equal(manyPlan.bundles.length, MAX_BUNDLES, '候选超过上限应截断为 MAX_BUNDLES=' + MAX_BUNDLES);
  assert.equal(manyPlan.bundles[0].count, 4, 'count 最大的捆应排最前，实际=' + preview(manyPlan.bundles[0]));
  for (let i = 1; i < manyPlan.bundles.length; i += 1) {
    assert.ok(manyPlan.bundles[i - 1].count >= manyPlan.bundles[i].count, 'bundles 必须按 count 降序');
  }

  // d4 纯函数：不改写输入、确定性、脏数据不炸
  const events = [...personEvents(), ...themeEvents()];
  const snapshot = JSON.stringify(events);
  const first = bundlePlan({ events, now: NOW });
  const second = bundlePlan({ events, now: NOW });
  assert.equal(JSON.stringify(events), snapshot, 'bundlePlan 不得改写输入 events（纯函数）');
  assert.deepEqual(second, first, '同输入 + 同 now → 同产出（确定性，禁止读墙钟/随机）');
  assert.deepEqual(bundlePlan({ events: null, now: NOW }).bundles, [], 'events 非数组 → 空 bundles，不得抛错');
  assert.deepEqual(bundlePlan({ now: NOW }).bundles, [], '缺 events → 空 bundles，不得抛错');
  assert.doesNotThrow(
    () => bundlePlan({ events: [null, undefined, 42, 'garbage', { identity_key: '' }], now: NOW }),
    '脏数据不得炸',
  );
});

test('T3.2-d2 bundleSuggest 回归：仍输出人话建议，无评分/百分比/置信度', () => {
  const { bundles } = planOf(personEvents());
  const suggestions = bundleSuggest(bundles);
  assert.ok(Array.isArray(suggestions), 'bundleSuggest 必须返回数组');
  assert.equal(suggestions.length, bundles.length, '建议条数应与捆数一致');
  assert.ok(suggestions[0].includes('王总'), '建议应含人物名，实际=' + JSON.stringify(suggestions[0]));
  assert.equal(typeof suggestions[0], 'string');
  const text = suggestions.join(' ');
  for (const banned of ['评分', '分数', '百分比', '%', '置信', 'score']) {
    assert.equal(text.includes(banned), false, 'bundleSuggest 不得出现评分/百分比/置信度口径：' + banned);
  }
});

// ==================================================================================
// e) 路由产出物（现在应红）：GET /api/tomorrow/insight/bundles 每个 bundle 带 relationReason
// ==================================================================================
const seededAt = new Date(Date.now() - H).toISOString();

// 通过生产入口 recordEvent 落两条同 identity_key 的事件（forceNew 保证可成捆；等幂语义不适用）
function seedBundledEvent({ text, topic, person }) {
  const tags = { T1: { value: topic } };
  if (person) tags.T2 = { value: [{ name: person }] };
  const result = recordEvent({
    actor: ACTOR,
    channel: 'memory',
    text,
    tags,
    occurredAt: seededAt,
    recordedAt: seededAt,
    forceNew: true,
  });
  assert.equal(result.ok, true, '夹具：事件 seed 失败，实际=' + preview(result));
  return result;
}

const requestOf = (method, url, token) => new Request('http://local' + url, {
  method,
  headers: token ? { 'x-p5-session': token } : {},
});

test('T3.2-e 路由产出物：GET /api/tomorrow/insight/bundles 每个 bundle 带 relationReason', async () => {
  // 人物捆（2 条同键）+ 主题捆（2 条同键）
  seedBundledEvent({ text: '和王总对齐方案', topic: '和王总对齐方案', person: '王总' });
  seedBundledEvent({ text: '和王总对齐方案', topic: '和王总对齐方案', person: '王总' });
  seedBundledEvent({ text: '会议安排', topic: '会议安排' });
  seedBundledEvent({ text: '会议安排', topic: '会议安排' });

  const response = await bundlesRoute.GET(requestOf('GET', '/api/tomorrow/insight/bundles', TOKEN));
  assert.equal(response.status, 200, '授权后 GET /insight/bundles 应 200，实际=' + response.status);
  const body = await response.json();
  assert.equal(body.object, 'insight-bundles', "路由产出必须保留 object:'insight-bundles'");
  assert.ok(Array.isArray(body.bundles), '路由产出必须含 bundles 数组，实际=' + preview(body));
  assert.ok(body.bundles.length >= 2, '夹具应产出 ≥2 捆（人物+主题），实际=' + preview(body.bundles));

  // 每个 bundle 都必须带合法 relationReason（路由层不得丢失字段）
  for (const bundle of body.bundles) {
    assertRelationReason(bundle, 'e/路由 ' + String(bundle.key || bundle.topic || '?'));
  }

  // 具体性：人物捆点名人物、主题捆点名主题（与纯函数口径一致）
  const personBundle = body.bundles.find((bundle) => bundle.person === '王总');
  assert.ok(personBundle, '路由产出缺少人物捆，实际=' + preview(body.bundles));
  assert.ok(
    personBundle.relationReason.includes('王总'),
    '路由产出的人物捆 relationReason 必须点名「王总」，实际=' + JSON.stringify(personBundle.relationReason),
  );
  const themeBundle = body.bundles.find((bundle) => !bundle.person && bundle.topic === '会议安排');
  assert.ok(themeBundle, '路由产出缺少主题捆，实际=' + preview(body.bundles));
  assert.ok(
    themeBundle.relationReason.includes('会议安排'),
    '路由产出的主题捆 relationReason 必须点名「会议安排」，实际=' + JSON.stringify(themeBundle.relationReason),
  );

  // 既有路由形状不回归：suggestions 与 bundles 同长、note 为字符串
  assert.ok(Array.isArray(body.suggestions), '路由产出必须保留 suggestions 数组');
  assert.equal(body.suggestions.length, body.bundles.length, 'suggestions 应与 bundles 同长');
  assert.equal(typeof body.note, 'string', '路由产出必须保留 note');
});
