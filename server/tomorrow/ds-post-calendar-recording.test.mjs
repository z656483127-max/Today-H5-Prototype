// ds-post-calendar-recording.test.mjs —— 收敛后 B/C 组冻结反例（TDD 红灯）：O9 日历录音（L1 唯一缺项）
// 基线：5aa5294（全量 1794 绿；27 组冻结反例 23 绿 + 4 红 [post A/H]）。
// 用途：TDD 红灯——现在应失败（全仓不存在 startCalendarRecording / finishCalendarRecording /
//       listCalendarRecordings：日历提醒不提供「录音」入口、录音笔记无 calendarEntryId 关联键、
//       也没有用于回放对照的读回接口）；Codex 按本文件头契约接线后，同一命令应转绿。
//       本文件只冻结验收口径：只写测试文件，不改产品代码、不改 package.json、不启服务、不联网、
//       不写仓库 data/（存储已指向临时目录）。
//
// 【目标行为（O9 日历录音 · 提醒 → 录音 → 对照）】
//   日历条目到点提醒时提供「录音」入口 → 录音保存为语音笔记并关联该日历条目 →
//   回放对照（条目标题 ↔ 录音笔记内容/时间）。
//   本文件冻结「提醒入口背后的记录域 API」；提醒气泡/通知 UI 的展示位置、麦克风/ASR 供应商、
//   录音字节存储格式不冻结（由其他泳道验收，见 5)）。
//
// 【现状（只读确认 @5aa5294 + 当前工作区）——为什么本文件现在应红】
//   · server/tomorrow/voiceNotes.js 只有通用语音笔记 saveVoiceNote/listVoiceNotes
//     （text + operationId，单段式），不接收 calendarEntryId，也没有「录音会话 start/finish」两段式；
//   · server/tomorrow/calendarStore.js 只有日历条目 CRUD（无录音关联字段）；
//   · 全仓不存在 calendarRecording.js，也不存在 startCalendarRecording / finishCalendarRecording /
//     listCalendarRecordings；
//   · 因此 0/a/b/c/d/e 红（缺功能），f 绿（既有 voiceNotes B2 + calendarStore C1 护栏，接线后必须保持绿）。
//
// 【冻结契约（Codex 按此接线；本文件是 O9 日历录音的唯一验收口径）】
// 0) 入口与导出（同步或异步均可，测试统一 await；三个函数必须从同一模块导出）：
//    首选新建 server/tomorrow/calendarRecording.js；备选扩展 server/tomorrow/voiceNotes.js
//    （公开门面）或 server/tomorrow/application/voiceNotes.js（应用层，若门面只做 export * 亦可）。
//      startCalendarRecording({ actor, calendarEntryId, now })  → 见 1)
//      finishCalendarRecording({ actor, sessionId, text, at })  → 见 2)
//      listCalendarRecordings({ actor, calendarEntryId? })      → 见 3)
//    既有 saveVoiceNote / listVoiceNotes / createCalendarStore 的导出与行为不变（f 组护栏）。
// 1) start（提醒入口：开始一段录音会话；此时不得写入任何录音笔记）：
//      成功 { ok:true, session:{ id:非空字符串, calendarEntryId:<原样入参>, startedAt:有限数字(epoch ms) } }
//      · now 必填（有限数字 epoch ms）；startedAt 必须等于入参 now（冻结时钟，不得读墙钟）；
//      · session.id 每次 start 唯一（同 actor 同 now 两次 start → 两个不同 id）；
//      · 只能对「该 actor 名下已存在的日历条目」start；无对应条目 → 显式失败（见 4）。
// 2) finish（录音结束：保存为语音笔记并关联日历条目；会话一次性）：
//      成功 { ok:true, note:{ id:非空字符串, calendarEntryId:<会话条目>, text:<trim 后正文>,
//                              at:有限数字(epoch ms) } }
//      · at 必填（有限数字 epoch ms）；note.at 必须等于入参 at；
//      · note.text = 入参 text 去首尾空白后的内容（非空）；
//      · finish 后笔记必须已落库：随后 listCalendarRecordings 可读回（重新读取仍可见）；
//      · 同一 sessionId 只能 finish 一次；重复 finish → 显式失败（见 4），不得覆盖旧笔记；
//      · 不得跨 actor finish：B 拿 A 的 sessionId → 显式失败且 A 数据不变（见 d）。
// 3) list（回放对照的唯一读口径）：
//      成功 { ok:true, items:[ { noteId:非空字符串, calendarEntryId:非空字符串,
//                               text:非空字符串, at:有限数字(epoch ms) } ] }
//      · list.items[].noteId 必须等于该笔记 finish 返回的 note.id（同一实体，供对照）；
//      · 只返回本 actor 的录音笔记；A 的笔记 B 不可见；
//      · 传 calendarEntryId → 只返回该条目关联的笔记；不传 → 返回本 actor 全部录音笔记；
//      · text/at 原样回读（等于 finish 时写入值）；顺序不冻结（按 at 升序或降序均可）；
//      · 未录音的条目 → items:[]（不编造）；未知 calendarEntryId → items:[]（读接口不报错，
//        也不泄漏他人数据）；list 的 actor 必填。
//      · 笔记必须带 calendarEntryId（对照键），不得只存自由文本。
// 4) 失败码表（fail-closed：显式 { ok:false, code, message }，不抛异常、不静默、不半写）：
//      calendar_recording.invalid_actor     actor 缺失/空串/空白串
//      calendar_recording.invalid_input     calendarEntryId/sessionId/text/now/at 非法或缺失
//      calendar_recording.entry_not_found   日历条目不存在或不属于该 actor（不泄漏他人条目）
//      calendar_recording.session_not_found 会话不存在 / 已 finish / 属于他人（不泄漏）
//      失败结果不得带 session 或 note；失败调用不得写入任何录音笔记（list 前后不变）。
//      校验顺序：actor → 入参 → 归属/存在性（如 finish 缺 at + 会话不存在 → invalid_input）。
// 5) 边界（本文件不验收 / 不冻结）：
//    · HTTP 路由、提醒 UI（气泡/按钮/通知文案）、真实麦克风/ASR 供应商、录音字节的存储格式；
//    · 笔记在通用 listVoiceNotes 中是否同时可见（可另案验收）；笔记排序、分页、数量上限；
//    · 会话超时/清理策略、并发多设备、note 的额外字段。
//    · 不启动服务、不联网、不读写仓库 data/（本文件已把存储指向临时目录）。
//
// 【反例断言（7 组；接线前预期 6 红 + 1 绿，接线后 7/7 绿）】
//   0) 契约存在性：模块可加载且导出 start/finish/list 三个函数                        —— 现在红
//   a) start→finish 落库：start 不写笔记 / startedAt=now / 会话唯一；finish 返回 note 带
//      calendarEntryId + trim 后 text + at；list 读回且 noteId 对应                    —— 现在红
//   b) 回放对照：多条录音按 calendarEntryId 过滤读回（text/at 精确）；条目 id 可解析回
//      标题；未录音/未知条目不编造                                                      —— 现在红
//   c) 不存在的日历条目 → entry_not_found（不静默、不半写）；幽灵会话 finish →
//      session_not_found                                                              —— 现在红
//   d) actor 隔离：A 的录音 B 不可见；B 冒用 A 的条目 start / A 的会话 finish 均显式失败，
//      且 A 的笔记原样不变；B 自己的录音不受影响                                        —— 现在红
//   e) 失败显式与一次性会话：非法 actor/入参 → 对应 calendar_recording.* 码、不抛异常；
//      同一 session 重复 finish → session_not_found；失败不写盘                          —— 现在红
//   f) 回归护栏（应恒绿）：既有 saveVoiceNote/listVoiceNotes（B2）+ calendarStore CRUD（C1）
//      语义不变                                                                        —— 现在绿
//
// 运行（仓库根）：node --test server/tomorrow/ds-post-calendar-recording.test.mjs
// 接绿要求（Codex）：实现上述契约后把本文件挂进 package.json 的 test:p5 列表（本文件不改 package.json）。
// =========================================================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-post-calendar-recording-'));

// ---- 隔离环境：必须在动态 import 产品模块之前设置（本文件不写仓库 data/）----
const STORE_DIR = path.join(dir, 'store');
const CALENDAR_PATH = path.join(dir, 'calendar.json');
const VOICE_NOTES_PATH = path.join(dir, 'voice-notes.json');
process.env.STORE_DATA_DIR = STORE_DIR;
process.env.TOMORROW_CALENDAR_PATH = CALENDAR_PATH;
process.env.TOMORROW_VOICE_NOTES_PATH = VOICE_NOTES_PATH;
process.env.TOMORROW_AUTHN_ENABLED = '0';
process.env.SCHEDULER_ENABLED = '0';
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(STORE_DIR, { recursive: true });
// 既有 JSON 存储的缺省目录按 process.cwd() 解析：统一从仓库根执行 node --test（与既有反例一致）
if (process.cwd() !== ROOT) process.chdir(ROOT);

test.after(() => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (_) {
    /* ignore */
  }
});

const toUrl = (rel) => pathToFileURL(path.join(ROOT, rel)).href;
const firstLine = (error) => String((error && error.message) || error).split('\n')[0].slice(0, 300);
const preview = (value) => {
  try {
    const text = JSON.stringify(value);
    if (text === undefined) return String(value);
    return text.length > 400 ? text.slice(0, 400) + '…' : text;
  } catch (_) {
    return String(value);
  }
};

// ---- 既有域模块（夹具/护栏依据；在环境就绪后动态装载，避免静态 import 先于 env）----
const { createCalendarStore } = await import(toUrl('server/tomorrow/calendarStore.js'));
const { saveVoiceNote, listVoiceNotes } = await import(toUrl('server/tomorrow/voiceNotes.js'));

// ---------------- 冻结时钟（本地 2026-12-01 12:00；全部时间入参显式传入，不读墙钟） ----------------
const NOW = new Date(2026, 11, 1, 12, 0, 0, 0).getTime();
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();

// ---------------- 契约存在性探测：缺失/加载失败给出「❌ 待接线」人话，而不是文件级崩溃 ----------------
const RECORDING_CANDIDATES = [
  'server/tomorrow/calendarRecording.js', // 首选：新建 O9 日历录音域模块
  'server/tomorrow/voiceNotes.js', // 备选：扩展现有语音笔记公开门面
  'server/tomorrow/application/voiceNotes.js', // 备选：扩展语音笔记应用层（门面 export * 时由此探测）
];
const REQUIRED_EXPORTS = ['startCalendarRecording', 'finishCalendarRecording', 'listCalendarRecordings'];
let recordingMod = null;
let recordingSource = null;
let recordingLoadDone = false;
let recordingAttempts = [];

async function recordingApi() {
  if (recordingLoadDone) return recordingMod;
  recordingLoadDone = true;
  const attempts = [];
  for (const rel of RECORDING_CANDIDATES) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) {
      attempts.push(rel + '（文件不存在）');
      continue;
    }
    let source = '';
    try {
      source = fs.readFileSync(abs, 'utf8');
    } catch (error) {
      attempts.push(rel + '（不可读：' + firstLine(error) + '）');
      continue;
    }
    const absent = REQUIRED_EXPORTS.filter((name) => !new RegExp('\\b' + name + '\\b').test(source));
    if (absent.length > 0) {
      attempts.push(rel + '（未出现 ' + absent.join(' / ') + '）');
      continue;
    }
    try {
      const mod = await import(pathToFileURL(abs).href);
      const notFunction = REQUIRED_EXPORTS.filter((name) => typeof mod[name] !== 'function');
      if (notFunction.length > 0) {
        attempts.push(rel + '（未导出函数 ' + notFunction.join(' / ') + '；导出=' + Object.keys(mod).join(',') + '）');
        continue;
      }
      recordingMod = mod;
      recordingSource = rel;
      recordingAttempts = attempts;
      return recordingMod;
    } catch (error) {
      attempts.push(rel + '（加载失败：' + firstLine(error) + '）');
    }
  }
  recordingAttempts = attempts;
  return null;
}

function requireRecording() {
  assert.ok(
    recordingMod && typeof recordingMod === 'object',
    '❌ 待接线：未找到 O9 日历录音域 API（start/finish/list 三个函数）。探测结果：' +
      recordingAttempts.join('；') +
      '。契约：新建 server/tomorrow/calendarRecording.js（首选）或在 server/tomorrow/voiceNotes.js / ' +
      'application/voiceNotes.js 扩展并导出 —— startCalendarRecording({ actor, calendarEntryId, now }) → ' +
      '{ ok:true, session:{ id, calendarEntryId, startedAt:now } }；' +
      'finishCalendarRecording({ actor, sessionId, text, at }) → ' +
      '{ ok:true, note:{ id, calendarEntryId, text, at } }；' +
      'listCalendarRecordings({ actor, calendarEntryId? }) → ' +
      '{ ok:true, items:[{ noteId, calendarEntryId, text, at }] }；' +
      '无对应日历条目 → 显式 { ok:false, code:"calendar_recording.entry_not_found", message }（不静默、不半写）。',
  );
  return recordingMod;
}

async function invoke(fnName, args, label) {
  await recordingApi();
  const api = requireRecording();
  const fn = api[fnName];
  assert.equal(typeof fn, 'function', label + '：' + fnName + ' 必须是函数；来源=' + String(recordingSource));
  try {
    return await fn(args);
  } catch (error) {
    assert.fail('❌ ' + fnName + ' 不得抛异常，必须显式返回结果；实际抛出：' + firstLine(error));
  }
}

const callStart = (args, label = 'start') => invoke('startCalendarRecording', args, label);
const callFinish = (args, label = 'finish') => invoke('finishCalendarRecording', args, label);
const callList = (args, label = 'list') => invoke('listCalendarRecordings', args, label);

// ---------------- 夹具：日历条目（走既有公开 store，临时文件；不直接改盘上结构） ----------------
function freshCalendarStore() {
  return createCalendarStore({ filePath: CALENDAR_PATH, now: () => NOW });
}

let entrySeq = 0;
function createEntry(actor, title, startAtMs = NOW) {
  entrySeq += 1;
  const result = freshCalendarStore().create({
    actor,
    title,
    startAt: iso(startAtMs),
    requestId: 'o9-entry-' + entrySeq,
  });
  assert.equal(result.ok, true, '夹具：创建日历条目失败 actor=' + actor + ' → ' + preview(result));
  return result.entry;
}

const entryOf = (actor, id) => freshCalendarStore().get({ actor, id });

// ---------------- 形状断言 helpers ----------------
function assertResultObject(result, where) {
  assert.ok(
    result && typeof result === 'object' && !Array.isArray(result),
    where + '必须返回结果对象，实际=' + preview(result),
  );
}

function assertStartOk(result, expected, label = '') {
  const where = label ? label + '：' : '';
  assertResultObject(result, where);
  assert.equal(result.ok, true, where + 'start 期望 ok:true，实际=' + preview(result));
  const session = result.session;
  assert.ok(
    session && typeof session === 'object' && !Array.isArray(session),
    where + 'start 成功必须带 session 对象，实际=' + preview(result),
  );
  assert.equal(typeof session.id, 'string', where + 'session.id 必须是字符串，实际=' + preview(session.id));
  assert.ok(session.id.trim().length > 0, where + 'session.id 必须非空');
  assert.equal(
    session.calendarEntryId,
    expected.calendarEntryId,
    where + 'session.calendarEntryId 必须等于入参，实际=' + preview(session.calendarEntryId),
  );
  assert.ok(
    Number.isFinite(session.startedAt),
    where + 'session.startedAt 必须是有限数字(epoch ms)，实际=' + preview(session.startedAt),
  );
  assert.equal(
    session.startedAt,
    expected.now,
    where + 'session.startedAt 必须等于入参 now（不得读墙钟），实际=' + preview(session.startedAt),
  );
  return session;
}

function assertFinishOk(result, expected, label = '') {
  const where = label ? label + '：' : '';
  assertResultObject(result, where);
  assert.equal(result.ok, true, where + 'finish 期望 ok:true，实际=' + preview(result));
  const note = result.note;
  assert.ok(
    note && typeof note === 'object' && !Array.isArray(note),
    where + 'finish 成功必须带 note 对象，实际=' + preview(result),
  );
  assert.equal(typeof note.id, 'string', where + 'note.id 必须是字符串，实际=' + preview(note.id));
  assert.ok(note.id.trim().length > 0, where + 'note.id 必须非空');
  assert.equal(
    note.calendarEntryId,
    expected.calendarEntryId,
    where + 'note.calendarEntryId 必须等于会话条目（关联对照键），实际=' + preview(note.calendarEntryId),
  );
  assert.equal(typeof note.text, 'string', where + 'note.text 必须是字符串，实际=' + preview(note.text));
  assert.equal(note.text, expected.text, where + 'note.text 必须等于 trim 后的入参，实际=' + preview(note.text));
  assert.ok(Number.isFinite(note.at), where + 'note.at 必须是有限数字(epoch ms)，实际=' + preview(note.at));
  assert.equal(note.at, expected.at, where + 'note.at 必须等于入参 at，实际=' + preview(note.at));
  return note;
}

function assertListOk(result, label = '') {
  const where = label ? label + '：' : '';
  assertResultObject(result, where);
  assert.equal(result.ok, true, where + 'list 期望 ok:true，实际=' + preview(result));
  assert.ok(Array.isArray(result.items), where + 'list 成功必须带 items 数组，实际=' + preview(result.items));
  for (let i = 0; i < result.items.length; i += 1) {
    const item = result.items[i];
    const at = where + 'items[' + i + ']';
    assert.ok(item && typeof item === 'object' && !Array.isArray(item), at + ' 必须是对象，实际=' + preview(item));
    assert.equal(typeof item.noteId, 'string', at + '.noteId 必须是字符串，实际=' + preview(item.noteId));
    assert.ok(item.noteId.trim().length > 0, at + '.noteId 必须非空');
    assert.equal(
      typeof item.calendarEntryId,
      'string',
      at + '.calendarEntryId 必须是字符串（对照键），实际=' + preview(item.calendarEntryId),
    );
    assert.ok(item.calendarEntryId.trim().length > 0, at + '.calendarEntryId 必须非空');
    assert.equal(typeof item.text, 'string', at + '.text 必须是字符串，实际=' + preview(item.text));
    assert.ok(item.text.trim().length > 0, at + '.text 必须非空');
    assert.ok(Number.isFinite(item.at), at + '.at 必须是有限数字(epoch ms)，实际=' + preview(item.at));
  }
  return result;
}

function assertFail(result, expectedCode, label = '') {
  const where = label ? label + '：' : '';
  assertResultObject(result, where);
  assert.equal(result.ok, false, where + '必须显式 ok:false（不得静默成功），实际=' + preview(result));
  assert.equal(result.code, expectedCode, where + 'code 应为 ' + expectedCode + '，实际=' + preview(result.code));
  assert.equal(typeof result.message, 'string', where + 'message 必须是字符串，实际=' + preview(result.message));
  assert.ok(result.message.trim().length > 0, where + 'message 必须非空可读');
  assert.equal(result.session, undefined, where + '失败不得带 session（不得静默开启录音）');
  assert.equal(result.note, undefined, where + '失败不得带 note（不得静默落库）');
  return result;
}

const byAt = (items) => [...items].sort((a, b) => a.at - b.at);
const compact = ({ text, at }) => ({ text, at });

// =====================================================================================
// 0) 契约存在性
// =====================================================================================
test('O9-0｜契约存在性：模块可加载且导出 start/finish/list 三个函数', async () => {
  await recordingApi();
  requireRecording();
  assert.ok(
    RECORDING_CANDIDATES.includes(recordingSource),
    '录音域入口必须位于冻结候选路径之一：' + RECORDING_CANDIDATES.join(' / ') + '；实际来源=' + String(recordingSource),
  );
  for (const name of REQUIRED_EXPORTS) {
    assert.equal(typeof recordingMod[name], 'function', name + ' 必须导出为函数；来源=' + String(recordingSource));
  }
});

// =====================================================================================
// a) start→finish 落库：start 不写笔记；note 带 calendarEntryId；list 读回 text/at
// =====================================================================================
test('O9-a｜start→finish 落库：start 只开会话不写笔记；finish 返回关联条目笔记；list 读回 noteId/text/at', async () => {
  await recordingApi();
  const actor = 'o9-a-alice';
  const entry = createEntry(actor, '产品评审会（到点提醒）', NOW + 10 * MINUTE);

  const before = assertListOk(await callList({ actor }, '未录音前列表'), '未录音前列表');
  assert.deepEqual(before.items, [], '未录音前必须零笔记（不得编造）');

  const session = assertStartOk(
    await callStart({ actor, calendarEntryId: entry.id, now: NOW }, '开始录音'),
    { calendarEntryId: entry.id, now: NOW },
    '开始录音',
  );

  const afterStart = assertListOk(await callList({ actor }, 'start 后列表'), 'start 后列表');
  assert.deepEqual(afterStart.items, [], 'start 只开启录音会话，不得提前落库笔记（录音在 finish 后保存）');

  const at = NOW + 2 * MINUTE;
  const finished = await callFinish(
    { actor, sessionId: session.id, text: '  会议结论：周五前出原型对照稿  ', at },
    '结束录音',
  );
  const note = assertFinishOk(
    finished,
    { calendarEntryId: entry.id, text: '会议结论：周五前出原型对照稿', at },
    '结束录音',
  );

  const list = assertListOk(await callList({ actor }, '落库后列表'), '落库后列表');
  assert.equal(list.items.length, 1, 'finish 后必须恰有 1 条录音笔记，实际=' + preview(list.items));
  const item = list.items[0];
  assert.equal(item.noteId, note.id, 'list.noteId 必须等于 finish 返回的 note.id（同一笔记）');
  assert.equal(item.calendarEntryId, entry.id, '笔记必须关联日历条目（对照键），实际=' + preview(item.calendarEntryId));
  assert.equal(item.text, '会议结论：周五前出原型对照稿', 'list 必须原样回读录音内容（trim 后 text）');
  assert.equal(item.at, at, 'list 必须原样回读录音时间（at）');

  // 同 actor 同 now 再 start → 必须是不同会话（多次录音入口）
  const session2 = assertStartOk(
    await callStart({ actor, calendarEntryId: entry.id, now: NOW }, '第二次开始录音'),
    { calendarEntryId: entry.id, now: NOW },
    '第二次开始录音',
  );
  assert.notEqual(session2.id, session.id, '每次 start 必须产生唯一 session.id');
  const listAgain = assertListOk(await callList({ actor }, '第二次 start 后列表'), '第二次 start 后列表');
  assert.equal(listAgain.items.length, 1, '未 finish 的新会话不得产生第二条笔记');
});

// =====================================================================================
// b) 回放对照：按条目过滤读回；标题 ↔ 内容/时间可对照；未录音/未知条目不编造
// =====================================================================================
test('O9-b｜回放对照：按 calendarEntryId 读回录音（text/at 精确）+ 条目 id 可解析回标题；空集不编造', async () => {
  await recordingApi();
  const actor = 'o9-b-alice';
  const entryA = createEntry(actor, '与设计对齐原型范围', NOW + 30 * MINUTE);
  const entryB = createEntry(actor, '周会复盘', NOW + 3 * HOUR);
  const idle = createEntry(actor, '未录音的条目', NOW + DAY);

  const records = [
    { entry: entryA, startAt: NOW, text: '范围对齐：录音入口放在提醒里', at: NOW + MINUTE },
    { entry: entryA, startAt: NOW + HOUR, text: '补充：回放对照要显示条目标题', at: NOW + HOUR + MINUTE },
    { entry: entryB, startAt: NOW + 2 * HOUR, text: '周会结论：下周三点验收', at: NOW + 2 * HOUR + 2 * MINUTE },
  ];
  const finishedNotes = [];
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i];
    const label = '录音#' + i;
    const session = assertStartOk(
      await callStart({ actor, calendarEntryId: record.entry.id, now: record.startAt }, label + ' start'),
      { calendarEntryId: record.entry.id, now: record.startAt },
      label + ' start',
    );
    const finished = await callFinish(
      { actor, sessionId: session.id, text: record.text, at: record.at },
      label + ' finish',
    );
    finishedNotes.push(
      assertFinishOk(
        finished,
        { calendarEntryId: record.entry.id, text: record.text, at: record.at },
        label + ' finish',
      ),
    );
  }

  const all = assertListOk(await callList({ actor }, '全部录音'), '全部录音');
  assert.equal(all.items.length, 3, '应读回 3 条录音笔记，实际=' + preview(all.items));
  const allNoteIds = new Set(all.items.map((item) => item.noteId));
  for (const note of finishedNotes) {
    assert.ok(allNoteIds.has(note.id), 'list 必须包含已保存录音 noteId=' + note.id);
  }

  const expectedA = records.filter((record) => record.entry === entryA).map((record) => ({ text: record.text, at: record.at }));
  const ofA = assertListOk(await callList({ actor, calendarEntryId: entryA.id }, '条目 A 录音'), '条目 A 录音');
  assert.equal(ofA.items.length, 2, '按条目 A 过滤应恰有 2 条录音，实际=' + preview(ofA.items));
  assert.ok(ofA.items.every((item) => item.calendarEntryId === entryA.id), '过滤结果不得混入其他条目');
  assert.deepEqual(byAt(ofA.items).map(compact), byAt(expectedA).map(compact), '条目 A 的录音内容/时间必须可精确对照');

  const expectedB = records.filter((record) => record.entry === entryB).map((record) => ({ text: record.text, at: record.at }));
  const ofB = assertListOk(await callList({ actor, calendarEntryId: entryB.id }, '条目 B 录音'), '条目 B 录音');
  assert.equal(ofB.items.length, 1, '按条目 B 过滤应恰有 1 条录音，实际=' + preview(ofB.items));
  assert.deepEqual(byAt(ofB.items).map(compact), byAt(expectedB).map(compact), '条目 B 的录音内容/时间必须可精确对照');

  // 回放对照：笔记的 calendarEntryId 是有效对照键，可解析回条目并取到标题
  const sampleItem = ofA.items.find((item) => item.noteId === finishedNotes[0].id);
  assert.ok(sampleItem, '条目 A 的录音必须包含首次 finish 的笔记');
  const sampleEntry = entryOf(actor, sampleItem.calendarEntryId);
  assert.ok(sampleEntry, '笔记的 calendarEntryId 必须能解析回存在的日历条目，实际=' + preview(sampleItem.calendarEntryId));
  assert.equal(sampleEntry.title, '与设计对齐原型范围', '回放对照：条目标题 ↔ 录音笔记应可关联');

  // 未录音条目 / 未知条目：空列表，不编造、不报错
  const idleList = assertListOk(await callList({ actor, calendarEntryId: idle.id }, '未录音条目'), '未录音条目');
  assert.deepEqual(idleList.items, [], '未录音条目必须返回空列表（不编造录音）');
  const unknownList = assertListOk(
    await callList({ actor, calendarEntryId: 'cal-unknown-' + NOW }, '未知条目'),
    '未知条目',
  );
  assert.deepEqual(unknownList.items, [], '未知 calendarEntryId 过滤返回空列表（读接口不报错、不泄漏）');
});

// =====================================================================================
// c) 不存在的日历条目 → 显式 entry_not_found（不静默、不半写）
// =====================================================================================
test('O9-c｜不存在的日历条目 → 显式 entry_not_found（不静默）；幽灵会话 finish → session_not_found', async () => {
  await recordingApi();
  const actor = 'o9-c-alice';
  const ghostEntryId = 'cal-ghost-' + NOW;

  const result = await callStart({ actor, calendarEntryId: ghostEntryId, now: NOW }, '幽灵条目 start');
  assertFail(result, 'calendar_recording.entry_not_found', '幽灵条目 start');

  const afterStart = assertListOk(await callList({ actor }, '失败 start 后列表'), '失败 start 后列表');
  assert.deepEqual(afterStart.items, [], '失败的 start 不得写入任何录音笔记（不半写）');

  const ghostFinish = await callFinish(
    { actor, sessionId: 'o9-session-ghost-' + NOW, text: '无源之录音', at: NOW },
    '幽灵会话 finish',
  );
  assertFail(ghostFinish, 'calendar_recording.session_not_found', '幽灵会话 finish');

  const afterFinish = assertListOk(await callList({ actor }, '失败 finish 后列表'), '失败 finish 后列表');
  assert.deepEqual(afterFinish.items, [], '幽灵会话 finish 不得落库任何笔记');
});

// =====================================================================================
// d) actor 隔离：A 的录音 B 不可见；B 冒用 A 的条目/会话显式失败且 A 数据不变
// =====================================================================================
test('O9-d｜actor 隔离：A 的录音 B 不可见；B 冒用 A 的条目/会话均失败且 A 数据原样；B 自己录音正常', async () => {
  await recordingApi();
  const actorA = 'o9-d-alice';
  const actorB = 'o9-d-bob';
  const entryA = createEntry(actorA, 'A 的私密日程', NOW + 10 * MINUTE);

  const sessionA = assertStartOk(
    await callStart({ actor: actorA, calendarEntryId: entryA.id, now: NOW }, 'A start'),
    { calendarEntryId: entryA.id, now: NOW },
    'A start',
  );

  // B 在 A 尚未 finish 时冒用会话 → session_not_found（不是「已完成」语义）
  const stealSession = await callFinish(
    { actor: actorB, sessionId: sessionA.id, text: 'B 冒领 A 的录音', at: NOW + MINUTE },
    'B 冒用 A 会话',
  );
  assertFail(stealSession, 'calendar_recording.session_not_found', 'B 冒用 A 会话');

  const atA = NOW + 2 * MINUTE;
  const noteA = assertFinishOk(
    await callFinish({ actor: actorA, sessionId: sessionA.id, text: 'A 的私密录音内容', at: atA }, 'A finish'),
    { calendarEntryId: entryA.id, text: 'A 的私密录音内容', at: atA },
    'A finish',
  );

  const bList = assertListOk(await callList({ actor: actorB }, 'B 列表'), 'B 列表');
  assert.deepEqual(bList.items, [], 'B 不得看见 A 的录音笔记（actor 隔离），实际=' + preview(bList.items));

  // B 用 A 的日历条目 start → entry_not_found（不泄漏他人条目是否存在）
  const bStart = await callStart({ actor: actorB, calendarEntryId: entryA.id, now: NOW }, 'B 用 A 条目 start');
  assertFail(bStart, 'calendar_recording.entry_not_found', 'B 用 A 条目 start');

  // 隔离不误伤：B 自己的条目 + 录音正常
  const entryB = createEntry(actorB, 'B 自己的日程', NOW + 20 * MINUTE);
  const sessionB = assertStartOk(
    await callStart({ actor: actorB, calendarEntryId: entryB.id, now: NOW + 3 * MINUTE }, 'B start'),
    { calendarEntryId: entryB.id, now: NOW + 3 * MINUTE },
    'B start',
  );
  const atB = NOW + 4 * MINUTE;
  const noteB = assertFinishOk(
    await callFinish({ actor: actorB, sessionId: sessionB.id, text: 'B 自己的录音', at: atB }, 'B finish'),
    { calendarEntryId: entryB.id, text: 'B 自己的录音', at: atB },
    'B finish',
  );

  // A 的数据仍原样（B 的失败尝试没有改动它）
  const aList = assertListOk(await callList({ actor: actorA }, 'A 最终列表'), 'A 最终列表');
  assert.equal(aList.items.length, 1, 'A 必须恰有 1 条录音，实际=' + preview(aList.items));
  assert.equal(aList.items[0].noteId, noteA.id, 'A 的笔记 id 必须原样不变');
  assert.equal(aList.items[0].calendarEntryId, entryA.id, 'A 的笔记关联条目必须原样不变');
  assert.equal(aList.items[0].text, 'A 的私密录音内容', 'A 的录音内容必须原样不变');
  assert.equal(aList.items[0].at, atA, 'A 的录音时间必须原样不变');

  const bList2 = assertListOk(await callList({ actor: actorB }, 'B 最终列表'), 'B 最终列表');
  assert.deepEqual(bList2.items.map((item) => item.noteId), [noteB.id], 'B 只能看见自己的录音');
});

// =====================================================================================
// e) 失败显式 + 一次性会话：非法 actor/入参 → calendar_recording.*；重复 finish → not_found
// =====================================================================================
test('O9-e｜失败显式：非法 actor/入参 → calendar_recording.* 码不抛异常；同 session 只能 finish 一次', async () => {
  await recordingApi();
  const actor = 'o9-e-alice';
  const entry = createEntry(actor, '失败路径条目', NOW);

  const startCases = [
    { label: 'start actor 空串', args: { actor: '', calendarEntryId: entry.id, now: NOW }, code: 'calendar_recording.invalid_actor' },
    { label: 'start actor 空白串', args: { actor: '   ', calendarEntryId: entry.id, now: NOW }, code: 'calendar_recording.invalid_actor' },
    { label: 'start 缺失 actor', args: { calendarEntryId: entry.id, now: NOW }, code: 'calendar_recording.invalid_actor' },
    { label: 'start calendarEntryId 缺失', args: { actor, now: NOW }, code: 'calendar_recording.invalid_input' },
    { label: 'start calendarEntryId 空串', args: { actor, calendarEntryId: '', now: NOW }, code: 'calendar_recording.invalid_input' },
    { label: 'start calendarEntryId 非字符串', args: { actor, calendarEntryId: 123, now: NOW }, code: 'calendar_recording.invalid_input' },
    { label: 'start now NaN', args: { actor, calendarEntryId: entry.id, now: NaN }, code: 'calendar_recording.invalid_input' },
    { label: 'start now 缺失', args: { actor, calendarEntryId: entry.id }, code: 'calendar_recording.invalid_input' },
    { label: 'start now 字符串', args: { actor, calendarEntryId: entry.id, now: '2026-12-01T12:00:00Z' }, code: 'calendar_recording.invalid_input' },
  ];
  for (const item of startCases) {
    assertFail(await callStart(item.args, item.label), item.code, item.label);
  }
  assert.deepEqual(
    assertListOk(await callList({ actor }, '非法 start 后列表'), '非法 start 后列表').items,
    [],
    '非法 start 不得写入任何录音笔记',
  );

  // finish 入参校验：先开一个真实会话，再打非法入参（失败不得落库）
  const validationSession = assertStartOk(
    await callStart({ actor, calendarEntryId: entry.id, now: NOW + 500 }, '校验用会话 start'),
    { calendarEntryId: entry.id, now: NOW + 500 },
    '校验用会话 start',
  );
  const finishCases = [
    { label: 'finish 缺失 actor', args: { sessionId: validationSession.id, text: 'x', at: NOW + 600 }, code: 'calendar_recording.invalid_actor' },
    { label: 'finish actor 空白串', args: { actor: '   ', sessionId: validationSession.id, text: 'x', at: NOW + 600 }, code: 'calendar_recording.invalid_actor' },
    { label: 'finish text 空串', args: { actor, sessionId: validationSession.id, text: '', at: NOW + 600 }, code: 'calendar_recording.invalid_input' },
    { label: 'finish text 空白串', args: { actor, sessionId: validationSession.id, text: '   ', at: NOW + 600 }, code: 'calendar_recording.invalid_input' },
    { label: 'finish text 非字符串', args: { actor, sessionId: validationSession.id, text: 123, at: NOW + 600 }, code: 'calendar_recording.invalid_input' },
    { label: 'finish sessionId 缺失', args: { actor, text: 'x', at: NOW + 600 }, code: 'calendar_recording.invalid_input' },
    { label: 'finish sessionId 空串', args: { actor, sessionId: '', text: 'x', at: NOW + 600 }, code: 'calendar_recording.invalid_input' },
    { label: 'finish at NaN', args: { actor, sessionId: validationSession.id, text: 'x', at: NaN }, code: 'calendar_recording.invalid_input' },
    { label: 'finish at 缺失', args: { actor, sessionId: validationSession.id, text: 'x' }, code: 'calendar_recording.invalid_input' },
    { label: 'finish at 字符串', args: { actor, sessionId: validationSession.id, text: 'x', at: '2026-12-01T12:01:00Z' }, code: 'calendar_recording.invalid_input' },
  ];
  for (const item of finishCases) {
    assertFail(await callFinish(item.args, item.label), item.code, item.label);
  }
  assert.deepEqual(
    assertListOk(await callList({ actor }, '非法 finish 后列表'), '非法 finish 后列表').items,
    [],
    '非法 finish 不得写入任何录音笔记',
  );
  assertFail(await callList({}, 'list 缺 actor'), 'calendar_recording.invalid_actor', 'list 缺 actor');

  // 一次性会话：同 sessionId 第二次 finish → session_not_found，且不得覆盖第一条笔记
  const session = assertStartOk(
    await callStart({ actor, calendarEntryId: entry.id, now: NOW + 1000 }, '一次性会话 start'),
    { calendarEntryId: entry.id, now: NOW + 1000 },
    '一次性会话 start',
  );
  const at = NOW + 2000;
  const first = assertFinishOk(
    await callFinish({ actor, sessionId: session.id, text: '只允许一次', at }, '第一次 finish'),
    { calendarEntryId: entry.id, text: '只允许一次', at },
    '第一次 finish',
  );
  const second = await callFinish(
    { actor, sessionId: session.id, text: '重复 finish 不得覆盖', at: at + 1000 },
    '第二次 finish',
  );
  assertFail(second, 'calendar_recording.session_not_found', '第二次 finish');

  const finalList = assertListOk(await callList({ actor }, '一次性会话列表'), '一次性会话列表');
  assert.equal(finalList.items.length, 1, '重复 finish 不得新增笔记，实际=' + preview(finalList.items));
  assert.equal(finalList.items[0].noteId, first.id, '第一条笔记 id 不得被覆盖');
  assert.equal(finalList.items[0].text, '只允许一次', '第一条笔记内容不得被覆盖');
  assert.equal(finalList.items[0].at, at, '第一条笔记时间不得被覆盖');
});

// =====================================================================================
// f) 回归护栏（应恒绿）：既有 voiceNotes B2 + calendarStore C1 语义不变
// =====================================================================================
test('O9-f｜回归护栏（应恒绿）：saveVoiceNote/listVoiceNotes + calendarStore CRUD 语义不变', () => {
  // B2 语音笔记：独立临时文件，不依赖录音域；幂等 + 隔离 + trim 语义不变
  const voiceEnv = { TOMORROW_VOICE_NOTES_PATH: path.join(dir, 'baseline-voice-notes.json') };
  const saved = saveVoiceNote({
    actor: 'o9-f-user',
    text: '通用语音笔记基线',
    operationId: 'op-o9-f',
    env: voiceEnv,
    now: NOW,
  });
  assert.equal(saved.ok, true, '既有 saveVoiceNote 必须仍可用，实际=' + preview(saved));
  assert.equal(saved.created, true, '首次保存 created:true');
  assert.equal(saved.note.text, '通用语音笔记基线', '既有 trim/保存语义不变');
  assert.equal(saved.note.at, NOW, '既有 at=now 语义不变');
  const replay = saveVoiceNote({
    actor: 'o9-f-user',
    text: '通用语音笔记基线',
    operationId: 'op-o9-f',
    env: voiceEnv,
    now: NOW,
  });
  assert.equal(replay.created, false, '同 operationId 重放 created:false（幂等）语义不变');
  assert.equal(replay.note.id, saved.note.id, '稳定笔记 id 语义不变');
  assert.equal(listVoiceNotes({ actor: 'o9-f-user', env: voiceEnv }).items.length, 1, '既有列表读回语义不变');
  assert.equal(listVoiceNotes({ actor: 'o9-f-other', env: voiceEnv }).items.length, 0, '既有 actor 隔离语义不变');

  // C1 日历条目：独立临时文件；CRUD + actor 隔离语义不变
  const calPath = path.join(dir, 'baseline-calendar.json');
  const store = createCalendarStore({ filePath: calPath, now: () => NOW });
  const created = store.create({ actor: 'o9-f-user', title: '基线日程', startAt: iso(NOW) });
  assert.equal(created.ok, true, '既有 calendarStore.create 必须仍可用，实际=' + preview(created));
  assert.equal(store.get({ actor: 'o9-f-user', id: created.entry.id }).title, '基线日程', '既有 get 语义不变');
  assert.equal(store.list({ actor: 'o9-f-user' }).length, 1, '既有 list 语义不变');
  assert.equal(store.list({ actor: 'o9-f-other' }).length, 0, '既有日历 actor 隔离语义不变');
  assert.equal(store.remove({ actor: 'o9-f-user', id: created.entry.id }).removed, true, '既有 remove 语义不变');
});
