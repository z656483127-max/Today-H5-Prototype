// ds-post-proactive.test.mjs —— 收敛后第一批开发 DSH 冻结反例（TDD 红灯）：A2 主动涌现式呈现（M3/O10）
// 基线：48bf227（全量 1794 绿；23 组冻结反例 210/210 绿）。
// 用途：TDD 红灯——现在应失败（不存在 evaluateProactive：无到期/新记忆/卡住三触发、无 O14 brake/日上限克制；
//       属「功能未做」，不是夹具/语法错误）；Codex 按本文件头契约接线后，同一命令应转绿。
//       本文件只冻结验收口径：只写测试文件，不改产品代码、不改 package.json、不启服务、不联网、不写仓库 data/。
//
// 【目标行为（A2 · 主动涌现式呈现）】无需用户提问，系统在条件满足时主动发起：
//   （到点提醒 / 重要发现主动说 / 状态变化提议），走「定时 → 判断 → 推送/开口」链路，
//   且受 O14 克制约束：不该说就不说（brake/suppression hold 沉默），日上限防轰炸。
//
// 【现状（只读确认 @48bf227）——为什么本文件现在应红】
//   · server/tomorrow/proactiveSpeak.js 不存在；全仓无 evaluateProactive 导出；
//   · proactiveScheduler.buildProactiveSnapshot 只是读时快照（pushQueue/questionQueue），
//     无 dueAt/freshUntil 到期触发、无重要记忆新落触发、无状态卡住触发、无 brake 联动、无日上限；
//   · pushGuardian 是推送 tick 消费者，不做「开口」判断；pushService 只有订阅/加密/拦截纯函数；
//   · 任务存储（json + sqlite 双后端）不支持 dueAt / freshUntil 字段。
//   因此 0/a/b/b2/b3/c/d/e 红（缺功能），f 绿（既有模块回归护栏）→ 部分红。
//
// 【冻结契约（Codex 按此接线；本文件是 A2 主动涌现的唯一验收口径）】
// 0) 模块与导出（同步或异步均可，测试统一 await）：
//    优先新建 server/tomorrow/proactiveSpeak.js；也允许在 server/tomorrow/proactiveScheduler.js 或
//    server/tomorrow/pushService.js 内扩展（三个冻结候选路径，模块探测按此顺序找）。
//      evaluateProactive({ actor, now }) → 见 2)
//      PROACTIVE_DAILY_CAP = 5                       —— 与 G8 / automationScheduler 每日 5 条同一口径
//      PROACTIVE_KINDS = Object.freeze(['reminder', 'proposal', 'nudge'])
//    既有 proactiveScheduler / pushService / pushGuardian / suppression 的导出与行为必须保持不变（f 组护栏）。
//
// 1) 三种触发（本文件冻结；一律按入参 now 判定，不得读墙钟）：
//    TRIGGER_DUE（到期任务）：本 actor 任务行 dueAt 为有限数字 epoch ms，且
//        now ∈ [dueAt - 60min, dueAt)   → kind:'proposal'（提前提议：要不要现在安排）
//        now ∈ [dueAt, dueAt + 60min]   → kind:'reminder'（到点提醒）
//      接线含任务存储扩展：store.tasks.update(id, patch) 必须在 json 与 sqlite 双后端持久化并可由
//      get/list 回读 dueAt / freshUntil（有限数字 epoch ms 或 null）。
//    TRIGGER_MEMORY（重要记忆新落）：本 actor 记忆事实 decay === null（不衰减=重要）、type !== 'taboo'、
//        createdAt ∈ [now - 24h, now] → kind:'nudge'（fact 带 taskId 字段则 item 带 taskId）。
//    TRIGGER_STUCK（状态卡住）：本 actor 任务行 status === 'stuck' → kind:'nudge'，taskId = 任务 id。
//    任务读取：storeForOwner(actor).tasks.list()（authn 开启时 owner 隔离；demo 单 owner 模式全部任务属
//    演示 owner——多 actor 任务隔离属 authn 模式行为，本文件在 demo 模式验收）；不得因分页截断漏掉窗口内任务。
//    记忆读取：createMemoryStore()（TOMMORROW_MEMORY_PATH 或 STORE_DATA_DIR 缺省，与既有口径一致）。
//
// 2) 返回形状（纯判断：不写盘、不派发、不 bump 配额、不开定时器、不发网络——定时/推送接线由调用方负责，
//    本文件不验收 tick 接线）：
//    成功 { ok:true, items:[ { id: 非空字符串, kind: PROACTIVE_KINDS 之一, text: 非空字符串,
//                             taskId?: 非空字符串, suppressed: 布尔, reasonCode?: 非空字符串 } ],
//           quota: { used: 非负整数, cap: PROACTIVE_DAILY_CAP } }
//      · suppressed === false → 可投递（可开口/推送）；suppressed === true → 必须带非空 reasonCode，
//        且调用方不得投递该条（显式抑制，条目仍在 items 中可查可改，不静默丢）；
//      · 无任何触发 → items: []（不编造「主动说话」）；同一调用内 id 不重复；
//        同一 actor 同一 now 两次调用 → 条目语义一致（kind/taskId/text/suppressed 序列不变，id 允许重生成）；
//      · text 必须点名触发源：proposal/reminder/stuck 的 text 必须包含 taskId；记忆 nudge 的 text 必须包含 factId；
//      · 顺序：TRIGGER_DUE（dueAt 升序）→ TRIGGER_MEMORY（createdAt 升序，同刻按 factId）→
//        TRIGGER_STUCK（taskId 升序）。
//    失败 { ok:false, code, message }：code 非空 snake_case，message 非空可读；一律不抛异常，不带 items/quota。
//      proactive.invalid_actor   actor 不是非空字符串（''/空白串/缺失）
//      proactive.invalid_input   now 不是有限数字（NaN/缺失/字符串等）
//      proactive.storage_error   任务/记忆/抑制/日状态任一读失败 → fail-closed（不得按空集继续装作「没话可说」）
//    校验顺序：actor → now → 读域 → 判断。
//
// 3) O14 克制（不该说就不说）：
//    · 屏蔽链（brake/suppression 联动）：读本 actor 生效中的 suppression 规则（createSuppressionStore，
//      路径与既有 suppressionStatePath 一致），对每个候选按 checkSuppression（taskId/theme 命中）拦截：
//      命中 → 该项 suppressed:true、reasonCode:'suppressed'；规则撤回（revoke）后恢复可投递。
//      reasonCode 必须落在 presentation/notificationHold.BRAKE_RULES 的 code 码表内（user_muted / suppressed /
//      exec_failed / user_deferred / not_now / user_dismiss / user_not_interested / candidate_ineligible /
//      unclassified）或 'quota_exceeded'；本文件验收 suppressed 与 quota_exceeded 两个码。
//    · 日上限防轰炸：quota.used = 当日 day_state deliveredToday.count（events/state.readDayState +
//      events/identity.localDayKey(now)；行缺失按 0，读失败 fail-closed）；used >= cap → 该次评估全部候选
//      suppressed:true、reasonCode:'quota_exceeded'（显式 quota：不再产出可投递项）；cap-1 边界仍放行。
//      evaluateProactive 本身不 bump 计数（计数由投递方负责）。
//    · 安静时段/not_now/间隔下限等其它 hold 来源：本文件不验收（后续批次冻结）。
//
// 【反例断言（≥4；本文件冻结 0 + a–e + f 共 9 组；接线前预期 f 绿、其余 8 组红）】
//   0) 契约存在性：模块可加载且导出 evaluateProactive / PROACTIVE_DAILY_CAP=5 / PROACTIVE_KINDS —— 现在红
//   a) 到期任务 → 临近窗口 proposal（非空 text + taskId）；到点窗口 reminder；窗口外不触发 —— 现在红
//   b) 无触发条件 → items 空（不编造「主动说话」），quota 形状合法 —— 现在红（本组先注册：空集断言
//      依赖此刻尚无任何窗口内触发夹具；demo 单 owner 模式下任务全局可见）
//   b2) 重要记忆新落（decay=null + 24h 内）→ nudge；陈旧/衰减/禁忌记忆不触发 —— 现在红
//   b3) 状态卡住任务 → nudge（带 taskId）；running 任务不触发 —— 现在红
//   c) 被 brake/suppression 抑制 → suppressed:true + reasonCode:'suppressed'，该候选不得投递；撤回后恢复 —— 现在红
//   d) 日上限超限 → quota 显式 + 全部候选 suppressed:true + reasonCode:'quota_exceeded'；cap-1 边界仍放行 —— 现在红
//   e) 显式失败：非法 actor/now → proactive.invalid_actor / proactive.invalid_input，不抛异常 —— 现在红
//   f) 回归护栏：proactiveScheduler 快照 / pushService.screenEntry / suppression.checkSuppression 语义不变 —— 现在应绿
//
// 现状预测（@48bf227）：0/a/b/b2/b3/c/d/e 红（模块不存在 + 任务存储无 dueAt），f 绿 → 部分红。
// 运行（仓库根）：node --test server/tomorrow/ds-post-proactive.test.mjs
// 接绿要求（Codex）：实现上述契约（含任务存储 dueAt/freshUntil 扩展）后把本文件挂进 package.json 的 test:p5 列表
//   （本文件不改 package.json）。
// =========================================================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MODULE_CANDIDATES = [
  'server/tomorrow/proactiveSpeak.js', // 首选：新建主动涌现评估模块
  'server/tomorrow/proactiveScheduler.js', // 备选：在既有主动调度模块内扩展
  'server/tomorrow/pushService.js', // 备选：在既有推送服务内扩展
];

// ---- 隔离环境：必须在动态 import 产品模块之前设置（本文件不写仓库 data/）----
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-post-proactive-'));
const STORE_DIR = path.join(dir, 'store');
const MEMORY_PATH = path.join(dir, 'memory.json');
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = STORE_DIR;
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.TOMORROW_MEMORY_PATH = MEMORY_PATH;
process.env.TOMORROW_AUTHN_ENABLED = '0'; // 演示单 owner 边界（非账号模式）
process.env.SCHEDULER_ENABLED = '0'; // 不得启动任何真实定时器
process.env.P5_SESSION_SECRET = 'ds-post-proactive-secret';
process.env.TOMORROW_DEMO_SESSION = '1';
delete process.env.TOMORROW_DEMO_ACTOR;
delete process.env.TOMORROW_SUPPRESSION_PATH; // 缺省走 STORE_DATA_DIR 下 → 夹具与实现同路径
fs.mkdirSync(STORE_DIR, { recursive: true });
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });
// store/sqlite 的迁移/夹具目录按 process.cwd() 解析：统一从仓库根执行。
if (process.cwd() !== ROOT) process.chdir(ROOT);

test.after(() => {
  try {
    globalThis.__todaySqlite?.close?.();
  } catch (_) {
    /* ignore */
  }
  delete globalThis.__todaySqlite;
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (_) {
    /* ignore */
  }
});

// ---- 冻结时钟与口径常量（本地 2026-12-01 12:00）----
const NOW = new Date(2026, 11, 1, 12, 0, 0, 0).getTime();
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const KINDS = ['reminder', 'proposal', 'nudge'];
const iso = (ms) => new Date(ms).toISOString();

// ---- 触发迁移（day_state 等表），再装载既有域模块作为夹具/护栏依据 ----
const { ensureSqlite } = await import(pathToFileURL(path.join(ROOT, 'server', 'store', 'sqlite.js')).href);
ensureSqlite();
const { store } = await import(pathToFileURL(path.join(ROOT, 'server', 'store', 'index.js')).href);
const { bumpDayState, readDayState } = await import(
  pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'events', 'state.js')).href,
);
const { localDayKey } = await import(
  pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'events', 'identity.js')).href,
);
const { createMemoryStore } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'memory.js')).href);
const { createSuppressionStore, checkSuppression, normalizeRule } = await import(
  pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'suppression.js')).href,
);
const { buildProactiveSnapshot } = await import(
  pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'proactiveScheduler.js')).href,
);
const { screenEntry } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'pushService.js')).href);

const preview = (value) => {
  try {
    const text = JSON.stringify(value);
    if (text === undefined) return String(value);
    return text.length > 300 ? text.slice(0, 300) + '…' : text;
  } catch (_) {
    return String(value);
  }
};
const firstLine = (error) => String((error && error.message) || error).split('\n')[0].slice(0, 300);

// ---------------- 待接线模块装载：缺失/加载失败给出「功能缺失」人话，而不是裸模块错误 ----------------
let proactiveMod = null;
let proactiveSource = null;
let loadDone = false;
const loadAttempts = [];

async function proactiveApi() {
  if (!loadDone) {
    loadDone = true;
    for (const rel of MODULE_CANDIDATES) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) {
      loadAttempts.push(rel + '（文件不存在）');
      continue;
    }
    let source = '';
    try {
      source = fs.readFileSync(abs, 'utf8');
    } catch (error) {
      loadAttempts.push(rel + '（不可读：' + firstLine(error) + '）');
      continue;
    }
    if (!/\bevaluateProactive\b/.test(source)) {
      loadAttempts.push(rel + '（未出现 evaluateProactive）');
      continue;
    }
    try {
      const mod = await import(pathToFileURL(abs).href);
      if (typeof mod.evaluateProactive === 'function') {
        proactiveMod = mod;
        proactiveSource = rel;
        break;
      }
      loadAttempts.push(rel + '（未导出函数 evaluateProactive；导出=' + Object.keys(mod).join(',') + '）');
    } catch (error) {
      loadAttempts.push(rel + '（加载失败：' + firstLine(error) + '）');
    }
    }
  }
  assert.ok(
    proactiveMod && typeof proactiveMod.evaluateProactive === 'function',
    '❌ 待接线：未找到 evaluateProactive（A2 主动涌现式呈现未实现）。探测结果：' + loadAttempts.join('；') +
      '。契约：新建 server/tomorrow/proactiveSpeak.js（或扩展 proactiveScheduler.js / pushService.js）并导出 ' +
      "evaluateProactive({ actor, now }) → { ok:true, items:[{ id, kind:'reminder'|'proposal'|'nudge', text, taskId?, suppressed, reasonCode? }], quota:{ used, cap } }；" +
      "无触发 → items:[]（不编造）；被抑制 → suppressed:true + reasonCode；日上限 → reasonCode='quota_exceeded'；" +
      '失败显式 { ok:false, code, message }。',
  );
  return proactiveMod;
}

async function callEval(args) {
  const fn = proactiveMod.evaluateProactive;
  try {
    return await fn(args);
  } catch (error) {
    assert.fail('❌ evaluateProactive 不得抛异常，必须显式返回结果；实际抛出：' + firstLine(error));
  }
}

// ---------------- 形状断言 helpers ----------------
function assertEvalOk(result, label = '') {
  const where = label ? label + '：' : '';
  assert.ok(
    result && typeof result === 'object' && !Array.isArray(result),
    where + '必须返回结果对象，实际=' + preview(result),
  );
  assert.equal(result.ok, true, where + '期望 ok:true，实际=' + preview(result));
  assert.ok(Array.isArray(result.items), where + 'items 必须是数组，实际=' + preview(result.items));
  assert.ok(result.quota && typeof result.quota === 'object', where + '必须带 quota 对象，实际=' + preview(result.quota));
  assert.ok(
    Number.isInteger(result.quota.used) && result.quota.used >= 0,
    where + 'quota.used 必须是非负整数，实际=' + preview(result.quota.used),
  );
  assert.equal(result.quota.cap, 5, where + 'quota.cap 必须是日上限 5，实际=' + preview(result.quota.cap));
  const seen = new Set();
  for (let i = 0; i < result.items.length; i += 1) {
    const item = result.items[i];
    const at = where + 'items[' + i + ']';
    assert.ok(item && typeof item === 'object' && !Array.isArray(item), at + ' 必须是对象，实际=' + preview(item));
    assert.equal(typeof item.id, 'string', at + '.id 必须是字符串，实际=' + preview(item.id));
    assert.ok(item.id.trim().length > 0, at + '.id 必须非空');
    assert.ok(!seen.has(item.id), at + '.id 不得在 items 内重复：' + item.id);
    seen.add(item.id);
    assert.ok(KINDS.includes(item.kind), at + '.kind 必须是 reminder|proposal|nudge 之一，实际=' + preview(item.kind));
    assert.equal(typeof item.text, 'string', at + '.text 必须是字符串，实际=' + preview(item.text));
    assert.ok(item.text.trim().length > 0, at + '.text 必须非空（不得编造空话）');
    assert.equal(typeof item.suppressed, 'boolean', at + '.suppressed 必须是布尔，实际=' + preview(item.suppressed));
    if (item.suppressed) {
      assert.equal(typeof item.reasonCode, 'string', at + ' suppressed:true 必须带 reasonCode，实际=' + preview(item.reasonCode));
      assert.ok(item.reasonCode.trim().length > 0, at + '.reasonCode 必须非空');
    } else {
      assert.equal(item.reasonCode, undefined, at + ' suppressed:false 不得带 reasonCode，实际=' + preview(item.reasonCode));
    }
    if (item.taskId !== undefined) {
      assert.equal(typeof item.taskId, 'string', at + '.taskId 若出现必须是字符串，实际=' + preview(item.taskId));
      assert.ok(item.taskId.trim().length > 0, at + '.taskId 必须非空');
    }
  }
  return result;
}

const byTask = (items, taskId) => items.filter((item) => item.taskId === taskId);
const signatureOf = (items) =>
  items.map(({ kind, taskId, text, suppressed, reasonCode }) => ({
    kind,
    taskId: taskId ?? null,
    text,
    suppressed,
    reasonCode: reasonCode ?? null,
  }));

// ---------------- 夹具 helpers（临时库 + 公开 store API；不直接改表） ----------------
function createTask(id, name, status = 'queued') {
  const created = store.tasks.create({ id, name, description: 'DSH post 冻结反例夹具', status, taskType: 'plan' });
  assert.equal(created.ok, true, '夹具：创建任务失败 ' + id + ' ' + preview(created));
  return id;
}

function setDue(taskId, dueAt) {
  const updated = store.tasks.update(taskId, { dueAt });
  assert.equal(updated.ok, true, '夹具：任务 update 失败 ' + taskId + ' ' + preview(updated));
  const row = store.tasks.get(taskId);
  assert.equal(
    row && row.dueAt,
    dueAt,
    '❌ 待接线：任务存储不支持 dueAt 字段——契约要求 store.tasks.update(id, { dueAt }) 在 json 与 sqlite 双后端' +
      '持久化并可由 get/list 回读（有限数字 epoch ms 或 null）。当前 update 返回 ' + preview(updated) +
      '，回读行=' + preview(row),
  );
}

function setStatus(taskId, status) {
  const updated = store.tasks.update(taskId, { status });
  assert.equal(updated.ok, true, '夹具：任务状态更新失败 ' + taskId + ' ' + preview(updated));
  const row = store.tasks.get(taskId);
  assert.equal(row && row.status, status, '夹具：任务状态未生效 ' + taskId + '，回读=' + preview(row));
}

function seedFact(actor, { text, scope = 'theme', theme = 'work', decay = null, type = 'fact', clock = NOW }) {
  const memoryStore = createMemoryStore({ filePath: MEMORY_PATH, now: () => clock });
  const saved = memoryStore.save(actor, { text, scope, theme, decay, type });
  assert.equal(saved.ok, true, '夹具：记忆保存失败 ' + actor + ' ' + preview(saved));
  return saved.fact;
}

function seedSuppression({ id, actor, scope, taskId = null, topic = null, reason = 'DSH 反例：用户禁提' }) {
  const suppressionStore = createSuppressionStore({ now: () => NOW });
  const input = { id, actor, scope, reason };
  if (scope === 'task') input.taskId = taskId;
  if (scope === 'theme') input.topic = topic;
  const created = suppressionStore.create(input);
  assert.equal(created.ok, true, '夹具：屏蔽规则创建失败 ' + id + ' ' + preview(created));
  return created.rule;
}

function revokeSuppression(actor, id) {
  const suppressionStore = createSuppressionStore({ now: () => NOW });
  const revoked = suppressionStore.revoke(actor, id);
  assert.equal(revoked.ok, true, '夹具：屏蔽规则撤回失败 ' + id + ' ' + preview(revoked));
}

function bumpDelivered(actor, count) {
  const seeded = bumpDayState({
    actor,
    now: NOW,
    field: 'deliveredToday',
    value: { count, at: iso(NOW - 10 * MINUTE) },
  });
  assert.equal(seeded.ok, true, '夹具：写入当日已推数量失败 ' + preview(seeded));
  assert.equal(seeded.dayKey, localDayKey(NOW), '夹具：日键必须是评估当日');
}

// =====================================================================================
// 0) 契约存在性
// =====================================================================================
test('T-post-0｜契约存在性：模块可加载且导出 evaluateProactive / PROACTIVE_DAILY_CAP / PROACTIVE_KINDS', async () => {
  const mod = await proactiveApi();
  assert.equal(typeof mod.evaluateProactive, 'function', 'evaluateProactive 必须导出为函数；来源=' + String(proactiveSource));
  assert.ok(
    MODULE_CANDIDATES.includes(proactiveSource),
    '模块必须位于冻结候选路径之一：' + MODULE_CANDIDATES.join(' / ') + '；实际来源=' + String(proactiveSource),
  );
  assert.equal(mod.PROACTIVE_DAILY_CAP, 5, 'PROACTIVE_DAILY_CAP 必须为 5（与 G8/automation 同日上限口径）');
  assert.deepEqual(mod.PROACTIVE_KINDS, KINDS, 'PROACTIVE_KINDS 必须冻结为 reminder|proposal|nudge 三值');
  assert.ok(Object.isFrozen(mod.PROACTIVE_KINDS), 'PROACTIVE_KINDS 必须 Object.freeze');
});

// =====================================================================================
// b) 无触发条件 → items 空（本组必须最先注册：空集断言依赖此刻尚无窗口内触发夹具；
//    demo 单 owner 模式下任务全局可见，其它组 seeded 的到期/卡住任务会污染空集断言）
// =====================================================================================
test('T-post-b｜无触发条件 → items 空（不编造「主动说话」），quota 形状仍合法', async () => {
  await proactiveApi();
  const actor = 'ds-post-idle';
  createTask('task-post-idle', '无到期无卡住的任务');
  seedFact(actor, { text: '三天前落下的重要旧记忆', theme: 'work', decay: null, clock: NOW - 3 * DAY });
  seedFact(actor, { text: '刚落下的衰减弱记忆', theme: 'work', decay: Math.log(2), clock: NOW });

  const result = assertEvalOk(await callEval({ actor, now: NOW }), '无触发评估');
  assert.deepEqual(result.items, [], '无触发条件必须返回 items:[]（不得编造主动说话），实际=' + preview(result.items));
  assert.equal(result.quota.used, 0, '无当日投递记录 → quota.used 必须为 0');
});

// =====================================================================================
// a) 到期任务 → proposal / reminder / 窗口外不触发
// =====================================================================================
test('T-post-a｜到期任务触发：临近窗口 → proposal（非空 text+taskId）；到点窗口 → reminder；窗口外不触发', async () => {
  await proactiveApi();
  const actor = 'ds-post-due-a';
  createTask('task-post-due', '到期夹具任务');
  setDue('task-post-due', NOW + 30 * MINUTE);

  const result = assertEvalOk(await callEval({ actor, now: NOW }), '到期任务评估');
  const dueItems = byTask(result.items, 'task-post-due');
  assert.equal(dueItems.length, 1, '临近窗口（提前 30 分钟）必须恰产出 1 条该任务候选，实际=' + preview(dueItems));
  const item = dueItems[0];
  assert.equal(item.kind, 'proposal', '临近窗口 kind 冻结为 proposal，实际=' + preview(item.kind));
  assert.ok(item.text.includes('task-post-due'), 'proposal 文本必须点名任务 id（说得具体），实际=' + preview(item.text));
  assert.equal(item.suppressed, false, '无抑制时不得 suppressed，实际=' + preview(item.suppressed));
  assert.equal(result.quota.used, 0, 'quota.used 应为 0，实际=' + preview(result.quota));

  // 确定性：同 actor 同 now 两次调用 → 条目语义一致（id 允许重生成）
  const again = assertEvalOk(await callEval({ actor, now: NOW }), '重复评估');
  assert.deepEqual(
    signatureOf(again.items.filter((i) => i.taskId === 'task-post-due')),
    signatureOf(dueItems),
    '同一 actor 同一 now 必须确定性（kind/text/suppressed 序列一致）',
  );

  // 到点窗口（过期 5 分钟）→ reminder
  createTask('task-post-due-remind', '到点提醒夹具任务');
  setDue('task-post-due-remind', NOW - 5 * MINUTE);
  const remind = assertEvalOk(await callEval({ actor, now: NOW }), '到点评估');
  const remindItems = byTask(remind.items, 'task-post-due-remind');
  assert.equal(remindItems.length, 1, '到点窗口必须恰产出 1 条，实际=' + preview(remindItems));
  assert.equal(remindItems[0].kind, 'reminder', '到点窗口 kind 冻结为 reminder，实际=' + preview(remindItems[0].kind));
  assert.ok(remindItems[0].text.includes('task-post-due-remind'), 'reminder 文本必须点名任务 id');

  // 窗口外：提前 90 分钟 / 过期 90 分钟 → 该任务不产出
  createTask('task-post-due-early', '提前太多任务');
  setDue('task-post-due-early', NOW + 90 * MINUTE);
  createTask('task-post-due-late', '过期太久任务');
  setDue('task-post-due-late', NOW - 90 * MINUTE);
  const out = assertEvalOk(await callEval({ actor, now: NOW }), '窗口外评估');
  assert.deepEqual(
    byTask(out.items, 'task-post-due-early'),
    [],
    '提前 90 分钟不得触发（窗口 [dueAt-60m, dueAt+60m] 外），实际=' + preview(byTask(out.items, 'task-post-due-early')),
  );
  assert.deepEqual(
    byTask(out.items, 'task-post-due-late'),
    [],
    '过期 90 分钟不得触发，实际=' + preview(byTask(out.items, 'task-post-due-late')),
  );
});

// =====================================================================================
// b2) 重要记忆新落 → nudge
// =====================================================================================
test('T-post-b2｜重要记忆新落（decay=null + 24h 内）→ nudge；陈旧/衰减/禁忌记忆不触发', async () => {
  await proactiveApi();
  const actor = 'ds-post-mem-a';
  const fact = seedFact(actor, { text: '重要发现：竞品下周发布新版本', theme: 'work', decay: null, clock: NOW });
  const result = assertEvalOk(await callEval({ actor, now: NOW }), '重要记忆评估');
  const nudges = result.items.filter((n) => n.kind === 'nudge' && n.text.includes(fact.factId));
  assert.equal(nudges.length, 1, '重要新记忆必须恰产出 1 条 nudge，实际=' + preview(nudges));
  assert.equal(nudges[0].suppressed, false, '无抑制时不得 suppressed');
  assert.equal(nudges[0].taskId, undefined, '无任务关联的记忆 nudge 不得编造 taskId');
  assert.ok(nudges[0].text.includes(fact.factId), 'nudge 文本必须点名事实 id');

  const oldFact = seedFact('ds-post-mem-old', { text: '三天前的旧记忆', theme: 'work', decay: null, clock: NOW - 3 * DAY });
  const oldResult = assertEvalOk(await callEval({ actor: 'ds-post-mem-old', now: NOW }), '陈旧记忆评估');
  assert.deepEqual(
    oldResult.items.filter((n) => n.text.includes(oldFact.factId)),
    [],
    '24 小时外落下的记忆不得触发 nudge，实际=' + preview(oldResult.items),
  );

  const weakFact = seedFact('ds-post-mem-weak', { text: '刚落下的衰减弱记忆', theme: 'work', decay: Math.log(2), clock: NOW });
  const weakResult = assertEvalOk(await callEval({ actor: 'ds-post-mem-weak', now: NOW }), '弱记忆评估');
  assert.deepEqual(
    weakResult.items.filter((n) => n.text.includes(weakFact.factId)),
    [],
    '衰减记忆（decay≠null）不得算重要，实际=' + preview(weakResult.items),
  );

  const tabooFact = seedFact('ds-post-mem-taboo', { text: '禁忌边界记忆', theme: 'work', decay: null, type: 'taboo', clock: NOW });
  const tabooResult = assertEvalOk(await callEval({ actor: 'ds-post-mem-taboo', now: NOW }), '禁忌记忆评估');
  assert.deepEqual(
    tabooResult.items.filter((n) => n.text.includes(tabooFact.factId)),
    [],
    '禁忌记忆（type=taboo）不得主动说，实际=' + preview(tabooResult.items),
  );
});

// =====================================================================================
// b3) 状态卡住 → nudge
// =====================================================================================
test('T-post-b3｜状态卡住任务 → nudge（带 taskId）；running 任务不触发', async () => {
  await proactiveApi();
  createTask('task-post-stuck', '卡住夹具任务');
  setStatus('task-post-stuck', 'stuck');
  createTask('task-post-running', '运行中夹具任务', 'running');

  const result = assertEvalOk(await callEval({ actor: 'ds-post-stuck-a', now: NOW }), '卡住任务评估');
  const stuckItems = byTask(result.items, 'task-post-stuck');
  assert.equal(stuckItems.length, 1, '卡住任务必须恰产出 1 条候选，实际=' + preview(stuckItems));
  assert.equal(stuckItems[0].kind, 'nudge', '卡住任务 kind 冻结为 nudge，实际=' + preview(stuckItems[0].kind));
  assert.ok(stuckItems[0].text.includes('task-post-stuck'), 'nudge 文本必须点名任务 id');
  assert.equal(stuckItems[0].suppressed, false, '无抑制时不得 suppressed');
  assert.deepEqual(
    byTask(result.items, 'task-post-running'),
    [],
    'running 任务不是卡住，不得触发，实际=' + preview(byTask(result.items, 'task-post-running')),
  );
});

// =====================================================================================
// c) brake/suppression 抑制 → suppressed:true + reasonCode（不得主动发起）；撤回后恢复
// =====================================================================================
test("T-post-c｜被 brake/suppression 抑制 → suppressed:true + reasonCode:'suppressed'；撤回后恢复", async () => {
  await proactiveApi();
  const actor = 'ds-post-hold';
  createTask('task-post-hold', '被禁提的到期任务');
  setDue('task-post-hold', NOW + 20 * MINUTE);
  seedSuppression({ id: 'sup-hold', actor, scope: 'task', taskId: 'task-post-hold', reason: '用户禁提该任务' });

  const result = assertEvalOk(await callEval({ actor, now: NOW }), '抑制评估');
  const held = byTask(result.items, 'task-post-hold');
  assert.equal(held.length, 1, '被抑制的到期任务仍应在 items 中可查（不静默丢），实际=' + preview(held));
  assert.equal(held[0].suppressed, true, '被 brake/suppression 抑制必须 suppressed:true，实际=' + preview(held[0]));
  assert.equal(held[0].reasonCode, 'suppressed', "reasonCode 冻结为 'suppressed'，实际=" + preview(held[0].reasonCode));
  assert.deepEqual(held.filter((n) => !n.suppressed), [], '被抑制候选不得投递（不得主动发起）');

  revokeSuppression(actor, 'sup-hold');
  const after = assertEvalOk(await callEval({ actor, now: NOW }), '撤回后评估');
  const revived = byTask(after.items, 'task-post-hold');
  assert.equal(revived.length, 1, '撤回后候选仍在，实际=' + preview(revived));
  assert.equal(revived[0].suppressed, false, '撤回屏蔽规则后必须恢复可投递，实际=' + preview(revived[0]));

  // 主题级屏蔽：重要新记忆落在被禁主题 → nudge 同样被抑制
  const themeActor = 'ds-post-hold-theme';
  const fact = seedFact(themeActor, { text: '旧项目又有新动向', theme: 'oldproject', decay: null, clock: NOW });
  seedSuppression({ id: 'sup-hold-theme', actor: themeActor, scope: 'theme', topic: 'oldproject', reason: '该主题禁提' });
  const themeResult = assertEvalOk(await callEval({ actor: themeActor, now: NOW }), '主题抑制评估');
  const themeNudges = themeResult.items.filter((n) => n.kind === 'nudge' && n.text.includes(fact.factId));
  assert.equal(themeNudges.length, 1, '被禁主题的记忆 nudge 仍可查，实际=' + preview(themeNudges));
  assert.equal(themeNudges[0].suppressed, true, '被禁主题 nudge 必须 suppressed:true');
  assert.equal(themeNudges[0].reasonCode, 'suppressed', "reasonCode 冻结为 'suppressed'");
});

// =====================================================================================
// d) 日上限防轰炸 → 显式 quota_exceeded（不静默、不再产出可投递项）；cap-1 边界仍放行
// =====================================================================================
test("T-post-d｜日上限防轰炸：used>=cap → 全部候选 suppressed:true + reasonCode:'quota_exceeded'；cap-1 边界仍放行", async () => {
  await proactiveApi();
  const actor = 'ds-post-quota';
  createTask('task-post-quota', '日上限夹具到期任务');
  setDue('task-post-quota', NOW + 15 * MINUTE);
  bumpDelivered(actor, 5);

  const result = assertEvalOk(await callEval({ actor, now: NOW }), '超限评估');
  assert.equal(result.quota.used, 5, 'quota.used 必须回读当日已推 5，实际=' + preview(result.quota));
  assert.ok(result.items.length >= 1, '到期任务仍在 items 中可查（显式 quota，不静默丢），实际=' + preview(result.items));
  for (const item of result.items) {
    assert.equal(item.suppressed, true, '日上限超限 → 全部候选 suppressed:true（不再产出可投递项），实际=' + preview(item));
    assert.equal(item.reasonCode, 'quota_exceeded', "日上限 reasonCode 冻结为 'quota_exceeded'，实际=" + preview(item.reasonCode));
  }
  const after = readDayState({ actor, dayKey: localDayKey(NOW), fields: ['deliveredToday'] });
  assert.equal(
    after.values?.deliveredToday?.count,
    5,
    'evaluateProactive 是纯判断：不得自行 bump 当日计数，实际=' + preview(after.values),
  );

  // 边界：cap-1 仍放行
  const edgeActor = 'ds-post-quota-edge';
  createTask('task-post-quota-edge', '边界夹具到期任务');
  setDue('task-post-quota-edge', NOW + 15 * MINUTE);
  bumpDelivered(edgeActor, 4);
  const edge = assertEvalOk(await callEval({ actor: edgeActor, now: NOW }), '边界评估');
  assert.equal(edge.quota.used, 4, 'quota.used 应为 4，实际=' + preview(edge.quota));
  const edgeItems = byTask(edge.items, 'task-post-quota-edge');
  assert.equal(edgeItems.length, 1, 'cap-1 边界必须仍产出，实际=' + preview(edgeItems));
  assert.equal(edgeItems[0].suppressed, false, 'cap-1 边界不得误拦，实际=' + preview(edgeItems[0]));
});

// =====================================================================================
// e) 显式失败：非法 actor / 非法 now
// =====================================================================================
test('T-post-e｜显式失败：非法 actor / 非法 now → proactive.invalid_actor / proactive.invalid_input，不抛异常', async () => {
  await proactiveApi();
  const cases = [
    { label: 'actor 空串', args: { actor: '', now: NOW }, code: 'proactive.invalid_actor' },
    { label: 'actor 空白串', args: { actor: '   ', now: NOW }, code: 'proactive.invalid_actor' },
    { label: '缺失 actor', args: { now: NOW }, code: 'proactive.invalid_actor' },
    { label: 'now NaN', args: { actor: 'ds-post-err', now: NaN }, code: 'proactive.invalid_input' },
    { label: '缺失 now', args: { actor: 'ds-post-err' }, code: 'proactive.invalid_input' },
    { label: 'now 字符串', args: { actor: 'ds-post-err', now: '2026-12-01T12:00:00Z' }, code: 'proactive.invalid_input' },
  ];
  for (const item of cases) {
    const result = await callEval(item.args);
    assert.ok(
      result && typeof result === 'object' && !Array.isArray(result),
      item.label + '：必须返回结果对象，实际=' + preview(result),
    );
    assert.equal(result.ok, false, item.label + '：必须显式 ok:false，实际=' + preview(result));
    assert.equal(result.code, item.code, item.label + '：code 应为 ' + item.code + '，实际=' + preview(result.code));
    assert.equal(typeof result.message, 'string', item.label + '：message 必须是字符串');
    assert.ok(result.message.trim().length > 0, item.label + '：message 必须非空可读');
    assert.equal(result.items, undefined, item.label + '：失败不得带 items');
    assert.equal(result.quota, undefined, item.label + '：失败不得带 quota');
  }
});

// =====================================================================================
// f) 回归护栏（应恒绿）：既有模块语义不变
// =====================================================================================
test('T-post-f｜回归护栏（应恒绿）：proactiveScheduler 快照 / pushService.screenEntry / suppression.checkSuppression 语义不变', () => {
  const snap = buildProactiveSnapshot({
    tasks: [
      { id: 't-f-muted', state: 'muted', topicKey: 'x' },
      { id: 't-f-shield', state: 'pending', topicKey: '旧项目' },
      { id: 't-f-ok', state: 'pending', topicKey: '工作' },
    ],
    quotaCounts: [{ key: '工作', topic: '工作', timesAsked: 2, phase: 'accommodate' }],
    suppressions: ['旧项目'],
    now: NOW,
  });
  assert.equal(snap.object, 'proactiveSnapshot', '既有快照 object 口径不变');
  assert.deepEqual(
    snap.pushQueue.map((entry) => entry.taskId),
    ['t-f-ok'],
    'muted 永不调度 / 屏蔽主题转 suppressed 的既有口径不变',
  );
  assert.deepEqual(
    snap.suppressed.map((entry) => entry.taskId),
    ['t-f-shield'],
    '被屏蔽条目必须进 suppressed（可查可改，不静默丢）',
  );
  assert.equal(snap.questionQueue.length, 1, '配额问询队列口径不变');
  assert.equal(snap.tick.pending, 2, 'tick.pending = pushQueue + questionQueue 口径不变');

  const rule = normalizeRule({ id: 'r-f', scope: 'theme', topic: '旧项目', reason: '用户禁提' }, { actor: 'u-f', now: NOW });
  assert.ok(rule.ok, 'normalizeRule 前置条件，实际=' + preview(rule));
  const supp = checkSuppression([rule.rule], { taskId: 't-f', theme: '旧项目' }, { now: NOW });
  assert.equal(supp.blocked, true, 'checkSuppression 命中口径不变');
  assert.equal(supp.revocable && supp.revocable.kind, 'suppression', '撤回入口口径不变');

  const blocked = screenEntry({ entry: { taskId: 't-f', topicKey: '旧项目' }, rules: [rule.rule], scene: 'work', hour: 12, now: NOW });
  assert.equal(blocked.blocked, true, 'screenEntry 屏蔽拦截口径不变');
  assert.equal(blocked.code, 'suppressed', 'screenEntry 拦截 code 口径不变');
  assert.equal(blocked.hold, true, 'screenEntry 拦截 hold 口径不变');
  const eligible = screenEntry({ entry: { taskId: 't-g', topicKey: '工作' }, rules: [], scene: 'work', hour: 10, now: NOW });
  assert.equal(eligible.blocked, false, 'screenEntry 放行口径不变');
  assert.equal(eligible.code, 'eligible', 'screenEntry 放行 code 口径不变');
  assert.equal(eligible.hold, false, 'screenEntry 放行 hold 口径不变');
});
