// ds-batch2-port-scheduler.test.mjs —— 批次 2 准入面反例（B 类预留接口）：Scheduler 调度端口（DSH 冻结反例）
// 基线：19e5710（全量 1367 绿 + 批次1 反例 46/46 绿）。基线仓库没有 scheduler 能力部件 → 本文件当前应为「红」；
// Codex 按文件头契约接线后，同一命令应转「绿」：
//   node --test server/tomorrow/ds-batch2-port-scheduler.test.mjs
//
// 目标行为（预留 Scheduler 端口：定时/周期调度抽象）：
//   注册表可见 · probe 明确 unavailable（当前 SCHEDULER_ENABLED=0，只有手动触发）· run/register 显式降级不编造 · enabled=false 零影响。
//
// =============================== 冻结契约（Codex 接线依据） ===============================
// 【落点 1】新增 server/tomorrow/capabilities/scheduler/index.js，导出部件对象（与 search/embed/search-paid 同构）：
//   export const schedulerCapability = { meta, probe, describe, run };
//   （读取方也接受 `scheduler` 具名导出 / default，但契约推荐 schedulerCapability。）
// 【落点 2】在 server/tomorrow/capabilities/registry.js 中 import 该部件并追加到 CAPABILITIES；
//   不得改动既有部件（search / search-paid / embed）的 meta 或行为。
//
// 【meta】至少 { id:'scheduler', kind:<string>, label:<string>, cost:<string>, enabled:false }
//   · meta.id === 'scheduler'
//   · meta.enabled === false（必须是布尔 false；不是 undefined/'false'/0）——预留端口恒关，即使 SCHEDULER_ENABLED
//     未定义也不得自开。本文件夹具显式置 SCHEDULER_ENABLED=0，与全量套件夹具口径一致。
//
// 【probe】async probe() → {
//     ok: false,
//     code: 'unavailable',
//     reason: 'scheduler disabled/manual trigger only',   // 冻结文案（精确匹配）
//     detail: <含同一原因的文案>                            // 供 registry.probeAll 聚合展示（聚合器只暴露 detail，必须含该原因）
//   }
//   不得抛异常；不得返回 ok:true；不得访问网络、写存储。
//
// 【run】async run({ action:'tick' | 'register', ... })
//   tick     → 显式拒绝：{ ok:false, code:'unavailable', reason:'scheduler disabled/manual trigger only' }
//   register → 显式拒绝：{ ok:false, code:'unavailable', reason:'scheduler disabled/manual trigger only' }
//   · 不得抛异常；任何输入都不得返回 ok:true；
//   · 不得伪造「已调度/已执行/已注册」：ran/executed/executions/scheduled/registered/registrations/tasks/fired/
//     triggered/dispatched 若出现必须为空值（[]、false、0、null、''、{}）；
//   · register 不得返回 taskId/id；不得落库、不得执行任务、不得写 tomorrow_events、不得对外网络外呼。
//
// 【describe】返回对象；note 必须诚实自述「预留端口 / 仅手动触发」（含 manual、手动、预留、未启用、disabled 之一），
//   不得声称已启用定时器/守护循环。
//
// 【零影响】enabled=false 的预留端口必须零影响：
//   · registry.listCapabilities() 既有部件仍全部在列、投影字段形状不变（id/kind/label/cost/enabled），scheduler 只出现一次；
//   · getCapability(既有 id) 仍返回原部件；getCapability('scheduler') 命中新部件（含 probe/describe/run）；
//   · registry.probeAll() 不抛（部件失败显式），scheduler 项 ok:false、detail 非空；
//   · 导入与调用 probe/run 不得写持久化文件（临时 STORE_DATA_DIR / LEGACY_STORE_DIR / TOMORROW_STATE_PATH 目录树
//     逐路径+逐字节不变）、不得创建事件库、不得启动服务/定时器、不得外呼网络。
//
// 基线红点（现在应有的失败原因）：scheduler/index.js 不存在 + registry 未注册 → 9 条用例全部以「❌ 待接线 …」失败；
// 该红必须是功能缺失，不是夹具/语法错误。接线目标：9/9 绿，且不得通过打开调度执行/伪造结果来变绿。
// =========================================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const REASON = 'scheduler disabled/manual trigger only';

// ---------------- 夹具：临时存储根（证明「零副作用」）+ SCHEDULER_ENABLED=0 ----------------
// 与全量套件夹具口径一致；关键点是必须在导入 registry/scheduler 之前设好 env（模块顶层可能读取 env）。
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-batch2-scheduler-'));
const STORE_DIR = path.join(tmp, 'store');
const LEGACY_DIR = path.join(tmp, 'legacy');
const STATE_PATH = path.join(tmp, 'tomorrow-state.json');
process.env.SCHEDULER_ENABLED = '0';
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = STORE_DIR;
process.env.LEGACY_STORE_DIR = LEGACY_DIR;
process.env.TOMORROW_STATE_PATH = STATE_PATH;
process.env.TOMORROW_AUTHN_ENABLED = '0';
process.env.P5_SESSION_SECRET = 'ds-batch2-scheduler-local-session';
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(STORE_DIR, { recursive: true });
fs.mkdirSync(LEGACY_DIR, { recursive: true });

const REGISTRY_URL = pathToFileURL(
  path.join(ROOT, 'server', 'tomorrow', 'capabilities', 'registry.js'),
).href;
const SCHEDULER_URL = pathToFileURL(
  path.join(ROOT, 'server', 'tomorrow', 'capabilities', 'scheduler', 'index.js'),
).href;

// 注册表在 env 设好后再动态导入（registry 接线后会 import scheduler，meta.enabled 可能读 env）
const registry = await import(REGISTRY_URL);

test.after(() => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* ignore */ }
});

// ---------------- 通用探针助手：失败显式，不抛不编 ----------------

// 调用待接线 API：抛异常 / 拒答（undefined）都翻译成「待接线」人话，避免整个文件挂成导入错误。
async function settle(thunk, label) {
  let value;
  try {
    value = await thunk();
  } catch (e) {
    assert.fail(
      '❌ ' + label + ' 必须显式失败（返回 ok:false 的对象），不得抛异常；实际抛出：' +
        String((e && e.stack) || e),
    );
  }
  assert.ok(
    value && typeof value === 'object',
    '❌ ' + label + ' 必须返回对象（{ok:false, code, reason}），实际=' + JSON.stringify(value),
  );
  return value;
}

let cachedScheduler = null;
// 动态载入 scheduler 部件：缺失时给出「功能未接线」的明确红点（而不是 ERR_MODULE_NOT_FOUND 裸错）。
async function schedulerComponent() {
  if (cachedScheduler) return cachedScheduler;
  let mod;
  try {
    mod = await import(SCHEDULER_URL);
  } catch (e) {
    assert.fail(
      '❌ 待接线：无法导入 server/tomorrow/capabilities/scheduler/index.js（' +
        String((e && e.code) || '') + ' / ' + String((e && e.message) || e) + '）。\n' +
        '需按文件头契约新增该部件，导出 schedulerCapability = ' +
        '{ meta:{ id:"scheduler", enabled:false }, probe, describe, run }，并在 capabilities/registry.js 注册。',
    );
  }
  const component = mod.schedulerCapability || mod.scheduler || mod.default;
  assert.ok(
    component && typeof component === 'object',
    '❌ 待接线：scheduler/index.js 需导出部件对象 schedulerCapability（与 searchCapability/embedCapability 同构），' +
      '实际导出键=' + JSON.stringify(Object.keys(mod)),
  );
  assert.ok(component.meta && typeof component.meta === 'object', '❌ 待接线：schedulerCapability 缺少 meta');
  for (const key of ['probe', 'describe', 'run']) {
    assert.equal(
      typeof component[key],
      'function',
      '❌ 待接线：schedulerCapability.' + key + ' 必须是函数（部件四件套 meta/probe/describe/run）',
    );
  }
  cachedScheduler = component;
  return component;
}

// ---------------- 零副作用检测助手 ----------------

// 目录树快照：路径 → 文件 sha256（目录也落一个标记），用于「调用前后逐路径+逐字节不变」。
function snapshotTree(root) {
  const entries = {};
  const walk = (dir) => {
    let names;
    try {
      names = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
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

// 网络外呼计数器：预留端口的 run 不得产生任何外部副作用。
function trackNetwork() {
  const real = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    throw new Error('预留端口不得外呼网络');
  };
  return {
    calls: () => calls,
    restore: () => { globalThis.fetch = real; },
  };
}

// 「不伪造调度」：拒绝结果里不得出现声称已调度/已执行/已注册的非空字段。
const FABRICATION_KEYS = [
  'ran', 'executed', 'executions', 'scheduled', 'registered', 'registrations',
  'tasks', 'fired', 'triggered', 'dispatched',
];
function isEmptyClaim(value) {
  if (value === null || value === undefined || value === false || value === 0 || value === '') return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') return Object.keys(value).length === 0;
  return false;
}
function assertNoFabricatedSchedule(result, label) {
  for (const scope of [result, result && result.data]) {
    if (!scope || typeof scope !== 'object') continue;
    for (const key of FABRICATION_KEYS) {
      if (!(key in scope)) continue;
      assert.ok(
        isEmptyClaim(scope[key]),
        '❌ ' + label + ' 显式降级不得伪造「已调度/已执行/已注册」：字段 ' + key + '=' +
          JSON.stringify(scope[key]) + '（占位必须为空值）',
      );
    }
  }
}

// ==================================================================================
// a) 注册表可见（registry.listCapabilities / getCapability）
// ==================================================================================

test('a1 注册表可见：listCapabilities() 含 scheduler（enabled:false），既有部件零影响', () => {
  const list = registry.listCapabilities();
  assert.ok(Array.isArray(list), 'listCapabilities() 必须返回数组');
  const ids = list.map((c) => c && c.id);
  const sched = list.find((c) => c && c.id === 'scheduler');
  assert.ok(
    sched,
    '❌ 待接线：registry.listCapabilities() 未包含 scheduler —— 需新增 ' +
      'server/tomorrow/capabilities/scheduler/index.js 并在 capabilities/registry.js 的 CAPABILITIES 中注册。' +
      '当前清单=' + JSON.stringify(ids),
  );
  assert.equal(sched.enabled, false, '注册表中 scheduler 必须 enabled:false（预留端口恒关），实际=' + JSON.stringify(sched));
  assert.deepEqual(
    Object.keys(sched).sort(),
    ['cost', 'enabled', 'id', 'kind', 'label'],
    '注册表投影字段必须与既有部件一致（id/kind/label/cost/enabled）',
  );
  for (const id of ['search', 'search-paid', 'embed']) {
    assert.ok(ids.includes(id), '既有部件不得因注册 scheduler 而消失：缺少 ' + id + '（当前=' + JSON.stringify(ids) + '）');
  }
  assert.equal(
    ids.filter((id) => id === 'scheduler').length,
    1,
    'scheduler 在注册表中只允许注册一次（不得重复注册）',
  );
  assert.ok(registry.getCapability('scheduler'), 'getCapability("scheduler") 必须命中注册的部件');
});

test('a2 部件四件套：schedulerCapability 导出 meta/probe/describe/run，id=scheduler', async () => {
  const component = await schedulerComponent();
  assert.equal(component.meta.id, 'scheduler', 'meta.id 必须精确为 "scheduler"');
  assert.equal(typeof component.probe, 'function', 'probe 必须是函数');
  assert.equal(typeof component.describe, 'function', 'describe 必须是函数');
  assert.equal(typeof component.run, 'function', 'run 必须是函数');
  const registered = registry.getCapability('scheduler');
  assert.ok(registered, 'getCapability("scheduler") 必须命中');
  assert.equal(registered.meta && registered.meta.id, 'scheduler', 'getCapability 返回的必须是同一 scheduler 部件');
  assert.equal(typeof registered.probe, 'function', 'getCapability 返回的部件必须保留 probe（不是投影壳）');
});

// ==================================================================================
// b) probe 明确 unavailable（当前 SCHEDULER_ENABLED=0 手动触发）
// ==================================================================================

test('b1 probe 显式 unavailable：ok:false + code:"unavailable" + 冻结 reason，不编造可用', async () => {
  const component = await schedulerComponent();
  const r = await settle(() => component.probe(), 'scheduler.probe()');
  assert.equal(
    r.ok,
    false,
    'probe() 必须 ok:false（当前 SCHEDULER_ENABLED=0、只有手动触发，不假装可用），实际=' + JSON.stringify(r),
  );
  assert.equal(r.code, 'unavailable', 'probe().code 必须精确为 "unavailable"，实际=' + JSON.stringify(r.code));
  assert.equal(
    r.reason,
    REASON,
    'probe().reason 必须精确为 "' + REASON + '"（冻结文案），实际=' + JSON.stringify(r.reason),
  );
  assert.ok(
    String(r.detail || '').includes('manual trigger'),
    'probe().detail 必须含 "manual trigger"（registry.probeAll 只暴露 detail，原因必须可见），实际=' +
      JSON.stringify(r.detail),
  );
  const again = await settle(() => component.probe(), 'scheduler.probe() 第二次调用');
  assert.deepEqual(again, r, 'probe() 必须是稳定纯函数：重复调用结果一致');
});

test('b2 注册表健康自查：probeAll() 不抛，scheduler 项如实 ok:false + detail 可见', async () => {
  const probe = await registry.probeAll();
  assert.ok(probe && Array.isArray(probe.items), 'probeAll() 必须返回 {ok,items}');
  const item = probe.items.find((x) => x && x.id === 'scheduler');
  assert.ok(item, '❌ 待接线：probeAll() 未探测到 scheduler（registry 聚合需先注册该部件）');
  assert.equal(item.ok, false, 'scheduler 未接入，probeAll 必须如实 ok:false，实际=' + JSON.stringify(item));
  assert.equal(typeof item.detail, 'string', 'probeAll 项必须带 detail 字符串');
  assert.ok(
    item.detail.includes('manual trigger'),
    'probeAll().items[scheduler].detail 必须含 "manual trigger"（部件失败显式、原因可见），实际=' +
      JSON.stringify(item.detail),
  );
  for (const id of ['search', 'search-paid', 'embed']) {
    assert.ok(probe.items.some((x) => x.id === id), '既有部件必须仍被逐项探测（零影响）：缺少 ' + id);
  }
});

// ==================================================================================
// c) run({action:'tick'|'register'}) 显式拒绝且零副作用（不伪造调度、不执行任务、不写事件）
// ==================================================================================

test('c1 run({action:"tick"}) 显式拒绝：ok:false/unavailable/reason，且不伪造执行结果', async () => {
  const component = await schedulerComponent();
  const r = await settle(() => component.run({ action: 'tick' }), 'scheduler.run({action:"tick"})');
  assert.equal(
    r.ok,
    false,
    'run({action:"tick"}) 在预留端口必须显式拒绝（不伪造调度），实际=' + JSON.stringify(r),
  );
  assert.equal(r.code, 'unavailable', 'run("tick") 的 code 必须为 "unavailable"，实际=' + JSON.stringify(r.code));
  assert.equal(
    r.reason,
    REASON,
    'run("tick") 的 reason 必须精确为 "' + REASON + '"（与 probe 同口径），实际=' + JSON.stringify(r.reason),
  );
  assertNoFabricatedSchedule(r, 'run({action:"tick"})');
});

test('c2 run({action:"tick"}) 零副作用：无任务执行/无事件写入/无存储变化/无外呼', async () => {
  const component = await schedulerComponent();
  const before = snapshotTree(tmp);
  const net = trackNetwork();
  let r;
  try {
    r = await settle(() => component.run({ action: 'tick' }), 'scheduler.run({action:"tick"})');
  } finally {
    net.restore();
  }
  assert.equal(r.ok, false, '前置条件：tick 必须显式拒绝（不得声称已调度）');
  assert.equal(net.calls(), 0, '❌ run({action:"tick"}) 不得对外网络外呼（预留端口零外部副作用）');
  const after = snapshotTree(tmp);
  assert.deepEqual(
    after,
    before,
    '❌ run({action:"tick"}) 产生了副作用：enabled=false 的预留端口不得写任何持久化文件；' +
      '临时 STORE_DATA_DIR/LEGACY_STORE_DIR/TOMORROW_STATE_PATH 目录树在调用前后必须逐路径+逐字节一致。' +
      'before=' + JSON.stringify(before) + ' after=' + JSON.stringify(after),
  );
  const dbRel = 'store/app.sqlite';
  assert.ok(!(dbRel in before), '夹具前置：临时事件库本不应存在（before=' + JSON.stringify(Object.keys(before)) + '）');
  assert.ok(
    !(dbRel in after),
    '❌ run({action:"tick"}) 不得创建/写入事件库 ' + dbRel + '（无任务被执行、无事件写入）',
  );
});

test('c3 run({action:"register"}) 显式拒绝：不注册任务、不返回 taskId、无持久化副作用', async () => {
  const component = await schedulerComponent();
  const input = {
    action: 'register',
    task: { id: 'ds-batch2-task-1', name: '每分钟巡检', cron: '* * * * *', every: 60_000 },
  };
  const before = snapshotTree(tmp);
  const net = trackNetwork();
  let r;
  try {
    r = await settle(() => component.run(input), 'scheduler.run({action:"register"})');
  } finally {
    net.restore();
  }
  assert.equal(r.ok, false, 'register 在预留端口必须显式拒绝（不伪造注册成功），实际=' + JSON.stringify(r));
  assert.equal(r.code, 'unavailable', 'run("register") 的 code 必须为 "unavailable"，实际=' + JSON.stringify(r.code));
  assert.equal(
    r.reason,
    REASON,
    'run("register") 的 reason 必须精确为 "' + REASON + '"（与 probe 同口径），实际=' + JSON.stringify(r.reason),
  );
  assert.equal(r.taskId, undefined, 'register 未接线时不得返回 taskId（不伪造注册成功）');
  assert.equal(r.id, undefined, 'register 未接线时不得返回 id（不伪造任务标识）');
  assertNoFabricatedSchedule(r, 'run({action:"register"})');
  assert.equal(net.calls(), 0, '❌ run({action:"register"}) 不得对外网络外呼（预留端口零外部副作用）');
  const after = snapshotTree(tmp);
  assert.deepEqual(
    after,
    before,
    '❌ run({action:"register"}) 产生了持久化副作用：预留端口不得注册/保存任何任务（临时存储目录树必须一致）',
  );
});

// ==================================================================================
// d) meta.enabled === false：预留端口恒关、enabled=false 零影响
// ==================================================================================

test('d1 meta.enabled === false（布尔 false），describe 诚实自述仅手动触发', async () => {
  const component = await schedulerComponent();
  assert.equal(component.meta.id, 'scheduler', 'meta.id 必须精确为 "scheduler"');
  assert.equal(
    typeof component.meta.enabled,
    'boolean',
    'meta.enabled 必须是布尔值（不是 undefined/"false"/0），实际=' + JSON.stringify(component.meta.enabled),
  );
  assert.equal(
    component.meta.enabled,
    false,
    '❌ 待接线：meta.enabled 必须为 false（当前 SCHEDULER_ENABLED=0、仅手动触发，预留端口不得自开），实际=' +
      JSON.stringify(component.meta.enabled),
  );
  const d = await settle(() => component.describe(), 'scheduler.describe()');
  const note = String((d && d.note) || '');
  assert.ok(note, 'describe().note 必须说明当前限制（预留端口/仅手动触发），实际=' + JSON.stringify(d));
  assert.ok(
    /manual|手动|预留|未启用|disabled/i.test(note),
    'describe().note 必须诚实自述「预留端口/仅手动触发」，不得声称已启用定时调度，实际=' + JSON.stringify(note),
  );
});

test('d2 enabled=false 零影响：既有部件不被劫持，scheduler 只以未启用项出现一次', async () => {
  const list = registry.listCapabilities();
  for (const id of ['search', 'search-paid', 'embed']) {
    const item = list.find((c) => c && c.id === id);
    assert.ok(item, '既有部件投影必须保留：' + id);
    assert.deepEqual(
      Object.keys(item).sort(),
      ['cost', 'enabled', 'id', 'kind', 'label'],
      '既有部件投影字段形状不得被 scheduler 注册改变：' + id,
    );
    const component = registry.getCapability(id);
    assert.ok(component && component.meta && component.meta.id === id, 'getCapability 必须仍能取到既有部件：' + id);
    assert.equal(typeof component.probe, 'function', '既有部件 probe 必须保留：' + id);
    assert.equal(typeof component.describe, 'function', '既有部件 describe 必须保留：' + id);
  }
  const sched = list.find((c) => c && c.id === 'scheduler');
  assert.ok(sched, 'scheduler 必须在注册表清单中（预留端口可见）');
  assert.equal(sched.enabled, false, 'enabled=false 的 scheduler 不得被计入可用部件');
  assert.equal(
    list.filter((c) => c && c.id === 'scheduler').length,
    1,
    'scheduler 只允许一个注册项（不得重复注册导致清单污染）',
  );
});
