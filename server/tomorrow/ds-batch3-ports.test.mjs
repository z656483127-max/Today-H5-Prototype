// ds-batch3-ports.test.mjs —— T3.6 Port Connector + T3.7 Port HealthSource（B 类预留接口）DSH 冻结反例
// 基线：2787d13（全量 1493 绿 + 12 组冻结反例全绿）。本文件只写断言，不改产品代码。
// 当前状态：应「红」= 功能缺失（connector / health-source 两个能力部件模块与注册表接线均不存在）；
//           Codex 按本文件头契约接线后，同一命令应「绿」：
//   node --test server/tomorrow/ds-batch3-ports.test.mjs
// 预期红/绿分布（接线前）：15 条用例 = 13 红（a1/a2/a3/b1/b2/b3/c1/c2/c3/d1/d2/e2/e3）
//                         + 2 绿（e1 零影响、f1 回归护栏 —— 现在就该绿，接线后仍须绿）。
// 红的原因必须是断言失败（功能缺失），不得是夹具/语法错误；接线目标：15/15 绿。
//
// ============================== 冻结契约（Codex 按此接线） ==============================
// 【目标行为】T3.6/T3.7 是 B 类「预留接口」：本批次不实现真实连接器授权/同步，不实现真实健康数据源，
//   不联网、不读写库、不接 events/ingest（信息入口），只按能力部件契约预留两个端口，口径与
//   knowledge-source / scheduler 完全一致：注册表可见、probe 明确 unavailable、run 显式降级不编造、
//   enabled=false 零影响。部件失败显式（不抛、不编）。
//
// 1) 新文件 server/tomorrow/capabilities/connector/index.js（T3.6，新建目录 capabilities/connector/）：
//    export const connectorCapability = {
//      meta: { id: 'connector',
//              kind: <非空字符串，建议 'connector'>,
//              label: <非空字符串，建议 '连接器（预留）'>,
//              cost: <非空字符串，建议 'none'>,
//              enabled: false },
//      async probe() -> { ok: false, code: 'unavailable', reason: <非空人话字符串> }
//                        （detail 可选；若给必须为字符串，建议镜像 reason —— probeAll 聚合只暴露 detail），
//      describe() -> { kind: <必须 === meta.kind>, inputs: { <至少 1 键> }, outputs: { <至少 1 键> },
//                      note: <非空字符串，如实说明预留/未接入> },
//      async run(input) -> { ok: false, code: 'unavailable', reason: <非空人话字符串> }
//                          （可带 data: { items: [] }；不得抛错；不得 ok:true；
//                           不得返回任何连接器/授权/同步数据：connections/connectors/accounts/
//                           authorizations/tokens/credentials/syncState/items/results/sources/
//                           providers 一律缺省或空值；connected/authorized/synced 等声称字段不得为真）
//    }
//    · 命名导出必须精确叫 connectorCapability（与 searchCapability/knowledgeSourceCapability 同风格）
//
// 2) 新文件 server/tomorrow/capabilities/health-source/index.js（T3.7，新建目录 capabilities/health-source/）：
//    export const healthSourceCapability = {
//      meta: { id: 'health-source',
//              kind: <非空字符串，建议 'health'>,
//              label: <非空字符串，建议 '健康源（预留）'>,
//              cost: <非空字符串，建议 'none'>,
//              enabled: false },
//      async probe() -> { ok: false, code: 'unavailable', reason: <非空> },
//      describe() -> { kind === meta.kind, inputs{≥1}, outputs{≥1}, note: <非空，如实说明预留/未接入> },
//      async run(input) -> { ok: false, code: 'unavailable', reason: <非空> }
//                          （不得抛错、不得 ok:true、不得返回任何健康数据：
//                           metrics/samples/readings/observations/healthData/items/results 等一律空值）
//    }
//
// 3) server/tomorrow/capabilities/registry.js（只加注册，不改既有契约）：
//    import { connectorCapability } from './connector/index.js';
//    import { healthSourceCapability } from './health-source/index.js';
//    把两个部件追加进 CAPABILITIES 数组 → listCapabilities() / getCapability() / probeAll() 自动可见；
//    app/api/tomorrow/capabilities/route.js 是 registry 的薄封装，无需改动。
//    · 既有 5 个部件（search / embed / search-paid / knowledge-source / scheduler）的 meta、enabled
//      语义、probe 结果与基线一致，不得被新端口劫持或挤掉；新端口在清单中只出现一次。
//
// 4) enabled=false 零影响：即使配置任意环境变量（CONNECTOR_ENABLED / TOMORROW_CONNECTOR_ENABLED /
//    HEALTH_SOURCE_ENABLED / TOMORROW_HEALTH_SOURCE_ENABLED 等）也不得把端口翻成 ok:true / enabled:true。
//    本批次没有真实连接器与健康源，run 是「显式降级」而不是「空成功」：必须 ok:false + code:'unavailable' + reason。
//
// 5) 零副作用：两个端口的 probe()/run() 不得写文件、建目录、建库、写 events、启动定时器、外呼网络；
//    临时 STORE_DATA_DIR / LEGACY_STORE_DIR / TOMORROW_STATE_PATH 目录树在调用前后必须逐路径逐字节一致。
//
// 6) 挂载（接线后）：把本文件加入 package.json 的 test:p5（本文件不改 package.json）。
//
// ============================== 冻结反例清单（15 条） ==============================
//   a1) registry.listCapabilities() 同时含 connector 与 health-source，投影形状一致、id 不重复
//   a2) getCapability 命中两个完整部件（meta/probe/describe/run 四件套齐、非投影壳）
//   a3) 模块冻结：两个部件文件独立存在、命名导出精确为 connectorCapability / healthSourceCapability
//   b1) connector.probe() 显式 unavailable：ok:false + code:'unavailable' + reason 非空，重复调用稳定
//   b2) health-source.probe() 同上（T3.7 独立验证）
//   b3) probeAll() 含两端口且如实 ok:false（不冒充整体可用）、不抛错；既有部件仍被探测
//   c1) connector.run({}) 显式降级、不抛错、不编造连接器/授权/同步数据
//   c2) health-source.run({}) 显式降级、不抛错、不编造健康数据
//   c3) 两端口 run 对任意输入（无参/空/动作/Provider/不可读 Proxy）一致显式降级，重复调用一致
//   d1) 两端口 meta.enabled === false（布尔 false），清单/部件两侧一致
//   d2) describe() 结构完整：kind === meta.kind、inputs/outputs 非空、note 诚实自述预留/未接入
//   e1) 零影响（现在应绿）：既有 5 部件清单/元信息/probe 与基线一致，disabled 端口不冒充可用
//   e2) 零副作用：probe/run 不写文件、不建库、不外呼，临时存储目录树前后一致
//   e3) 环境变量不得翻转：CONNECTOR_ENABLED / HEALTH_SOURCE_ENABLED 等置 1 后重新载入仍不可用
//   f1) 回归护栏（现在应绿）：既有 search 契约、probeAll 汇总形状、清单投影形状不变
// =========================================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { syncBuiltinESMExports } from 'node:module';

// ---------------- 夹具：临时存储根（证明「零副作用」，不碰真实 .data/） ----------------
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-batch3-ports-'));
const STORE_DIR = path.join(tmp, 'store');
const LEGACY_DIR = path.join(tmp, 'legacy');
const STATE_PATH = path.join(tmp, 'tomorrow-state.json');
process.env.STORE_BACKEND = 'json';
process.env.STORE_DATA_DIR = STORE_DIR;
process.env.LEGACY_STORE_DIR = LEGACY_DIR;
process.env.TOMORROW_STATE_PATH = STATE_PATH;
fs.mkdirSync(STORE_DIR, { recursive: true });
fs.mkdirSync(LEGACY_DIR, { recursive: true });

// 注册表在 env 设好后动态导入（部件 meta 可能在模块求值时读 env）。
const REGISTRY_URL = pathToFileURL(
  path.join(ROOT, 'server', 'tomorrow', 'capabilities', 'registry.js'),
).href;
const registry = await import(REGISTRY_URL);

test.after(() => {
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

// ---------------- 冻结坐标（契约的一部分）与通用断言助手 ----------------

// 两个新端口的冻结坐标：模块路径 + 命名导出 + meta.id + 诚实 note 文案模式。
const PART_SPECS = Object.freeze([
  Object.freeze({
    id: 'connector',
    title: 'T3.6 Connector',
    exportName: 'connectorCapability',
    file: 'server/tomorrow/capabilities/connector/index.js',
    honestNote: /预留|未接入|未启用|未接线|未实现|占位|disabled|reserved|unavailable|manual/i,
  }),
  Object.freeze({
    id: 'health-source',
    title: 'T3.7 HealthSource',
    exportName: 'healthSourceCapability',
    file: 'server/tomorrow/capabilities/health-source/index.js',
    honestNote: /预留|未接入|未启用|未接线|未实现|占位|disabled|reserved|unavailable|manual/i,
  }),
]);

const EXISTING_IDS = ['search', 'embed', 'search-paid', 'knowledge-source', 'scheduler'];

// 「编造数据」字段：预留端口 run 若带这些键，必须为空值（防把占位写成假连接/假健康数据）。
const CANDIDATE_KEYS = [
  'items', 'candidates', 'results', 'sources', 'dataSources', 'providers',
  'connections', 'connectors', 'accounts', 'authorizations', 'auth', 'tokens', 'credentials',
  'metrics', 'samples', 'readings', 'observations', 'healthData', 'dataPoints',
];
// 「声称已完成状态」字段：不得声称已连接/已授权/已同步。
const CLAIM_KEYS = [
  'connected', 'authorized', 'synced', 'syncState', 'syncedAt', 'lastSyncedAt', 'lastSyncAt',
  'accountCount', 'total',
];

function isEmptyClaim(value) {
  if (value === null || value === undefined || value === false || value === 0 || value === '') return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') return Object.keys(value).length === 0;
  return false;
}

function partUrl(spec, suffix = '') {
  return pathToFileURL(path.join(ROOT, spec.file)).href + suffix;
}

const partCache = new Map();

// 动态载入部件模块：缺文件时给出「功能未接线」的人话，而不是让整个文件挂成模块加载错误。
async function loadPart(spec) {
  if (partCache.has(spec.id)) return partCache.get(spec.id);
  const abs = path.join(ROOT, spec.file);
  assert.ok(
    fs.existsSync(abs),
    '❌ 待接线（功能缺失）：缺少部件文件 ' + spec.file + '（' + spec.title + '）。\n' +
      '  Codex 需按文件头契约新建该文件，并命名导出 ' + spec.exportName +
      ' = { meta:{ id:"' + spec.id + '", enabled:false }, probe, describe, run }，' +
      '再在 server/tomorrow/capabilities/registry.js 的 CAPABILITIES 中注册。',
  );
  let mod;
  try {
    mod = await import(partUrl(spec));
  } catch (e) {
    assert.fail(
      '❌ 待接线（功能缺失）：无法导入 ' + spec.file + '（' +
        String((e && e.code) || '') + ' / ' + String((e && e.message) || e) + '）。\n' +
        '  需按文件头契约实现该预留端口，不得有语法错误。',
    );
  }
  const part = mod[spec.exportName];
  assert.ok(
    part && typeof part === 'object',
    '❌ 待接线（功能缺失）：' + spec.file + ' 必须命名导出 ' + spec.exportName +
      '（与 knowledgeSourceCapability / schedulerCapability 同风格）；实际导出键=' +
      JSON.stringify(Object.keys(mod || {})),
  );
  partCache.set(spec.id, part);
  return part;
}

// 调用待接线 API：抛异常 / 返回 undefined 都翻译成「待接线/契约不符」人话断言。
async function settle(thunk, label) {
  let value;
  try {
    value = await thunk();
  } catch (e) {
    assert.fail(
      '❌ ' + label + ' 必须显式降级（返回 {ok:false, code, reason} 对象），不得抛异常。实际抛出：' +
        String((e && e.stack) || e),
    );
  }
  assert.ok(
    value && typeof value === 'object',
    '❌ ' + label + ' 必须返回对象（{ok:false, code:"unavailable", reason}），实际=' + JSON.stringify(value),
  );
  return value;
}

// 冻结的 probe 形状：显式不可用，不编造。
function assertProbeUnavailable(probe, where) {
  const at = where ? '（' + where + '）' : '';
  assert.ok(probe && typeof probe === 'object', 'probe 必须返回对象' + at + '：' + JSON.stringify(probe));
  assert.equal(probe.ok, false, '预留端口 probe 必须 ok:false（不得编造可用）' + at + '，实际=' + JSON.stringify(probe.ok));
  assert.equal(
    probe.code,
    'unavailable',
    '预留端口 probe 必须显式 code:"unavailable"' + at + '，实际=' + JSON.stringify(probe.code),
  );
  assert.ok(
    typeof probe.reason === 'string' && probe.reason.trim().length > 0,
    '预留端口 probe 必须给出非空 reason（说明为什么不可用）' + at,
  );
  if ('detail' in probe) {
    assert.equal(typeof probe.detail, 'string', 'probe.detail 若提供必须是字符串（probeAll 聚合字段）' + at);
  }
}

// 冻结的 run 形状：显式降级 = ok:false + code:'unavailable' + reason；不抛错、不返回编造数据。
function assertRunDegraded(result, spec, where) {
  const at = where ? '（' + where + '）' : '';
  assert.equal(result.ok, false, 'run 必须显式失败 ok:false（预留端口不得伪装成功/空成功）' + at);
  assert.equal(
    result.code,
    'unavailable',
    'run 必须显式 code:"unavailable"' + at + '，实际=' + JSON.stringify(result.code),
  );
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
      assert.ok(
        isEmptyClaim(scope[key]),
        '❌ ' + spec.id + ' 不得编造数据：预留端口 run 的字段 ' + key + ' 必须缺省或空值' + at +
          '，实际=' + JSON.stringify(scope[key]),
      );
    }
    for (const key of CLAIM_KEYS) {
      if (!(key in scope)) continue;
      assert.ok(
        isEmptyClaim(scope[key]),
        '❌ ' + spec.id + ' 不得编造「已连接/已授权/已同步」状态：字段 ' + key + ' 必须缺省或空值' + at +
          '，实际=' + JSON.stringify(scope[key]),
      );
    }
  }
}

// ---------------- a) 注册表可见 + 部件四件套 + 模块冻结 ----------------

test('a1 注册表可见：listCapabilities() 同时含 connector 与 health-source（enabled:false），既有五部件零影响', () => {
  const list = registry.listCapabilities();
  assert.ok(Array.isArray(list), 'listCapabilities() 必须返回数组');
  const ids = list.map((c) => c && c.id);
  assert.equal(new Set(ids).size, ids.length, '注册表 id 不得重复：' + JSON.stringify(ids));
  for (const spec of PART_SPECS) {
    const item = list.find((c) => c && c.id === spec.id);
    assert.ok(
      item,
      '❌ 待接线（功能缺失）：registry.listCapabilities() 未包含 ' + spec.id + '（' + spec.title + '）。\n' +
        '  需新建 ' + spec.file + ' 并在 server/tomorrow/capabilities/registry.js 的 CAPABILITIES 中注册。' +
        '当前清单 id=' + JSON.stringify(ids),
    );
    assert.equal(item.enabled, false, '注册表清单里 ' + spec.id + ' 必须 enabled:false（B 类预留端口默认关）');
    assert.deepEqual(
      Object.keys(item).sort(),
      ['cost', 'enabled', 'id', 'kind', 'label'],
      'listCapabilities() 投影字段必须与既有部件一致（id/kind/label/cost/enabled）：' + JSON.stringify(item),
    );
    assert.equal(
      ids.filter((id) => id === spec.id).length,
      1,
      spec.id + ' 在注册表中只允许出现一次（不得重复注册）',
    );
  }
  for (const id of EXISTING_IDS) {
    assert.ok(ids.includes(id), '既有部件不得因注册新端口而消失：缺少 ' + id + '（当前=' + JSON.stringify(ids) + '）');
  }
});

test('a2 getCapability 命中两个完整部件（meta/probe/describe/run 四件套齐全，不是投影壳）', () => {
  for (const spec of PART_SPECS) {
    const registered = registry.getCapability(spec.id);
    assert.ok(
      registered,
      '❌ 待接线（功能缺失）：getCapability("' + spec.id + '") 返回 null —— registry.js 未把该部件加入 CAPABILITIES。',
    );
    assert.equal(typeof registered, 'object', 'getCapability 命中的部件必须是对象（能力部件契约）');
    for (const key of ['meta', 'probe', 'describe', 'run']) {
      assert.ok(key in registered, '注册表部件 ' + spec.id + ' 缺少契约成员 ' + key);
    }
    assert.ok(registered.meta && typeof registered.meta === 'object', '注册表部件 ' + spec.id + ' 缺少 meta 对象');
    assert.equal(registered.meta.id, spec.id, '注册表部件的 meta.id 必须是 ' + spec.id);
    for (const fn of ['probe', 'describe', 'run']) {
      assert.equal(typeof registered[fn], 'function', '注册表部件 ' + spec.id + '.' + fn + ' 必须是函数（契约四件套）');
    }
  }
});

test('a3 模块冻结：两个部件文件独立存在、命名导出精确为 connectorCapability / healthSourceCapability', async () => {
  for (const spec of PART_SPECS) {
    const abs = path.join(ROOT, spec.file);
    assert.ok(
      fs.existsSync(abs),
      '❌ 待接线（功能缺失）：缺少部件文件 ' + spec.file + '。\n' +
        '  Codex 需新建该文件并命名导出 ' + spec.exportName +
        ' = { meta:{ id:"' + spec.id + '", enabled:false }, probe, describe, run }。',
    );
    const part = await loadPart(spec);
    assert.equal(typeof part.meta, 'object', spec.file + ' 必须提供 meta 对象');
    assert.equal(part.meta.id, spec.id, spec.exportName + '.meta.id 必须精确为 "' + spec.id + '"');
  }
  const connector = await loadPart(PART_SPECS[0]);
  const healthSource = await loadPart(PART_SPECS[1]);
  assert.notEqual(connector, healthSource, 'connector 与 health-source 必须是两个独立部件（不得互为别名/复用同一对象）');
  assert.notEqual(connector.meta.id, healthSource.meta.id, '两端口 meta.id 必须不同（connector / health-source）');
});

// ---------------- b) probe 明确 unavailable ----------------

PART_SPECS.forEach((spec, index) => {
  test(
    'b' + (index + 1) + ' ' + spec.title + ' probe() 显式 unavailable：ok:false + code:"unavailable" + reason 非空，重复调用稳定',
    async () => {
      const part = await loadPart(spec);
      assert.equal(typeof part.probe, 'function', spec.id + ' 部件必须提供 probe()（能力部件契约四件套）');
      const first = await settle(() => part.probe(), spec.id + '.probe()');
      assertProbeUnavailable(first, spec.id + '.probe()');
      const second = await settle(() => part.probe(), spec.id + '.probe() 第二次调用');
      assertProbeUnavailable(second, spec.id + '.probe() 第二次调用');
      assert.equal(second.ok, first.ok, spec.id + '.probe() 重复调用必须稳定不可用（不得首次/缓存后翻成可用）');
      assert.equal(second.code, first.code, spec.id + '.probe() 重复调用 code 必须稳定为 "unavailable"');
    },
  );
});

test('b3 probeAll() 含两端口且如实 ok:false（不冒充整体可用）、不抛错，既有部件仍被探测', async () => {
  const probe = await settle(() => registry.probeAll(), 'registry.probeAll()');
  assert.ok(Array.isArray(probe.items), 'probeAll() 必须返回 items 数组');
  assert.equal(typeof probe.ok, 'boolean', 'probeAll() 必须返回布尔 ok 汇总');
  const ids = probe.items.map((x) => x && x.id);
  for (const spec of PART_SPECS) {
    const item = probe.items.find((x) => x && x.id === spec.id);
    assert.ok(
      item,
      '❌ 待接线（功能缺失）：probeAll() 未探测到 ' + spec.id + '（部件未注册或 probe 未接入）。当前 items=' +
        JSON.stringify(ids),
    );
    assert.equal(item.ok, false, 'enabled=false 的预留端口不得在健康自查里冒充可用：' + spec.id);
    assert.equal(typeof item.detail, 'string', 'probeAll 项必须带 detail 字符串（聚合器字段）：' + spec.id);
  }
  for (const id of EXISTING_IDS) {
    assert.ok(probe.items.some((x) => x && x.id === id), '既有部件必须仍被逐项探测（零影响）：缺少 ' + id);
  }
  assert.equal(
    probe.ok,
    false,
    '❌ 两个 disabled 预留端口在 items 里均为 ok:false，probeAll().ok 不得冒充「整体健康」',
  );
});

// ---------------- c) run 显式降级、不编造 ----------------

PART_SPECS.forEach((spec, index) => {
  test(
    'c' + (index + 1) + ' ' + spec.title + ' run({}) 显式降级：ok:false + unavailable + reason 非空，不抛错、不编造数据',
    async () => {
      const part = await loadPart(spec);
      assert.equal(typeof part.run, 'function', spec.id + ' 部件必须提供 run(input)（能力部件契约四件套）');
      const result = await settle(() => part.run({}), spec.id + '.run({})');
      assertRunDegraded(result, spec, spec.id + '.run({})');
    },
  );
});

test('c3 run 对任意输入一致显式降级，绝不编造数据（无参/空/动作/Provider/不可读 Proxy/重复调用）', async () => {
  const unreadable = new Proxy(
    {},
    {
      get() {
        throw new Error('预留端口不得读取输入');
      },
    },
  );
  const inputs = [
    [undefined, 'run() 无参'],
    [{}, 'run({})'],
    [{ action: 'connect', provider: 'google-calendar' }, 'run({action:"connect"})'],
    [{ action: 'sync', service: 'apple-health', metric: 'steps' }, 'run({action:"sync",service:"apple-health"})'],
    [unreadable, 'run(不可读输入 Proxy)'],
  ];
  for (const spec of PART_SPECS) {
    const part = await loadPart(spec);
    for (const [input, where] of inputs) {
      const result = await settle(() => part.run(input), spec.id + ' ' + where);
      assertRunDegraded(result, spec, spec.id + ' ' + where);
    }
    const first = await settle(() => part.run({ action: 'sync' }), spec.id + '.run 重复#1');
    const second = await settle(() => part.run({ action: 'sync' }), spec.id + '.run 重复#2');
    assert.equal(second.ok, first.ok, spec.id + '.run 重复调用必须一致显式降级（不得缓存出成功）');
    assert.equal(second.code, first.code, spec.id + '.run 重复调用 code 必须一致为 "unavailable"');
    assert.equal(second.reason, first.reason, spec.id + '.run 重复调用 reason 必须一致（不因外部状态翻成可用）');
  }
});

// ---------------- d) meta.enabled === false + describe 结构 ----------------

test('d1 meta.enabled === false（布尔 false）：两端口默认关，注册表清单与部件两侧一致', async () => {
  const list = registry.listCapabilities();
  for (const spec of PART_SPECS) {
    const part = await loadPart(spec);
    assert.ok(part.meta && typeof part.meta === 'object', spec.id + ' 部件必须提供 meta 对象');
    assert.equal(part.meta.id, spec.id, 'meta.id 必须是 ' + spec.id);
    assert.equal(
      typeof part.meta.enabled,
      'boolean',
      spec.id + '.meta.enabled 必须是布尔值（不是 undefined/"false"/0），实际=' + JSON.stringify(part.meta.enabled),
    );
    assert.equal(
      part.meta.enabled,
      false,
      '❌ B 类预留端口默认必须关闭：' + spec.id + '.meta.enabled === false（不得默认启用）',
    );
    for (const field of ['kind', 'label', 'cost']) {
      assert.equal(typeof part.meta[field], 'string', spec.id + '.meta.' + field + ' 必须是字符串（能力部件契约形状）');
      assert.ok(part.meta[field].trim().length > 0, spec.id + '.meta.' + field + ' 不得为空字符串');
    }
    const item = list.find((c) => c && c.id === spec.id);
    assert.ok(item, '注册表清单缺少 ' + spec.id + '（未注册）');
    assert.equal(item.enabled, false, '清单 enabled 必须镜像 meta.enabled=false：' + spec.id);
    assert.equal(item.kind, part.meta.kind, '清单 kind 必须镜像 meta.kind：' + spec.id);
    assert.equal(item.label, part.meta.label, '清单 label 必须镜像 meta.label：' + spec.id);
    assert.equal(item.cost, part.meta.cost, '清单 cost 必须镜像 meta.cost：' + spec.id);
    const registered = registry.getCapability(spec.id);
    assert.ok(registered, 'getCapability("' + spec.id + '") 必须命中');
    assert.equal(registered.meta.enabled, false, 'getCapability 部件的 meta.enabled 必须为 false：' + spec.id);
  }
});

test('d2 describe() 结构完整：kind 与 meta.kind 一致、inputs/outputs 非空、note 诚实自述预留/未接入', async () => {
  for (const spec of PART_SPECS) {
    const part = await loadPart(spec);
    assert.equal(typeof part.describe, 'function', spec.id + ' 部件必须提供 describe()（能力部件契约四件套）');
    let desc;
    try {
      desc = part.describe();
    } catch (e) {
      assert.fail('❌ ' + spec.id + '.describe() 不得抛错：部件契约要求返回描述。实际抛出：' + String((e && e.message) || e));
    }
    desc = await desc;
    assert.ok(desc && typeof desc === 'object', spec.id + '.describe() 必须返回对象');
    assert.equal(desc.kind, part.meta.kind, spec.id + '.describe().kind 必须与 meta.kind 一致（注册表分流依赖）');
    for (const field of ['inputs', 'outputs']) {
      assert.ok(desc[field] && typeof desc[field] === 'object', spec.id + '.describe().' + field + ' 必须是对象');
      assert.ok(
        Object.keys(desc[field]).length > 0,
        spec.id + '.describe().' + field + ' 至少声明 1 个契约字段',
      );
    }
    assert.ok(
      typeof desc.note === 'string' && desc.note.trim().length > 0,
      spec.id + '.describe().note 必须非空（如实说明预留/未接入）',
    );
    assert.ok(
      spec.honestNote.test(desc.note),
      spec.id + '.describe().note 必须诚实自述「预留端口/未接入」，不得声称已启用真实连接器/健康数据。实际 note=' +
        JSON.stringify(desc.note),
    );
  }
});

// ---------------- e) enabled=false 零影响 / 零副作用 / 环境变量不得翻转 ----------------

test('e1 enabled=false 零影响（现在应绿）：既有五部件清单/元信息/probe 与基线一致，端口不冒充可用', async () => {
  const list = registry.listCapabilities();
  const byId = Object.fromEntries(list.map((c) => [c.id, c]));
  // 既有五部件一个都不能少（注册新端口不得挤掉旧部件）。
  for (const id of EXISTING_IDS) {
    assert.ok(byId[id], '注册表清单缺少既有部件：' + id);
  }
  // 既有 meta 冻结（与 2787d13 基线一致）。
  assert.equal(byId.search.kind, 'search', 'search 部件 kind 不得变化');
  assert.equal(byId.search.enabled, true, 'search 部件基线 enable=true 不得变化');
  assert.equal(byId.search.cost, 'free', 'search 部件基线 cost=free 不得变化');
  assert.equal(byId.embed.kind, 'embedding', 'embed 部件 kind 不得变化');
  assert.equal(
    byId.embed.enabled,
    !!process.env.DASHSCOPE_API_KEY,
    'embed 的 enabled 仍是「有 DASHSCOPE_API_KEY 才启用」（基线语义）',
  );
  assert.equal(byId['search-paid'].kind, 'search', 'search-paid 部件 kind 不得变化');
  assert.equal(
    byId['search-paid'].enabled,
    !!process.env.DEEPSEEK_API_KEY,
    'search-paid 的 enabled 仍是「有 DEEPSEEK_API_KEY 才启用」（基线语义）',
  );
  assert.equal(byId['knowledge-source'].enabled, false, 'knowledge-source 基线 enabled:false 不得变化');
  assert.equal(byId.scheduler.enabled, false, 'scheduler 基线 enabled:false 不得变化');
  // 既有预留端口的 probe 语义不变：仍显式 unavailable。
  for (const id of ['knowledge-source', 'scheduler']) {
    const part = registry.getCapability(id);
    assert.ok(part, '既有预留端口必须保留：' + id);
    const probe = await settle(() => part.probe(), id + '.probe()（基线）');
    assertProbeUnavailable(probe, id + '.probe()（基线）');
  }
  // 健康自查：既有条目都在，disabled 新端口不得冒充可用。
  const probe = await registry.probeAll();
  for (const id of EXISTING_IDS) {
    assert.ok(probe.items.some((x) => x && x.id === id), 'probeAll 丢失既有部件探测条目：' + id);
  }
  for (const spec of PART_SPECS) {
    const item = probe.items.find((x) => x && x.id === spec.id);
    if (item) {
      assert.equal(item.ok, false, 'e1 前置：disabled 端口不得冒充可用（若已接线）：' + spec.id);
    }
  }
});

// 目录树快照：路径 → 文件 sha256（目录落 'dir'），用于「调用前后逐路径+逐字节不变」。
function snapshotTree(root) {
  const entries = {};
  const walk = (dir) => {
    let names;
    try {
      names = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of names) {
      const full = path.join(dir, ent.name);
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (ent.isDirectory()) {
        entries[rel + '/'] = 'dir';
        walk(full);
      } else if (ent.isFile()) {
        entries[rel] = createHash('sha256').update(fs.readFileSync(full)).digest('hex');
      } else {
        entries[rel] = ent.isSymbolicLink() ? 'link' : 'other';
      }
    }
  };
  walk(root);
  return entries;
}

test('e2 零副作用：两端口 probe/run 不写文件、不建目录、不建库、不外呼（临时存储目录树前后一致）', async (t) => {
  // 先载入部件（模块导入只读源码，不算副作用），再装拦截器。
  const parts = [];
  for (const spec of PART_SPECS) parts.push({ spec, part: await loadPart(spec) });
  const before = snapshotTree(tmp);

  const attempts = [];
  const refuse = (name) => () => {
    attempts.push(name);
    throw new Error('Unexpected side effect: ' + name);
  };
  const realFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error('预留端口不得外呼网络');
  };
  for (const name of ['writeFileSync', 'appendFileSync', 'mkdirSync', 'createWriteStream']) {
    t.mock.method(fs, name, refuse(name));
  }
  for (const name of ['writeFile', 'appendFile', 'mkdir']) t.mock.method(fs.promises, name, refuse(name));
  // 读打开放行（只读无害），写打开一律拦截。
  for (const [api, name] of [[fs, 'openSync'], [fs.promises, 'open']]) {
    const original = api[name];
    t.mock.method(api, name, (file, flags, ...args) => {
      if (flags === 'r' || flags === 0 || flags === undefined) return original.call(api, file, flags, ...args);
      return refuse(name)();
    });
  }
  syncBuiltinESMExports();

  let thrown = null;
  try {
    for (const { spec, part } of parts) {
      await part.probe();
      await part.run({});
      await part.run({ action: 'sync', provider: 'apple-health' });
      await part.run({ action: 'connect', provider: 'google-calendar' });
      void spec;
    }
  } catch (e) {
    thrown = e;
  } finally {
    globalThis.fetch = realFetch;
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }

  assert.equal(
    thrown,
    null,
    '❌ 预留端口 probe/run 不得抛错（即使副作用被拦截，也必须显式降级返回）：' + String((thrown && thrown.stack) || thrown),
  );
  assert.deepEqual(attempts, [], '❌ enabled=false 预留端口不得写文件/建目录（疑似副作用：' + JSON.stringify(attempts) + '）');
  assert.equal(fetchCalls, 0, '❌ 预留端口 probe/run 不得对外网络外呼');
  const after = snapshotTree(tmp);
  assert.deepEqual(
    after,
    before,
    '❌ 预留端口 probe/run 产生了持久化副作用：temp STORE_DATA_DIR/LEGACY_STORE_DIR/TOMORROW_STATE_PATH ' +
      '目录树必须逐路径逐字节一致。before=' + JSON.stringify(before) + ' after=' + JSON.stringify(after),
  );
});

test('e3 环境变量不得把预留端口翻成可用：CONNECTOR_ENABLED / HEALTH_SOURCE_ENABLED 等置 1 后仍 enabled:false + unavailable', async () => {
  const flags = [
    'CONNECTOR_ENABLED',
    'TOMORROW_CONNECTOR_ENABLED',
    'TOMORROW_PORT_CONNECTOR_ENABLED',
    'HEALTH_SOURCE_ENABLED',
    'TOMORROW_HEALTH_SOURCE_ENABLED',
    'TOMORROW_PORT_HEALTH_SOURCE_ENABLED',
  ];
  const previous = flags.map((key) => process.env[key]);
  for (const key of flags) process.env[key] = '1';
  try {
    for (const spec of PART_SPECS) {
      const abs = path.join(ROOT, spec.file);
      assert.ok(
        fs.existsSync(abs),
        '❌ 待接线（功能缺失）：缺少部件文件 ' + spec.file + '（e3 前置：文件必须存在才能验证 env 不翻转）',
      );
      let mod;
      try {
        // 带 query 重新求值，模拟「进程启动时这些开关就是 1」的配置环境。
        mod = await import(partUrl(spec, '?env-flags-check=1'));
      } catch (e) {
        assert.fail('❌ 无法重新载入 ' + spec.file + '：' + String((e && e.message) || e));
      }
      const part = mod[spec.exportName];
      assert.ok(part && typeof part === 'object', '❌ ' + spec.file + ' 必须命名导出 ' + spec.exportName);
      assert.equal(
        part.meta.enabled,
        false,
        '❌ ' + spec.id + '.meta.enabled 不得被环境变量（' + flags.join('/') + '）翻成 true（本批次没有真实实现）',
      );
      const probe = await settle(() => part.probe(), spec.id + '.probe()（env 开关置 1）');
      assertProbeUnavailable(probe, spec.id + '.probe()（env 开关置 1）');
      const run = await settle(() => part.run({ action: 'sync' }), spec.id + '.run()（env 开关置 1）');
      assertRunDegraded(run, spec, spec.id + '.run()（env 开关置 1）');
    }
  } finally {
    flags.forEach((key, index) => {
      if (previous[index] === undefined) delete process.env[key];
      else process.env[key] = previous[index];
    });
  }
});

// ---------------- f) 回归护栏（现在应绿） ----------------

test('f1 回归护栏（现在应绿）：既有 search 契约、probeAll 汇总形状、清单投影形状不因端口接线而改变', async () => {
  const search = registry.getCapability('search');
  assert.ok(search, 'search 部件必须保留');
  for (const fn of ['probe', 'describe', 'run']) {
    assert.equal(typeof search[fn], 'function', 'search 部件 ' + fn + ' 必须仍是函数');
  }
  const probe = await search.probe();
  assert.equal(probe.ok, true, 'search 部件 probe 基线 ok:true 不得变化（免费多源，不依赖外网探测）');
  const all = await registry.probeAll();
  assert.ok(Array.isArray(all.items), 'probeAll() 必须返回 items 数组');
  assert.equal(typeof all.ok, 'boolean', 'probeAll() 必须返回布尔 ok 汇总');
  assert.ok(
    all.items.every((x) => x && typeof x.id === 'string' && typeof x.ok === 'boolean'),
    'probeAll 条目形状必须保持 {id, ok, ...}',
  );
  // 清单每项形状仍是 {id, kind, label, cost, enabled}（新增端口也必须落在这个形状里）。
  for (const item of registry.listCapabilities()) {
    for (const key of ['id', 'kind', 'label', 'cost']) {
      assert.equal(typeof item[key], 'string', 'listCapabilities() 条目 ' + key + ' 必须是字符串：' + JSON.stringify(item));
    }
    assert.equal(typeof item.enabled, 'boolean', 'listCapabilities() 条目 enabled 必须是布尔：' + JSON.stringify(item));
  }
});
