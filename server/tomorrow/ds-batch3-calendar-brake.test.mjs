// ds-batch3-calendar-brake.test.mjs —— 批次 3 反例（TDD 红灯）：T3.4 日历＝判断产物 + T3.5 刹车四要素
// 基线：2787d13（全量 1493 绿；批次 1/2 的 12 组冻结反例全绿）。本文件只冻结验收口径，不改产品代码、不改 package.json。
// 用途：TDD 红灯——当前应「部分红」（日历存储/时间分桶已半实现；从信息/事件推导 inferred 条目、
//       以及 hold 的刹车四要素（规则编号/具体理由/「该告诉我」入口/可协商）均未接线）；
//       Codex 按本文件头契约接线后，同一命令应全绿。红的原因必须是断言失败（缺功能），不得是夹具/语法错误。
//
// 【目标行为 T3.4（Today M-21 · 日历＝判断产物）】
//   日历条目不是外部同步的固定数据：它从信息/事件推导出来，必须带 inferred（判断产物标记）与
//   derivedFrom（来源事件 id）。无来源的事件不得生成 inferred 日程（不得编造来源）。
//
// 【冻结契约 T3.4（Codex 按此接线）】
//  1) server/tomorrow/calendarRelation.js 新增导出 deriveCalendarEntries({ events } = {})：
//     · events = 归一化信息/事件数组；每条形如 { id, title, startAt }
//         id       非空字符串（来源事件 id，derivedFrom 的唯一来源）
//         title    非空字符串
//         startAt  可被 Date.parse 解析的 ISO 时间字符串
//     · 返回 { ok:true, entries:[...] }（测试亦接受纯数组，语义同 entries）。
//       events 非数组 → { ok:false, code:'invalid_input', message:<非空> }（fail-closed，不抛错）。
//     · entries 每条 = { id, title, startAt, inferred:true, derivedFrom:[来源事件 id] }
//         - inferred === true；derivedFrom 恰好一个元素且等于来源事件 id
//         - title 与输入一致；startAt 与输入同一时刻（Date.parse 相等）
//         - id 非空；必须由来源事件 id 确定性派生（同一事件重复推导 id 相同、不同事件 id 不同；
//           禁止 randomUUID 每调一次变一个）
//         - 输出顺序与输入合法事件顺序一致
//     · 跳过（不生成条目、不编造来源、不抛错）：非对象条目；id 缺失/空串/纯空白；
//       title 缺失/非字符串/空白；startAt 缺失/不可解析。
//     · 纯函数：不读写存储、不联网、不改写输入。
//  2) calendarStore.create 支持 inferred 条目：入参增加可选 inferred（boolean）与 derivedFrom（string[]）——
//     · inferred === true：derivedFrom 必须是非空数组且每个元素是非空字符串；否则
//       { ok:false, code:'invalid_input', message }，不得落库（无来源的推断条目一律拒绝）。
//     · 成功条目：entry.inferred === true；entry.derivedFrom 与输入数组逐项一致（含顺序）；
//       JSON 持久化后 list/get 读回不变。
//     · 非 inferred（缺省/false）：entry.inferred === false；entry.derivedFrom 归一为 []
//       （手工条目不冒充推断产物）。
//     · inferred 非布尔（'true'/1/null 等）→ invalid_input（不接受伪布尔）。
//       既有字段/校验/requestId 幂等语义不变。
//  3) calendarRelation.bucketGroupOf 读口标记：items 每条增加
//     · inferred: boolean（缺省 false）
//     · derivedFrom: string[]（缺省 []）
//     推断条目在正确桶中出现，且 inferred/derivedFrom 原样可见（判断产物带来源，不是外部同步固定数据）。
//
// 【目标行为 T3.5（Today O14 完整语义 · 刹车四要素）】
//   hold（拒绝/沉默）时必须四要素齐全：
//     ① 规则编号（brake-NN，如 brake-03）② 具体理由（不是套话/不是 code 回声）
//     ③「这条其实该告诉我」反馈入口（可被用户纠正）④ 可协商（沉默不是终态，记录可后续重评）
//
// 【冻结契约 T3.5（Codex 按此接线）】
//  1) 新文件 server/tomorrow/brake.js（ESM，测试动态 import）导出：
//     · BRAKE_RULES：冻结数组（≥5 条），每条 { ruleId, code, label }：
//         ruleId 非空、唯一、形如 /^brake-\d{2}$/；code/label 非空字符串。
//         必须覆盖现有 hold 原因码 user_muted / suppressed / exec_failed / user_deferred / not_now /
//         user_dismiss / user_not_interested（后两者可共用一条规则）；不同原因落到不同 ruleId。
//     · brakeRuleForCode(code)：命中规则对象；未登记 → null（兜底由 brakeRecordOf 负责）。
//     · brakeRecordOf({ taskId, gate }) →
//         gate 非对象或 gate.hold !== true → null（不需要刹车记录）；
//         否则 { object:'brake', taskId, hold:true, code:gate.code, brakeRuleId, reason, negotiable:true }
//           - brakeRuleId 合法 /^brake-\d{2}$/；未知 code 也必须有兜底 ruleId
//             （绝不空/undefined，不得裸 hold）
//           - reason 非空且 ≥4 字；不等于 code/ruleId/label；gate.reason 非空时必须包含其原文
//             （具体理由不得被套话覆盖）
//           - negotiable === true
//     · createBrakeStore({ filePath = <env TOMORROW_BRAKE_PATH || STORE_DATA_DIR/brake.json>,
//                          now = Date.now } = {})：
//         evaluate({ actor, taskId, gate }) → null | 记录：
//             未 override → 同 brakeRecordOf（hold:true + 四要素）；
//             该 actor+taskId 已「该告诉我」→ { ...记录, hold:false, overridden:true }
//             （放行/升级；记录仍保留四要素，可后续重评）
//         acceptManualOverride({ taskId, actor }) →
//             { ok:true, override:{ taskId, actor, acceptedAt }, record:{ hold:false, overridden:true, ... } }；
//             重复调用幂等 ok:true；缺 taskId/actor → { ok:false, code 含 invalid_input, message 非空 }
//         listOverrides({ actor }) → [{ taskId, actor, acceptedAt }]
//             （acceptedAt 为 ISO 字符串；按 actor 隔离）
//         持久化：同一 filePath 新建 store 实例仍读到 override（JSON 域；损坏 fail-closed 不静默清空）。
//     · acceptManualOverride({ taskId, actor })：顶层便捷入口（默认 store，路径同 createBrakeStore 默认），
//       语义同上（与默认路径的 createBrakeStore() 互通）。
//  2) 生产者接线（必须：hold 时必须带四要素）：
//     · server/tomorrow/pushService.js 的 screenEntry 返回 hold:true 时（suppressed / not_now）必须额外携带
//       brakeRuleId（合法 brake-NN，且属于 BRAKE_RULES）与 negotiable:true；
//       reason 保留原有具体内容（含屏蔽原因）。
//     · server/tomorrow/judge/decide.js 的 notificationHoldForTask 返回 hold:true 时
//       （muted/suppressed/exec_failed/dismiss/not_interested/deferred）同样必须携带
//       brakeRuleId（合法 brake-NN，属于 BRAKE_RULES；不同原因不同编号）与 negotiable:true；
//       reason 保留原有具体内容。
//     · 非 hold（hold:false / 返回 null）不要求四要素，既有放行语义不得改变。
//
// 【反例断言（≥5；本文件冻结 T3.4 a–d + T3.5 c/c2/d/e/f + g1/g2 两组回归护栏，共 11 组）】
//   T3.4-a 从信息/事件推导日程：inferred=true、derivedFrom 指回来源事件 id、字段不编造、id 确定性
//          （现在红：缺 deriveCalendarEntries）
//   T3.4-b 无来源/无时间锚/无标题事件不生成 inferred 条目；events 非数组显式 invalid_input（现在红）
//   T3.4-c calendarStore 持久化 inferred/derivedFrom：无来源的 inferred 必须拒绝；手工条目不冒充推断（现在红）
//   T3.4-d 读口 bucketGroupOf 条目携带 inferred/derivedFrom；手工条目 false/[]（现在红）
//   T3.5-c 真实 hold（screenEntry 屏蔽命中）带 brakeRuleId + 具体 reason + negotiable=true（现在红）
//   T3.5-c2 主判断链 hold（notificationHoldForTask：muted/deferred）带四要素，不同原因不同编号（现在红）
//   T3.5-d brakeRecordOf 覆盖全部已知 hold 原因码、negotiable=true、未知 code 有兜底编号、非 hold 不产记录（现在红）
//   T3.5-e 「该告诉我」入口 acceptManualOverride：把沉默项改为放行/升级、可查、actor 隔离、持久化、幂等（现在红）
//   T3.5-f 规则表冻结：BRAKE_RULES 编号唯一/格式 brake-NN/覆盖现有原因码（现在红）
//   g1 回归护栏（现在应绿）：既有手工日历 CRUD + 时间分桶语义不被接线改变
//   g2 回归护栏（现在应绿）：既有 hold/放行语义（screenEntry / notificationHoldForTask）不被接线改变
//
// 【预期红绿分布（基线 2787d13，接线前）】9 红 + 2 绿（g1/g2）；Codex 接线后应 11/11 绿。
// 本文件不启服务、不联网、不写仓库 data/（临时目录 + 冻结时钟）。
// 运行（仓库根）：node --test server/tomorrow/ds-batch3-calendar-brake.test.mjs
// 接绿要求（Codex）：实现上述契约后把本文件挂进 package.json 的 test:p5 列表
//   （本文件不改 package.json，按批次约定由接线方挂载）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const REL_CALENDAR_RELATION = 'server/tomorrow/calendarRelation.js';
const REL_CALENDAR_STORE = 'server/tomorrow/calendarStore.js';
const REL_BRAKE = 'server/tomorrow/brake.js';
const REL_PUSH_SERVICE = 'server/tomorrow/pushService.js';
const REL_DECIDE = 'server/tomorrow/judge/decide.js';
const REL_FEEDBACK = 'server/tomorrow/feedback.js';

// 冻结时钟：判断/推导/override 全部显式吃 now 或冻结值，不读墙钟（避免运行环境漂移）。
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = new Date(2026, 11, 1, 12, 0, 0).getTime(); // 2026-12-01 12:00 本地
const iso = (ms) => new Date(ms).toISOString();

// ---- 隔离环境：必须在动态 import 产品模块之前设置（存储路径可能在模块加载期/调用期读环境）----
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-b3-cal-brake-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.TOMORROW_CALENDAR_PATH = path.join(dir, 'calendar.json');
process.env.TOMORROW_BRAKE_PATH = path.join(dir, 'brake.json');
process.env.TOMORROW_SUPPRESSION_PATH = path.join(dir, 'suppression.json');
process.env.TOMORROW_WAKE_PATH = path.join(dir, 'judge-wake.json');
process.env.P5_SESSION_SECRET = 'ds-b3-calendar-brake-secret';
process.env.TOMORROW_DEMO_SESSION = '1';
process.env.TOMORROW_AUTHN_ENABLED = '0'; // demo/owner 边界（非账号模式）
process.env.SCHEDULER_ENABLED = '0';
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });
// sqlite 迁移/fixtures 目录按 process.cwd() 解析：统一从仓库根执行（本文件不依赖 sqlite，仅保持夹具一致）
if (process.cwd() !== ROOT) process.chdir(ROOT);

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch (_) { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
});

const preview = (value) => {
  try {
    const text = JSON.stringify(value);
    if (text === undefined) return String(value);
    return text.length > 300 ? text.slice(0, 300) + '…' : text;
  } catch (_) {
    return String(value);
  }
};

// ---------------- 模块装载（惰性）：模块缺失时给出「待接线」人话，而不是文件级崩溃 ----------------
const moduleCache = new Map();
async function loadModule(rel) {
  if (moduleCache.has(rel)) return moduleCache.get(rel);
  const abs = path.join(ROOT, rel);
  assert.ok(fs.existsSync(abs),
    '❌ 待接线：' + rel + ' 不存在 —— 功能未实现（契约见本文件头注释）。' +
    '当前状态应「红」= 缺功能，不是夹具/语法错误。');
  let mod;
  try {
    mod = await import(pathToFileURL(abs).href);
  } catch (error) {
    assert.fail('❌ 待接线：' + rel + ' 存在但加载失败：' + String((error && error.message) || error));
  }
  moduleCache.set(rel, mod);
  return mod;
}

function requireExports(mod, rel, names) {
  const missing = names.filter((name) => mod[name] === undefined);
  assert.deepEqual(missing, [],
    '❌ 待接线：' + rel + ' 缺少导出 ' + missing.join('/') +
    '（契约见本文件头；当前导出=' + JSON.stringify(Object.keys(mod)) + '）');
}

// 推导返回值宽容：{ok:true, entries:[...]} 或纯数组（语义同 entries；便于接线方二选一）。
function entriesOf(result, where) {
  if (Array.isArray(result)) return result;
  assert.ok(result && typeof result === 'object',
    where + ' 必须返回数组或 {ok:true, entries}，实际=' + preview(result));
  assert.equal(result.ok, true, where + ' 应成功返回 ok:true，实际=' + preview(result));
  assert.ok(Array.isArray(result.entries), where + ' 的 entries 必须是数组，实际=' + preview(result.entries));
  return result.entries;
}

// 冻结的四要素断言（①规则编号 ②具体理由 ④可协商；③由 T3.5-e 的 acceptManualOverride 入口覆盖）。
function assertBrakeFields(record, where, brake) {
  const at = where ? '（' + where + '）' : '';
  assert.ok(record && typeof record === 'object', 'hold 结果必须是对象' + at + '，实际=' + preview(record));
  assert.equal(record.hold, true, '前提：' + (where || '该 hold 结果') + ' 应 hold:true');
  assert.equal(typeof record.brakeRuleId, 'string',
    '❌ 待接线：hold 结果缺 brakeRuleId（刹车规则编号，如 brake-03）' + at +
    '，实际=' + preview(record.brakeRuleId));
  assert.match(record.brakeRuleId, /^brake-\d{2}$/,
    'brakeRuleId 必须形如 brake-NN' + at + '，实际=' + preview(record.brakeRuleId));
  assert.equal(typeof record.reason, 'string', 'hold 必须带 reason（具体理由）' + at);
  assert.ok(record.reason.trim().length >= 4, 'hold 的 reason 必须具体（非空/非套话）' + at +
    '，实际=' + preview(record.reason));
  assert.notEqual(record.reason.trim(), String(record.code || ''),
    'reason 不得只是 code 回声' + at + '，实际=' + preview(record.reason));
  assert.equal(record.negotiable, true,
    '❌ 待接线：hold 结果必须 negotiable:true（沉默不是终态，记录可后续重评）' + at +
    '，实际=' + preview(record.negotiable));
  if (brake) {
    const ruleIds = (brake.BRAKE_RULES || []).map((rule) => rule && rule.ruleId);
    assert.ok(ruleIds.includes(record.brakeRuleId),
      'brakeRuleId 必须来自 brake.js 的 BRAKE_RULES 规则表（不得临时编号）' + at +
      '，实际=' + preview(record.brakeRuleId));
  }
}

// ==========================================================================================
// T3.4 日历＝判断产物
// ==========================================================================================

// T3.4-a 从信息/事件推导日程条目（现在红：calendarRelation.js 无 deriveCalendarEntries）
test('T3.4-a 从信息/事件推导出日程条目：inferred=true + derivedFrom 有来源 + id 确定性', async () => {
  const rel = await loadModule(REL_CALENDAR_RELATION);
  assert.equal(typeof rel.deriveCalendarEntries, 'function',
    '❌ 待接线：' + REL_CALENDAR_RELATION + ' 未导出 deriveCalendarEntries({events}) —— ' +
    '日历条目必须能从信息/事件推导（判断产物），不能只是外部同步的固定数据');

  const events = [
    { id: 'evt-1001', title: '和王总确认合作方案', startAt: iso(NOW + DAY) },
    { id: 'evt-1002', title: '妈妈复查', startAt: iso(NOW + 2 * DAY) },
  ];
  const first = entriesOf(await rel.deriveCalendarEntries({ events }), 'deriveCalendarEntries');
  assert.equal(first.length, 2, '两条合法事件应各推导出一条日程，实际=' + preview(first));

  for (const entry of first) {
    assert.ok(entry && typeof entry === 'object', '推导条目必须是对象，实际=' + preview(entry));
    assert.equal(entry.inferred, true, '❌ 待接线：推导条目必须带 inferred:true（判断产物标记）');
    assert.ok(Array.isArray(entry.derivedFrom) && entry.derivedFrom.length === 1,
      'derivedFrom 必须恰好一个来源事件 id，实际=' + preview(entry.derivedFrom));
    assert.equal(typeof entry.id, 'string', '推导条目必须有 id');
    assert.ok(entry.id.trim().length > 0, '推导条目 id 不得为空');
    assert.equal(typeof entry.title, 'string', '推导条目必须有 title');
    assert.ok(entry.title.trim().length > 0, '推导条目 title 不得为空');
    assert.ok(Number.isFinite(Date.parse(entry.startAt)), '推导条目 startAt 必须可解析，实际=' + preview(entry.startAt));
  }

  assert.deepEqual(first.map((entry) => entry.derivedFrom[0]), ['evt-1001', 'evt-1002'],
    'derivedFrom 必须指回来源事件 id，且顺序与输入合法事件一致');
  // 不编造：内容来自事件
  assert.equal(first[0].title, '和王总确认合作方案', '推导条目 title 应保留事件标题');
  assert.equal(Date.parse(first[0].startAt), NOW + DAY, '推导条目 startAt 应为事件同一时刻');
  // 确定性：同一批事件重复推导 → 同 id（可重复重算，不得每次随机）
  const second = entriesOf(await rel.deriveCalendarEntries({ events }), 'deriveCalendarEntries');
  assert.deepEqual(second.map((entry) => entry.id), first.map((entry) => entry.id),
    '推导条目 id 必须由来源事件确定性派生（不得用 randomUUID 每次生成新 id）');
});

// T3.4-b 无来源事件不得生成 inferred 日程（现在红：函数不存在）
test('T3.4-b 无来源/无时间锚/无标题事件不生成 inferred 条目；events 非数组显式 invalid_input', async () => {
  const rel = await loadModule(REL_CALENDAR_RELATION);
  assert.equal(typeof rel.deriveCalendarEntries, 'function',
    '❌ 待接线：' + REL_CALENDAR_RELATION + ' 未导出 deriveCalendarEntries({events})');

  const events = [
    { title: '没有来源 id 的事件', startAt: iso(NOW + DAY) },       // 无来源
    { id: '', title: '空来源', startAt: iso(NOW + DAY) },           // 空来源
    { id: '   ', title: '空白来源', startAt: iso(NOW + DAY) },      // 纯空白来源
    { id: 'evt-2001', title: '唯一合法来源', startAt: iso(NOW + DAY) }, // 保留
    { id: 'evt-2002', title: '没有时间锚', startAt: 'not-a-date' }, // 无时间锚
    { id: 'evt-2003', title: '缺时间锚' },                          // 缺 startAt
    { id: 'evt-2004', title: '', startAt: iso(NOW + DAY) },         // 无标题
    null, '字符串', 42,                                              // 非法元素
  ];
  const entries = entriesOf(await rel.deriveCalendarEntries({ events }), 'deriveCalendarEntries');
  assert.equal(entries.length, 1,
    '只有同时具备「来源 id + 标题 + 可解析时间锚」的事件才能推导出日程（实际=' + preview(entries) + '）');
  assert.deepEqual(entries[0].derivedFrom, ['evt-2001'], '唯一合法事件的来源 id 必须保留');
  for (const entry of entries) {
    assert.equal(entry.inferred, true, '推导出的条目必须带 inferred:true');
    assert.ok(Array.isArray(entry.derivedFrom) && entry.derivedFrom.length >= 1
      && entry.derivedFrom.every((id) => typeof id === 'string' && id.trim().length > 0),
      '不得生成无来源的 inferred 条目（derivedFrom 必须非空且每个元素来自真实事件 id），实际=' +
      preview(entry.derivedFrom));
  }
  // fail-closed：非法输入不得当成空事件表静默成功
  const bad = await rel.deriveCalendarEntries({ events: 'not-an-array' });
  assert.ok(bad && bad.ok === false, 'events 非数组必须显式失败（不得静默返回空/编造）');
  assert.equal(bad.code, 'invalid_input', 'events 非数组的 code 必须是 invalid_input，实际=' + preview(bad.code));
  assert.ok(typeof bad.message === 'string' && bad.message.trim().length > 0, '失败必须带非空 message');
});

// T3.4-c calendarStore 持久化 inferred/derivedFrom（现在红：create 忽略新字段）
test('T3.4-c calendarStore 持久化 inferred/derivedFrom：无来源的 inferred 必须拒绝，手工条目不冒充推断', async () => {
  const { createCalendarStore } = await loadModule(REL_CALENDAR_STORE);
  requireExports(await loadModule(REL_CALENDAR_STORE), REL_CALENDAR_STORE, ['createCalendarStore']);

  const filePath = path.join(dir, 'calendar-inferred.json');
  const store = createCalendarStore({ filePath, now: () => NOW });

  const derived = store.create({
    actor: 'alice', title: '推导会议', startAt: iso(NOW + DAY), inferred: true, derivedFrom: ['evt-1001'],
  });
  assert.equal(derived.ok, true, '合法的 inferred 条目应创建成功，实际=' + preview(derived));
  assert.equal(derived.entry.inferred, true,
    '❌ 待接线：calendarStore 未持久化 inferred 标记（判断产物必须与外部同步数据可区分）');
  assert.deepEqual(derived.entry.derivedFrom, ['evt-1001'], 'derivedFrom 必须原样持久化（来源事件 id）');

  const readBack = store.get({ actor: 'alice', id: derived.entry.id });
  assert.ok(readBack, '推断条目应能按 id 读回');
  assert.equal(readBack.inferred, true, 'list/get 读回必须保留 inferred:true');
  assert.deepEqual(readBack.derivedFrom, ['evt-1001'], 'list/get 读回必须保留 derivedFrom 来源');

  // 手工条目：inferred:false / derivedFrom:[]（不冒充判断产物）
  const manual = store.create({ actor: 'alice', title: '我手写的日程', startAt: iso(NOW + 2 * DAY) });
  assert.equal(manual.ok, true, '既有手工创建语义不得改变，实际=' + preview(manual));
  assert.equal(manual.entry.inferred, false, '手工条目的 inferred 必须为 false（不得冒充推断产物）');
  assert.deepEqual(manual.entry.derivedFrom, [], '手工条目无来源时 derivedFrom 必须归一为空数组');

  // 无来源的 inferred 一律拒绝（不得落库）
  const badInputs = [
    { title: '无来源推断', startAt: iso(NOW + DAY), inferred: true },
    { title: '空来源推断', startAt: iso(NOW + DAY), inferred: true, derivedFrom: [] },
    { title: '非数组来源', startAt: iso(NOW + DAY), inferred: true, derivedFrom: 'evt-1' },
    { title: '空白来源', startAt: iso(NOW + DAY), inferred: true, derivedFrom: ['  '] },
    { title: '非字符串来源', startAt: iso(NOW + DAY), inferred: true, derivedFrom: [123] },
    { title: 'null 来源', startAt: iso(NOW + DAY), inferred: true, derivedFrom: null },
  ];
  for (const input of badInputs) {
    const result = store.create({ actor: 'alice', ...input });
    assert.equal(result.ok, false,
      '无来源/非法来源的 inferred 条目必须拒绝（不得落库）：' + JSON.stringify(input));
    assert.equal(result.code, 'invalid_input',
      '拒绝 code 必须是 invalid_input：' + JSON.stringify(input) + '，实际=' + preview(result.code));
    assert.ok(typeof result.message === 'string' && result.message.trim().length > 0,
      '拒绝必须带非空 message：' + JSON.stringify(input));
  }
  // inferred 非布尔 → 拒绝（不得把 'true'/1 当推断）
  for (const fakeBool of ['true', 1, {}, null]) {
    const result = store.create({
      actor: 'alice', title: '伪布尔推断', startAt: iso(NOW + DAY), inferred: fakeBool, derivedFrom: ['evt-1'],
    });
    assert.equal(result.ok, false, 'inferred 必须是布尔（不接受 ' + preview(fakeBool) + ' 冒充）');
  }
  // 被拒条目不得落库；actor 隔离不变
  assert.equal(store.list({ actor: 'alice' }).length, 2, '只有 1 条推断 + 1 条手工合法条目落库');
  assert.equal(store.list({ actor: 'bob' }).length, 0, 'actor 隔离不得被推断条目破坏');
});

// T3.4-d 读口标记（现在红：bucketGroupOf 不携带 inferred/derivedFrom）
test('T3.4-d 日历读口标记：bucketGroupOf 条目携带 inferred + derivedFrom，手工条目 false/[]', async () => {
  const { bucketGroupOf } = await loadModule(REL_CALENDAR_RELATION);
  assert.equal(typeof bucketGroupOf, 'function', '前提：既有 bucketGroupOf 存在（日历读口）');

  const entries = [
    {
      id: 'c-inferred-1', actor: 'alice', title: '推导会议', startAt: iso(NOW + DAY),
      endAt: null, allDay: false, inferred: true, derivedFrom: ['evt-1001'], createdAt: iso(NOW),
    },
    {
      id: 'c-manual-1', actor: 'alice', title: '手写日程', startAt: iso(NOW + 2 * DAY),
      endAt: null, allDay: false, createdAt: iso(NOW),
    },
  ];
  const grouped = bucketGroupOf({ entries, now: NOW });
  assert.ok(Array.isArray(grouped.items) && grouped.items.length === 2, '既有读口形状不变（扁平 items）');

  const inferredItem = grouped.items.find((item) => item.id === 'c-inferred-1');
  assert.ok(inferredItem, '推断条目应出现在读口');
  assert.equal(inferredItem.inferred, true,
    '❌ 待接线：读口条目未带 inferred 标记（判断产物与外部同步数据无法区分）');
  assert.deepEqual(inferredItem.derivedFrom, ['evt-1001'],
    '❌ 待接线：读口条目未带 derivedFrom 来源（判断产物必须可溯源）');
  assert.ok(typeof inferredItem.bucket === 'string' && inferredItem.bucket.length > 0,
    '推断条目仍需按时间进入正常分桶，实际=' + preview(inferredItem.bucket));

  const manualItem = grouped.items.find((item) => item.id === 'c-manual-1');
  assert.ok(manualItem, '手工条目应出现在读口');
  assert.equal(manualItem.inferred, false, '手工条目不标记为推断');
  assert.deepEqual(manualItem.derivedFrom, [], '手工条目无来源应为空数组');
  // 既有双字段/桶语义不变（防回归）
  assert.equal(manualItem.when, manualItem.startAt, '既有 when=startAt 双字段不得被接线破坏');
});

// ==========================================================================================
// T3.5 刹车四要素
// ==========================================================================================

// T3.5-c 真实 hold 生产者（screenEntry 屏蔽命中）——现在红：无 brakeRuleId/negotiable
test('T3.5-c 真实 hold（推送门禁 screenEntry）必须带规则编号 + 具体理由 + 可协商', async () => {
  const { screenEntry } = await loadModule(REL_PUSH_SERVICE);
  assert.equal(typeof screenEntry, 'function', '前提：既有 screenEntry 存在（推送前拦截）');

  const rule = {
    id: 'sup-brake-1', actor: 'alice', scope: 'theme', topic: '旧项目',
    reason: '用户禁提旧项目（别再提了）', ttlMs: 7 * DAY,
    createdAt: iso(NOW), expiresAt: iso(NOW + 7 * DAY), revokedAt: null,
  };
  const blocked = screenEntry({
    entry: { taskId: 't-brake-1', topicKey: '旧项目' },
    rules: [rule], scene: 'work', hour: 10, now: NOW,
  });
  assert.equal(blocked.blocked, true, '前提：屏蔽命中应拦截');
  assert.equal(blocked.hold, true, '前提：拦截结果 hold:true');
  assert.ok(typeof blocked.reason === 'string' && blocked.reason.includes('用户禁提旧项目'),
    '前提：reason 保留具体屏蔽原因，实际=' + preview(blocked.reason));

  assertBrakeFields(blocked, 'screenEntry 屏蔽命中', null);
  assert.ok(blocked.reason.includes('用户禁提旧项目'),
    '接线后 reason 仍必须保留具体屏蔽原因（不得换成套话），实际=' + preview(blocked.reason));

  const brake = await loadModule(REL_BRAKE);
  assertBrakeFields(blocked, 'screenEntry 屏蔽命中（规则表归属）', brake);
});

// T3.5-c2 主判断链 hold（notificationHoldForTask muted/deferred）——现在红
test('T3.5-c2 主判断链 hold（notificationHoldForTask）四要素齐全，muted/deferred 不同原因不同编号', async () => {
  const { notificationHoldForTask } = await loadModule(REL_DECIDE);
  const { createFeedbackStore } = await loadModule(REL_FEEDBACK);
  assert.equal(typeof notificationHoldForTask, 'function', '前提：既有 notificationHoldForTask 存在（主判断链）');
  assert.equal(typeof createFeedbackStore, 'function', '前提：既有 feedback store 夹具存在');

  const actor = 'alice';
  const fb = createFeedbackStore({ filePath: path.join(dir, 'brake-tomorrow-state.json'), now: () => NOW });
  const mutedTask = { id: 't-muted-1', name: '联系王总', description: '确认合作方案', status: 'succeeded', disposition: 'pending' };
  assert.equal(fb.setTaskState({ taskId: mutedTask.id, actor, state: 'muted' }).ok, true, '前提：夹具写 muted 成功');
  const mutedGate = notificationHoldForTask(mutedTask, { actor, now: NOW, fbS: fb.fresh(), suppressionRules: [] });
  assert.ok(mutedGate && mutedGate.hold === true, '前提：禁提任务应 hold，实际=' + preview(mutedGate));
  assert.ok(/不再提醒|禁提|静音/.test(mutedGate.reason), '前提：muted 理由具体，实际=' + preview(mutedGate.reason));

  const deferredTask = { id: 't-deferred-1', name: '整理季度报告', description: '下周一前整理好', status: 'succeeded', disposition: 'pending' };
  assert.equal(fb.setTaskState({ taskId: deferredTask.id, actor, state: 'deferred' }).ok, true, '前提：夹具写 deferred 成功');
  const deferredGate = notificationHoldForTask(deferredTask, { actor, now: NOW, fbS: fb.fresh(), suppressionRules: [] });
  assert.ok(deferredGate && deferredGate.hold === true, '前提：稍后任务应 hold，实际=' + preview(deferredGate));
  assert.ok(/稍后|延后|恢复/.test(deferredGate.reason), '前提：deferred 理由具体，实际=' + preview(deferredGate.reason));

  assertBrakeFields(mutedGate, 'notificationHoldForTask muted', null);
  assertBrakeFields(deferredGate, 'notificationHoldForTask deferred', null);
  assert.notEqual(mutedGate.brakeRuleId, deferredGate.brakeRuleId,
    '不同刹车原因必须对应不同规则编号（规则编号不是摆设）：muted=' + preview(mutedGate.brakeRuleId) +
    ' deferred=' + preview(deferredGate.brakeRuleId));

  const brake = await loadModule(REL_BRAKE);
  assertBrakeFields(mutedGate, 'notificationHoldForTask muted（规则表归属）', brake);
  assertBrakeFields(deferredGate, 'notificationHoldForTask deferred（规则表归属）', brake);
});

// T3.5-d 四要素记录模块（brakeRecordOf）——现在红：brake.js 不存在
test('T3.5-d brakeRecordOf 覆盖已知 hold 原因码：四要素齐全、未知 code 有兜底编号、非 hold 不产记录', async () => {
  const brake = await loadModule(REL_BRAKE);
  requireExports(brake, REL_BRAKE, ['BRAKE_RULES', 'brakeRuleForCode', 'brakeRecordOf', 'createBrakeStore', 'acceptManualOverride']);

  const codes = ['user_muted', 'suppressed', 'exec_failed', 'user_dismiss', 'user_not_interested', 'user_deferred', 'not_now'];
  const ruleIds = new Map();
  for (const code of codes) {
    const gate = { hold: true, code, reason: '具体原因：' + code + '（可撤回/可恢复）' };
    const record = brake.brakeRecordOf({ taskId: 't-' + code, gate });
    assert.ok(record, 'hold:true 必须产出刹车记录（' + code + '）');
    assert.equal(record.hold, true, '刹车记录 hold 必须 true');
    assert.equal(record.taskId, 't-' + code, '刹车记录必须指回任务（' + code + '）');
    assert.equal(record.code, code, '刹车记录必须保留原始 code（' + code + '）');
    assert.equal(typeof record.brakeRuleId, 'string', '刹车记录必须带规则编号（' + code + '）');
    assert.match(record.brakeRuleId, /^brake-\d{2}$/, '规则编号必须形如 brake-NN（' + code + '）');
    assert.ok(typeof record.reason === 'string' && record.reason.length >= 4, '规则理由必须具体（' + code + '）');
    assert.ok(record.reason.includes(gate.reason),
      'record.reason 必须包含具体原因原文（不得被套话覆盖）：' + code + '，实际=' + preview(record.reason));
    assert.equal(record.negotiable, true, 'negotiable 必须 true（沉默不是终态）：' + code);
    ruleIds.set(code, record.brakeRuleId);
  }
  assert.ok(new Set(ruleIds.values()).size >= 5,
    '至少 5 种不同刹车原因要落到不同规则编号，实际=' + JSON.stringify([...ruleIds]));

  // 未知 code 也不得裸 hold（必须有兜底规则编号）
  const unknown = brake.brakeRecordOf({
    taskId: 't-unknown', gate: { hold: true, code: 'future_brake_reason', reason: '新出现的拦截原因' },
  });
  assert.ok(unknown, '未知 hold 原因也必须产出刹车记录（不得静默丢弃）');
  assert.match(unknown.brakeRuleId, /^brake-\d{2}$/,
    '未知 hold 原因也必须有兜底规则编号（绝不空/undefined，不得裸 hold），实际=' + preview(unknown.brakeRuleId));
  assert.equal(unknown.negotiable, true, '未知原因同样可协商');

  // 非 hold → 不需要刹车记录
  assert.equal(brake.brakeRecordOf({ taskId: 't-ok', gate: { hold: false, code: 'eligible', reason: '放行' } }), null,
    '放行（hold:false）不应产出刹车记录');
  assert.equal(brake.brakeRecordOf({ taskId: 't-ok', gate: null }), null, '无 gate 不应产出刹车记录');
  let malformed;
  try {
    malformed = brake.brakeRecordOf({ taskId: 't-ok', gate: { hold: true } });
  } catch (error) {
    assert.fail('畸形 gate 不得抛错（显式返回，红线：不抛不编）：' + String((error && error.message) || error));
  }
  assert.ok(malformed === null || (malformed && typeof malformed === 'object'),
    '畸形 gate 可返回 null 或兜底记录，但不得返回 undefined/字符串，实际=' + preview(malformed));
});

// T3.5-e 「该告诉我」入口（acceptManualOverride）——现在红：函数/store 不存在
test('T3.5-e 「该告诉我」入口：acceptManualOverride 把沉默项改为放行/升级、可查、actor 隔离、持久化、幂等', async () => {
  const brake = await loadModule(REL_BRAKE);
  requireExports(brake, REL_BRAKE, ['createBrakeStore', 'acceptManualOverride']);

  const store = brake.createBrakeStore({ filePath: path.join(dir, 'brake-override.json'), now: () => NOW });
  assert.equal(typeof store.evaluate, 'function', 'createBrakeStore() 必须提供 evaluate({actor,taskId,gate})');
  assert.equal(typeof store.acceptManualOverride, 'function', 'createBrakeStore() 必须提供 acceptManualOverride({taskId,actor})');
  assert.equal(typeof store.listOverrides, 'function', 'createBrakeStore() 必须提供 listOverrides({actor})（记录可查可后续重评）');

  const actor = 'alice';
  const taskId = 't-silent-1';
  const gate = { hold: true, code: 'suppressed', reason: '屏蔽链：用户不想再看到这个话题（可撤回）' };

  const before = store.evaluate({ actor, taskId, gate });
  assert.ok(before && before.hold === true, '前提：沉默项 hold:true，实际=' + preview(before));
  assert.equal(before.negotiable, true, '沉默记录必须 negotiable:true（不是终态）');

  const accepted = store.acceptManualOverride({ taskId, actor });
  assert.equal(accepted.ok, true, '「该告诉我」必须成功，实际=' + preview(accepted));
  assert.ok(accepted.override && accepted.override.taskId === taskId, '响应必须带 override 记录（taskId）');
  assert.equal(accepted.override.actor, actor, 'override 记录必须带 actor');
  assert.ok(Number.isFinite(Date.parse(accepted.override.acceptedAt)), 'override.acceptedAt 必须是可解析时间');

  const after = store.evaluate({ actor, taskId, gate });
  assert.ok(after, 'override 后仍应返回记录（记录保留、可后续重评），实际=' + preview(after));
  assert.equal(after.hold, false, '「这条其实该告诉我」之后必须放行/升级（不得继续沉默），实际=' + preview(after.hold));
  assert.equal(after.overridden, true, 'override 后的记录必须带 overridden:true（可追溯是用户纠正）');
  assert.equal(after.brakeRuleId, before.brakeRuleId, 'override 后记录仍保留原刹车规则编号（可审计）');

  // actor 隔离：别人的同一任务不受影响
  const bob = store.evaluate({ actor: 'bob', taskId, gate });
  assert.ok(bob && bob.hold === true, 'override 必须按 actor 隔离（不得串号放行）');

  // 持久化：同一 filePath 新实例仍读到 override（记录可后续重评）
  const reopened = brake.createBrakeStore({ filePath: path.join(dir, 'brake-override.json'), now: () => NOW + HOUR });
  const reopenedAfter = reopened.evaluate({ actor, taskId, gate });
  assert.ok(reopenedAfter && reopenedAfter.hold === false, 'override 必须持久化（新 store 实例读回仍放行）');

  // 可查：listOverrides
  const overrides = reopened.listOverrides({ actor });
  assert.ok(Array.isArray(overrides), 'listOverrides 必须返回数组');
  const mine = overrides.find((item) => item && item.taskId === taskId);
  assert.ok(mine, 'listOverrides 应能查到该 override（可后续重评），实际=' + preview(overrides));
  assert.equal(mine.actor, actor, 'override 记录必须带 actor');
  assert.ok(Number.isFinite(Date.parse(mine.acceptedAt)), 'override 记录必须带可解析 acceptedAt');
  assert.deepEqual(overrides.filter((item) => item.actor === 'bob'), [], 'override 查询按 actor 隔离');

  // 幂等：重复点「该告诉我」不报错、不产生重复语义
  const again = store.acceptManualOverride({ taskId, actor });
  assert.equal(again.ok, true, '重复 acceptManualOverride 应幂等成功');
  assert.equal(store.listOverrides({ actor }).filter((item) => item.taskId === taskId).length, 1,
    '同一 actor+taskId 不得重复累计 override');
  assert.equal(store.evaluate({ actor, taskId, gate }).hold, false, '幂等后仍保持放行');

  // 非法输入：显式失败（不抛错）
  const bad = store.acceptManualOverride({ taskId: '', actor });
  assert.equal(bad.ok, false, '缺 taskId 必须显式失败');
  assert.match(String(bad.code || ''), /invalid_input/, '非法输入 code 应含 invalid_input，实际=' + preview(bad.code));
  assert.ok(typeof bad.message === 'string' && bad.message.trim().length > 0, '非法输入必须带非空 message');

  // 顶层便捷入口（lead 指定名）存在且与默认 store 默认路径互通
  assert.equal(typeof brake.acceptManualOverride, 'function', 'brake.js 必须导出顶层 acceptManualOverride({taskId,actor})');
  const topTaskId = 't-silent-2';
  const top = brake.acceptManualOverride({ taskId: topTaskId, actor });
  assert.equal(top.ok, true, '顶层 acceptManualOverride 必须可用，实际=' + preview(top));
  const defaultStore = brake.createBrakeStore({ now: () => NOW });
  const topGate = { hold: true, code: 'suppressed', reason: '屏蔽链：旧项目已屏蔽（可撤回）' };
  assert.equal(defaultStore.evaluate({ actor, taskId: topTaskId, gate: topGate }).hold, false,
    '顶层入口必须持久化到默认路径（与 createBrakeStore() 默认 store 互通）');
});

// T3.5-f 规则表冻结——现在红：brake.js 不存在
test('T3.5-f 规则表冻结：BRAKE_RULES 编号唯一/格式 brake-NN/覆盖现有 hold 原因码', async () => {
  const brake = await loadModule(REL_BRAKE);
  requireExports(brake, REL_BRAKE, ['BRAKE_RULES', 'brakeRuleForCode', 'brakeRecordOf', 'createBrakeStore', 'acceptManualOverride']);

  assert.ok(Array.isArray(brake.BRAKE_RULES), 'BRAKE_RULES 必须是数组');
  assert.ok(brake.BRAKE_RULES.length >= 5, 'BRAKE_RULES 至少 5 条（四要素中的规则编号不是单一套话），实际=' + brake.BRAKE_RULES.length);
  const ruleIds = brake.BRAKE_RULES.map((rule) => rule && rule.ruleId);
  for (const ruleId of ruleIds) {
    assert.match(String(ruleId), /^brake-\d{2}$/, '规则编号必须形如 brake-NN，实际=' + preview(ruleId));
  }
  assert.equal(new Set(ruleIds).size, ruleIds.length, 'ruleId 不得重复，实际=' + preview(ruleIds));
  for (const rule of brake.BRAKE_RULES) {
    assert.equal(typeof rule.code, 'string', '每条规则必须有 code');
    assert.ok(rule.code.trim().length > 0, '规则 code 不得为空');
    assert.equal(typeof rule.label, 'string', '每条规则必须有可读 label');
    assert.ok(rule.label.trim().length > 0, '规则 label 不得为空');
  }

  // 现有 hold 生产者会产出的原因码必须都有规则（否则接线后仍会裸 hold）
  const coveredCodes = ['user_muted', 'suppressed', 'exec_failed', 'user_deferred', 'not_now'];
  for (const code of coveredCodes) {
    const rule = brake.brakeRuleForCode(code);
    assert.ok(rule && typeof rule === 'object', '现有 hold 原因码缺少对应刹车规则：' + code);
    assert.match(String(rule.ruleId), /^brake-\d{2}$/, 'brakeRuleForCode 返回的规则编号必须合法：' + code);
  }
  // 未登记的 code 查询返回 null（兜底交给 brakeRecordOf）
  assert.equal(brake.brakeRuleForCode('no_such_hold_code_xyz'), null, '未登记 code 的查询应返回 null');
});

// ==========================================================================================
// g) 回归护栏（现在应为绿）：接线不得破坏既有语义
// ==========================================================================================

test('g1）回归护栏（现在应绿）：既有手工日历 CRUD + 时间分桶语义不被接线改变', async () => {
  const { createCalendarStore } = await loadModule(REL_CALENDAR_STORE);
  const { bucketGroupOf } = await loadModule(REL_CALENDAR_RELATION);
  const store = createCalendarStore({ filePath: path.join(dir, 'calendar-legacy.json'), now: () => NOW });

  const created = store.create({
    actor: 'alice', title: '周会', startAt: iso(NOW + DAY), endAt: iso(NOW + DAY + HOUR), allDay: false,
  });
  assert.equal(created.ok, true, '既有手工创建必须保持可用');
  assert.match(String(created.entry.id), /^cal-/, '既有 id 前缀 cal- 不变');
  assert.equal(store.list({ actor: 'alice' }).length, 1, '既有 list 必须保持可用');
  assert.equal(store.list({ actor: 'bob' }).length, 0, '既有 actor 隔离不变');
  assert.equal(store.get({ actor: 'alice', id: created.entry.id }).title, '周会', '既有 get 必须保持可用');
  assert.equal(store.remove({ actor: 'alice', id: created.entry.id }).removed, true, '既有 remove 必须保持可用');

  // 既有校验语义不变
  assert.equal(store.create({ actor: 'alice', title: '', startAt: iso(NOW) }).ok, false, '空标题仍拒绝');
  assert.equal(store.create({ actor: 'alice', title: 'x', startAt: 'bad' }).ok, false, '非法时间仍拒绝');
  assert.equal(
    store.create({ actor: 'alice', title: 'x', startAt: iso(NOW + DAY), endAt: iso(NOW) }).ok,
    false,
    'endAt<startAt 仍拒绝',
  );

  // 既有分桶语义不变
  const entries = [
    { id: 'g-today', actor: 'alice', title: '今天', startAt: iso(NOW + HOUR), endAt: null, allDay: false },
    { id: 'g-tomorrow', actor: 'alice', title: '明天', startAt: iso(NOW + DAY), endAt: null, allDay: false },
  ];
  const grouped = bucketGroupOf({ entries, now: NOW });
  assert.equal(grouped.buckets.length, 5, '既有五桶结构不变');
  assert.equal(grouped.items.find((item) => item.id === 'g-today').bucket, 'today', '既有 today 分桶不变');
  assert.equal(grouped.items.find((item) => item.id === 'g-tomorrow').bucket, 'tomorrow', '既有 tomorrow 分桶不变');
  assert.equal(grouped.items.find((item) => item.id === 'g-today').when, entries[0].startAt, '既有 when 双字段不变');
});

test('g2）回归护栏（现在应绿）：既有 hold/放行语义（screenEntry / notificationHoldForTask）不被接线改变', async () => {
  const { screenEntry } = await loadModule(REL_PUSH_SERVICE);
  const { notificationHoldForTask } = await loadModule(REL_DECIDE);
  const { createFeedbackStore } = await loadModule(REL_FEEDBACK);

  // screenEntry：放行语义不变
  const eligible = screenEntry({ entry: { taskId: 'g-ok', topicKey: '工作' }, rules: [], scene: 'work', hour: 10, now: NOW });
  assert.equal(eligible.hold, false, '既有放行（hold:false）语义不变');
  assert.equal(eligible.code, 'eligible', '既有放行 code=eligible 不变');
  // screenEntry：屏蔽 hold 语义不变
  const rule = {
    id: 'g-sup-1', actor: 'alice', scope: 'theme', topic: '旧项目', reason: '用户禁提旧项目',
    ttlMs: 7 * DAY, createdAt: iso(NOW), expiresAt: iso(NOW + 7 * DAY), revokedAt: null,
  };
  const blocked = screenEntry({ entry: { taskId: 'g-blocked', topicKey: '旧项目' }, rules: [rule], scene: 'work', hour: 10, now: NOW });
  assert.equal(blocked.hold, true, '既有屏蔽 hold:true 语义不变');
  assert.equal(blocked.blocked, true, '既有 blocked:true 语义不变');
  assert.equal(blocked.code, 'suppressed', '既有 code=suppressed 不变');
  assert.match(blocked.reason, /屏蔽链/, '既有屏蔽理由前缀不变');

  // notificationHoldForTask：muted hold 语义不变；普通任务放行（null）不变
  const actor = 'alice';
  const fb = createFeedbackStore({ filePath: path.join(dir, 'guard-tomorrow-state.json'), now: () => NOW });
  const mutedTask = { id: 'g-muted', name: '联系王总', description: '确认方案', status: 'succeeded', disposition: 'pending' };
  assert.equal(fb.setTaskState({ taskId: mutedTask.id, actor, state: 'muted' }).ok, true);
  const mutedGate = notificationHoldForTask(mutedTask, { actor, now: NOW, fbS: fb.fresh(), suppressionRules: [] });
  assert.ok(mutedGate && mutedGate.hold === true, '既有 muted hold:true 语义不变');
  assert.equal(mutedGate.code, 'user_muted', '既有 muted code=user_muted 不变');

  const normalTask = { id: 'g-normal', name: '整理报告', description: '下周一前整理好', status: 'succeeded', disposition: 'pending' };
  const normalGate = notificationHoldForTask(normalTask, { actor, now: NOW, fbS: fb.fresh(), suppressionRules: [] });
  assert.equal(normalGate, null, '既有「普通任务不 hold」语义不变（返回 null）');
});
