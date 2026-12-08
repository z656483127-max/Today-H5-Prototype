// ds-batch2-port-knowledge.test.mjs —— T2.3 Port KnowledgeSource（B 类预留接口，不实现真实源）DSH 冻结反例
// 基线：19e5710（全量 1367 绿 + 7 组批次1 反例 46/46 绿）。本文件只写断言，不改产品代码。
// 当前状态：应「红」= 功能缺失（knowledge-source 部件与注册表接线均不存在）；
//           Codex 接线后应「绿」。红的原因必须是断言失败（功能缺失），不得是夹具/语法错误。
//
// ============================== 冻结契约（Codex 按此接线） ==============================
// 【目标行为】按能力部件契约预留 KnowledgeSource 端口：注册表可见、probe 明确 unavailable、
//            enabled=false 零影响、run 显式降级不编造。本批次不实现真实知识源、不联网、不读写库、
//            不接 events/ingest（信息入口），只预留端口；失败显式（不抛、不编）。
//
// 1) 新文件 server/tomorrow/capabilities/knowledge-source/index.js（新建，目录 capabilities/knowledge-source/）：
//    export const knowledgeSourceCapability = {
//      meta: { id: 'knowledge-source', kind: <非空字符串，建议 'knowledge'>, label: <非空字符串>,
//              cost: <非空字符串，建议 'none'>, enabled: false },
//      async probe() -> { ok: false, code: 'unavailable', reason: <非空人话字符串> },
//      describe() -> { kind: <必须 === meta.kind>, inputs: {<至少 1 键>}, outputs: {<至少 1 键>},
//                      note: <非空字符串，如实说明预留/未接入> },
//      async run(input) -> { ok: false, code: 'unavailable', reason: <非空人话字符串> }
//                          （可带 data: { items: [] }；不得抛错；不得 ok:true；不得返回任何候选/来源数据：
//                           items/candidates/results/sources/docs/entries/facts/knowledge 一律缺省或空数组）
//    }
//    · 命名导出必须叫 knowledgeSourceCapability（与 searchCapability/embedCapability/searchPaidCapability 同风格）
//    · probe 恒 unavailable：即使配置了任意环境变量也不得翻成 ok:true（本批次没有真实源）
//    · run 是显式降级，不是「空成功」：必须 ok:false + code:'unavailable' + reason
//
// 2) server/tomorrow/capabilities/registry.js（只加注册，不改既有契约）：
//    import { knowledgeSourceCapability } from './knowledge-source/index.js';
//    把 knowledgeSourceCapability 加入 CAPABILITIES 数组 → listCapabilities() / getCapability() / probeAll()
//    自动可见；app/api/tomorrow/capabilities/route.js 是 registry 的薄封装，无需改动。
//
// 3) enabled=false 零影响：既有 search / embed / search-paid 依然在清单里，meta、enabled 语义、
//    probe 结果与基线一致；新增的 disabled 部件不得让 probeAll 抛错或冒充可用。
//
// 4) 挂载（接线后）：把本文件加入 package.json 的 test:p5（本文件不改 package.json）。
//
// ============================== 冻结反例清单（≥4，当前应红） ==============================
//   a) 注册表可见：listCapabilities() 含 knowledge-source，且 id 不重复
//   a2) getCapability('knowledge-source') 命中完整部件（meta/probe/describe/run 齐全）
//   b) 部件 probe() 显式 { ok:false, code:'unavailable', reason:非空 }（不编造可用）
//   b2) probeAll() 健康自查含该部件且 ok:false（不冒充可用，不抛错）
//   c) run({}) 返回显式降级（ok:false + unavailable + reason），不抛错、不返回编造候选
//   c2) run 对任意输入（空/带 query/重复调用）一致显式降级，绝不编造候选
//   d) meta.enabled === false（预留端口默认关），注册表清单/部件两侧一致
//   e) describe() 结构完整，kind 与 meta.kind 一致
//   f) enabled=false 零影响：注册后既有三部件清单/元信息/探测不变，新部件不冒充可用
//   g) 回归护栏（现在应为绿）：既有 search 部件契约与 probeAll 结构不因新增端口改变
// =========================================================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listCapabilities, getCapability, probeAll } from './capabilities/registry.js';

// 冻结坐标（契约的一部分）：部件模块路径 + 命名导出 + 注册表 id。
const PART_MODULE = './capabilities/knowledge-source/index.js';
const PART_EXPORT = 'knowledgeSourceCapability';
const PART_ID = 'knowledge-source';
const LEGACY_IDS = ['search', 'embed', 'search-paid'];
// 「候选/来源数据」的字段名：预留端口 run 一律不得带非空数组（防编造）。
const CANDIDATE_KEYS = ['items', 'candidates', 'results', 'sources', 'docs', 'entries', 'facts', 'knowledge'];

// 动态载入部件模块：缺文件时给出「功能未接线」的人话，而不是让整个文件挂成模块加载错误。
async function loadPartModule() {
  try {
    return await import(PART_MODULE);
  } catch (e) {
    assert.fail(
      'T2.3 未接线（功能缺失，不是夹具错误）：无法载入 ' + PART_MODULE +
        '（' + String((e && e.message) || e) + '）。' +
        '需新建 knowledge-source 部件模块并注册到 capabilities/registry.js。',
    );
  }
}

async function partOf() {
  const mod = await loadPartModule();
  const part = mod[PART_EXPORT];
  assert.ok(
    part && typeof part === 'object',
    '知识源部件模块必须命名导出 ' + PART_EXPORT + '（契约：export const ' + PART_EXPORT +
      ' = { meta, probe, describe, run }）；当前导出=' + JSON.stringify(Object.keys(mod || {})),
  );
  return part;
}

// 冻结的 probe 形状：显式不可用，不编造。
function assertProbeUnavailable(probe, where) {
  const at = where ? '（' + where + '）' : '';
  assert.ok(probe && typeof probe === 'object', 'probe 必须返回对象' + at + '：' + JSON.stringify(probe));
  assert.equal(probe.ok, false, 'knowledge-source 是预留端口，probe 必须 ok:false（不得编造可用）' + at);
  assert.equal(probe.code, 'unavailable', 'probe 必须显式 code:"unavailable"' + at + '，实际=' + JSON.stringify(probe.code));
  assert.ok(
    typeof probe.reason === 'string' && probe.reason.trim().length > 0,
    'probe 必须给出非空 reason（说明为什么不可用）' + at,
  );
}

// 冻结的 run 形状：显式失败 = ok:false + code:'unavailable' + reason；不抛错、不返回候选数据。
function assertRunDegraded(result, where) {
  const at = where ? '（' + where + '）' : '';
  assert.ok(result && typeof result === 'object', 'run 必须返回对象（不得返回 undefined/字符串）' + at + '：' + JSON.stringify(result));
  assert.equal(result.ok, false, 'run 必须显式失败 ok:false（预留端口不得伪装成功/空成功）' + at);
  assert.equal(result.code, 'unavailable', 'run 必须显式 code:"unavailable"' + at + '，实际=' + JSON.stringify(result.code));
  assert.ok(
    typeof result.reason === 'string' && result.reason.trim().length > 0,
    'run 必须给出非空 reason（显式降级说明）' + at,
  );
  if (result.data !== undefined) {
    assert.ok(result.data && typeof result.data === 'object', 'run 的 data 若返回必须是对象' + at);
  }
  for (const scope of [result, result.data]) {
    if (!scope || typeof scope !== 'object') continue;
    for (const key of CANDIDATE_KEYS) {
      if (!(key in scope)) continue;
      const value = scope[key];
      assert.ok(
        Array.isArray(value) && value.length === 0,
        '不得编造数据：预留端口 run 的 ' + key + ' 必须缺省或空数组' + at + '，实际=' + JSON.stringify(value),
      );
    }
  }
}

// ==================================================================================
// 反例 a）注册表可见
// 契约：registry.js 的 CAPABILITIES 必须注册知识源部件；listCapabilities() 输出
//       { id, kind, label, cost, enabled } 清单，id 唯一。
// 预期失败原因（现在应红）：listCapabilities() 只有 search/embed/search-paid，缺 knowledge-source。
// ==================================================================================
test('反例 a）注册表可见：listCapabilities() 含 knowledge-source，且 id 不重复', () => {
  const list = listCapabilities();
  assert.ok(Array.isArray(list), 'listCapabilities() 必须返回数组');
  const ids = list.map((c) => c && c.id);
  assert.ok(
    ids.includes(PART_ID),
    '注册表未注册 knowledge-source（需在 capabilities/registry.js 的 CAPABILITIES 注册该部件）。当前 id=' + JSON.stringify(ids),
  );
  assert.equal(new Set(ids).size, ids.length, '注册表 id 不得重复（不得用别名重复注册）：' + JSON.stringify(ids));
  const item = list.find((c) => c.id === PART_ID);
  assert.equal(item.enabled, false, '注册表清单里 knowledge-source 必须 enabled:false（默认关）');
});

// ==================================================================================
// 反例 a2）getCapability 命中完整部件
// 契约：getCapability('knowledge-source') 返回非空部件，且 meta/probe/describe/run 四件套齐全。
// 预期失败原因（现在应红）：getCapability('knowledge-source') 返回 null。
// ==================================================================================
test('反例 a2）getCapability("knowledge-source") 命中完整部件（meta/probe/describe/run）', () => {
  const registered = getCapability(PART_ID);
  assert.ok(
    registered,
    'getCapability("' + PART_ID + '") 返回 null：registry.js 未把部件加入 CAPABILITIES（功能缺失）',
  );
  assert.equal(typeof registered, 'object', 'getCapability 命中的部件必须是对象（能力部件契约）');
  for (const key of ['meta', 'probe', 'describe', 'run']) {
    assert.ok(key in registered, '注册表部件缺少契约成员 ' + key);
  }
  assert.ok(registered.meta && typeof registered.meta === 'object', '注册表部件缺少 meta 对象');
  assert.equal(registered.meta.id, PART_ID, '注册表部件的 meta.id 必须是 ' + PART_ID);
  for (const fn of ['probe', 'describe', 'run']) {
    assert.equal(typeof registered[fn], 'function', '注册表部件 ' + fn + ' 必须是函数（契约四件套）');
  }
});

// ==================================================================================
// 反例 b）probe 明确 unavailable
// 契约：probe() → { ok:false, code:'unavailable', reason:<非空> }；恒不可用、不编造、不抛错。
// 预期失败原因（现在应红）：部件模块不存在，无法调用 probe（ERR_MODULE_NOT_FOUND 转成断言失败）。
// ==================================================================================
test('反例 b）probe() 显式 unavailable：ok:false + code:"unavailable" + reason 非空', async () => {
  const part = await partOf();
  assert.equal(typeof part.probe, 'function', '知识源部件必须提供 probe()（能力部件契约四件套）');
  let probe;
  try {
    probe = await part.probe();
  } catch (e) {
    assert.fail('probe() 不得抛错：部件失败必须显式返回（红线：不抛不编）。实际抛出：' + String((e && e.message) || e));
  }
  assertProbeUnavailable(probe, 'probe()');
  // 二次调用仍不可用：不得因首次调用/缓存而翻成可用（不编造）。
  let again;
  try {
    again = await part.probe();
  } catch (e) {
    assert.fail('probe() 第二次调用不得抛错：实际抛出：' + String((e && e.message) || e));
  }
  assertProbeUnavailable(again, 'probe() 第二次调用');
  assert.equal(again.code, 'unavailable', 'probe() 重复调用必须稳定返回 unavailable');
});

// ==================================================================================
// 反例 b2）probeAll 健康自查可见且不冒充可用
// 契约：registry.probeAll() 逐部件 probe，返回 { ok, items:[{id, ok, detail}] }；
//       新增的 disabled 部件必须出现在 items 里且 ok:false，不得让 probeAll 抛错。
// 预期失败原因（现在应红）：items 里没有 knowledge-source（未注册）。
// ==================================================================================
test('反例 b2）probeAll() 含 knowledge-source 且 ok:false（不冒充可用、不抛错）', async () => {
  let probe;
  try {
    probe = await probeAll();
  } catch (e) {
    assert.fail('probeAll() 不得抛错：注册 disabled 部件后健康自查仍须返回汇总。实际抛出：' + String((e && e.message) || e));
  }
  assert.ok(Array.isArray(probe.items), 'probeAll() 必须返回 items 数组');
  const item = probe.items.find((x) => x && x.id === PART_ID);
  assert.ok(
    item,
    'probeAll() 缺少 knowledge-source 条目（部件未注册或 probe 未接入）。当前 items=' + JSON.stringify(probe.items.map((x) => x && x.id)),
  );
  assert.equal(item.ok, false, 'enabled=false 的预留端口不得在健康自查里冒充可用');
});

// ==================================================================================
// 反例 c）run({}) 显式降级、不编造
// 契约：run({}) → { ok:false, code:'unavailable', reason:<非空> }；不抛错、不得返回任何
//       候选/来源数据（items/candidates/results/sources/docs/entries/facts/knowledge 缺省或空数组）。
// 预期失败原因（现在应红）：部件模块不存在；接线后若 run 编造候选/返回 ok:true 也会红。
// ==================================================================================
test('反例 c）run({}) 显式降级：ok:false + unavailable + reason，不抛错、不返回编造候选', async () => {
  const part = await partOf();
  assert.equal(typeof part.run, 'function', '知识源部件必须提供 run(input)（能力部件契约四件套）');
  let result;
  try {
    result = await part.run({});
  } catch (e) {
    assert.fail('run() 不得抛错：预留端口必须显式降级（红线：不抛不编）。实际抛出：' + String((e && e.message) || e));
  }
  assertRunDegraded(result, 'run({})');
});

// ==================================================================================
// 反例 c2）任意输入一致显式降级，绝不编造候选
// 契约：无论空输入、带 query、重复调用，run 都返回同一显式降级形状；不得出现编造候选/来源。
// 预期失败原因（现在应红）：部件模块不存在；接线后若对 query 返回假数据也会红。
// ==================================================================================
test('反例 c2）run 对任意输入一致显式降级，绝不编造候选（空/query/重复调用）', async () => {
  const part = await partOf();
  const inputs = [
    [undefined, 'run() 无参'],
    [{}, 'run({})'],
    [{ query: '今天有什么新闻' }, 'run({query})'],
    [{ query: '知识库', limit: 5 }, 'run({query,limit})'],
    [{ query: '   ' }, 'run({query:空白})'],
  ];
  for (const [input, where] of inputs) {
    let result;
    try {
      result = await part.run(input);
    } catch (e) {
      assert.fail(where + ' 不得抛错：预留端口必须显式降级。实际抛出：' + String((e && e.message) || e));
    }
    assertRunDegraded(result, where);
  }
  // 幂等：同一输入重复调用结果一致（不因外部状态编造出候选）。
  const first = await part.run({ query: '知识库' });
  const second = await part.run({ query: '知识库' });
  assert.deepEqual(second, first, 'run 重复调用必须返回一致的显式降级结果（不得缓存/编造候选）');
});

// ==================================================================================
// 反例 d）meta.enabled === false（默认关）
// 契约：meta = { id:'knowledge-source', kind:<非空>, label:<非空>, cost:<非空>, enabled:false }；
//       注册表清单与部件模块两侧一致。
// 预期失败原因（现在应红）：部件模块不存在；即使新建模块，若 registry 未注册也红。
// ==================================================================================
test('反例 d）meta.enabled === false（预留端口默认关），清单/部件两侧一致', async () => {
  const part = await partOf();
  assert.ok(part.meta && typeof part.meta === 'object', '知识源部件必须提供 meta 对象');
  assert.equal(part.meta.id, PART_ID, 'meta.id 必须是 ' + PART_ID);
  assert.equal(part.meta.enabled, false, '预留端口默认必须关闭：meta.enabled === false（不得默认启用）');
  for (const field of ['kind', 'label', 'cost']) {
    assert.equal(typeof part.meta[field], 'string', 'meta.' + field + ' 必须是字符串（能力部件契约形状）');
    assert.ok(part.meta[field].trim().length > 0, 'meta.' + field + ' 不得为空字符串');
  }
  // 注册表清单必须如实镜像部件的 meta（不另造一份 enabled 状态）。
  const item = listCapabilities().find((c) => c.id === PART_ID);
  assert.ok(item, '注册表清单缺少 knowledge-source（未注册）');
  assert.equal(item.enabled, false, '清单 enabled 必须镜像 meta.enabled=false');
  assert.equal(item.kind, part.meta.kind, '清单 kind 必须镜像 meta.kind');
  assert.equal(item.label, part.meta.label, '清单 label 必须镜像 meta.label');
  assert.equal(item.cost, part.meta.cost, '清单 cost 必须镜像 meta.cost');
  const registered = getCapability(PART_ID);
  assert.ok(registered, 'getCapability("' + PART_ID + '") 必须命中');
  assert.equal(registered.meta.enabled, false, 'getCapability 部件的 meta.enabled 必须为 false');
});

// ==================================================================================
// 反例 e）describe 结构完整
// 契约：describe() → { kind:<=== meta.kind>, inputs:{≥1 键}, outputs:{≥1 键}, note:<非空> }。
// 预期失败原因（现在应红）：部件模块不存在。
// ==================================================================================
test('反例 e）describe() 结构完整：kind 与 meta.kind 一致、inputs/outputs/note 非空', async () => {
  const part = await partOf();
  assert.equal(typeof part.describe, 'function', '知识源部件必须提供 describe()（能力部件契约四件套）');
  let desc;
  try {
    desc = part.describe();
  } catch (e) {
    assert.fail('describe() 不得抛错：部件契约要求同步返回描述。实际抛出：' + String((e && e.message) || e));
  }
  desc = await desc;
  assert.ok(desc && typeof desc === 'object', 'describe() 必须返回对象');
  assert.equal(desc.kind, part.meta.kind, 'describe().kind 必须与 meta.kind 一致（注册表分流依赖）');
  for (const field of ['inputs', 'outputs']) {
    assert.ok(desc[field] && typeof desc[field] === 'object', 'describe().' + field + ' 必须是对象');
    assert.ok(Object.keys(desc[field]).length > 0, 'describe().' + field + ' 至少声明 1 个契约字段');
  }
  assert.ok(typeof desc.note === 'string' && desc.note.trim().length > 0, 'describe().note 必须非空（如实说明预留/未接入）');
});

// ==================================================================================
// 反例 f）enabled=false 零影响
// 契约：注册 knowledge-source（默认关）后，既有 search/embed/search-paid 仍在清单里，
//       meta、enabled 语义、probe 结果与基线一致；新增部件不得冒充可用。
// 预期失败原因（现在应红）：清单里没有 knowledge-source（零影响部分绿，新增可见部分红）。
// ==================================================================================
test('反例 f）enabled=false 零影响：既有三部件清单/元信息/探测不变，新部件不冒充可用', async () => {
  const list = listCapabilities();
  const byId = Object.fromEntries(list.map((c) => [c.id, c]));
  // 新部件：在册但默认关。
  assert.ok(byId[PART_ID], '注册表清单缺少 knowledge-source（未注册）');
  assert.equal(byId[PART_ID].enabled, false, 'knowledge-source 必须默认关（enabled:false）');
  // 既有部件：一个都不能少（注册新部件不得挤掉旧部件）。
  assert.deepEqual(
    LEGACY_IDS.filter((id) => !byId[id]),
    [],
    '新增部件后既有部件被挤掉：' + JSON.stringify(LEGACY_IDS.filter((id) => !byId[id])),
  );
  // 既有 meta 冻结（与 19e5710 基线一致）。
  assert.equal(byId.search.kind, 'search', 'search 部件 kind 不得变化');
  assert.equal(byId.search.enabled, true, 'search 部件基线 enable=true 不得变化');
  assert.equal(byId.search.cost, 'free', 'search 部件基线 cost=free 不得变化');
  assert.equal(byId.embed.kind, 'embedding', 'embed 部件 kind 不得变化');
  assert.equal(byId.embed.enabled, !!process.env.DASHSCOPE_API_KEY, 'embed 的 enabled 仍是「有 DASHSCOPE_API_KEY 才启用」（基线语义）');
  assert.equal(byId['search-paid'].kind, 'search', 'search-paid 部件 kind 不得变化');
  assert.equal(byId['search-paid'].enabled, !!process.env.DEEPSEEK_API_KEY, 'search-paid 的 enabled 仍是「有 DEEPSEEK_API_KEY 才启用」（基线语义）');
  // 健康自查：既有条目都在，新部件 ok:false，不冒充可用。
  const probe = await probeAll();
  for (const id of LEGACY_IDS) {
    assert.ok(probe.items.find((x) => x && x.id === id), 'probeAll 丢失既有部件探测条目：' + id);
  }
  const item = probe.items.find((x) => x && x.id === PART_ID);
  assert.ok(item, 'probeAll 缺少 knowledge-source 条目（注册未生效）');
  assert.equal(item.ok, false, 'enabled=false 部件不得在健康自查里冒充可用');
});

// ==================================================================================
// 回归护栏 g）现在应为绿：既有 search 部件契约与 probeAll 结构不因新增端口改变
// 契约：能力部件契约（meta/probe/describe/run）与 probeAll 汇总形状是既有基线，接线不得破坏。
// ==================================================================================
test('回归护栏 g）既有 search 部件契约与 probeAll 结构不变（现在应为绿）', async () => {
  const search = getCapability('search');
  assert.ok(search, 'search 部件必须保留');
  for (const fn of ['probe', 'run', 'describe']) {
    assert.equal(typeof search[fn], 'function', 'search 部件 ' + fn + ' 必须仍是函数');
  }
  const probe = await search.probe();
  assert.equal(probe.ok, true, 'search 部件 probe 基线 ok:true 不得变化（免费多源，不依赖外网探测）');
  const all = await probeAll();
  assert.ok(Array.isArray(all.items), 'probeAll 必须返回 items 数组');
  assert.equal(typeof all.ok, 'boolean', 'probeAll 必须返回布尔 ok 汇总');
  assert.ok(all.items.every((x) => x && typeof x.id === 'string' && typeof x.ok === 'boolean'), 'probeAll 条目形状必须保持 {id, ok, ...}');
  // 清单每项形状仍是 {id, kind, label, cost, enabled}（新增部件也必须落在这个形状里）。
  for (const item of listCapabilities()) {
    for (const key of ['id', 'kind', 'label', 'cost']) {
      assert.equal(typeof item[key], 'string', 'listCapabilities() 条目 ' + key + ' 必须是字符串：' + JSON.stringify(item));
    }
    assert.equal(typeof item.enabled, 'boolean', 'listCapabilities() 条目 enabled 必须是布尔：' + JSON.stringify(item));
  }
});
