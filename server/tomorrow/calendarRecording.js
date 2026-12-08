// O9 · 日历录音（提醒 → 录音 → 对照）域 API（2026-12-02）
// 语义：日历条目到点提醒时开启一段「录音会话」；finish 把录音保存为语音笔记并关联该日历条目
//       （calendarEntryId 为回放对照键）；list 是回放对照的唯一读口（只返回本 actor 的录音笔记）。
// 约束：start 不写任何笔记；会话一次性（重复 finish / 跨 actor finish → session_not_found）；
//       失败 fail-closed（显式 {ok:false, code, message}，不抛异常、不半写）。
// 存储：会话为进程内短生命周期状态（录音时长内）；笔记随既有语音笔记库落盘（voiceNoteStore，幂等 + 原子写）。
// 不冻结：提醒 UI、麦克风/ASR 供应商、录音字节格式；笔记是否同时出现在通用 listVoiceNotes 属另案。
import { createHash } from 'node:crypto';
import { createCalendarStore } from './calendarStore.js';
import { appendConfirmedNote, readVoiceNotes, resolveVoiceNotesPath } from './voiceNoteStore.js';

export const CALENDAR_RECORDING_SOURCE = '日历 · 录音';

// 录音会话（id → {id, actor, calendarEntryId, startedAt}）；finish 成功后立即移除（一次性）。
const sessions = new Map();

const fail = (code, message) => ({ ok: false, code, message });
const invalidActor = () => fail('calendar_recording.invalid_actor', 'actor 必填且不能是空白字符串');
const invalidInput = (message) => fail('calendar_recording.invalid_input', message);
const entryNotFound = () => fail('calendar_recording.entry_not_found', '日历条目不存在或不属于该账号');
const sessionNotFound = () => fail('calendar_recording.session_not_found', '录音会话不存在、已结束或不属于该账号');

const validActor = (actor) => typeof actor === 'string' && actor.trim().length > 0;
const nonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0;
const finiteNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const digest16 = (value) => createHash('sha256').update(String(value), 'utf8').digest('hex').slice(0, 16);

function calendarStore() {
  return createCalendarStore();
}

function notesPath() {
  return resolveVoiceNotesPath();
}

// 提醒入口：开始一段录音会话。只校验条目归属，不写任何录音笔记。
export function startCalendarRecording({ actor, calendarEntryId, now } = {}) {
  if (!validActor(actor)) return invalidActor();
  if (!nonEmptyString(calendarEntryId)) return invalidInput('calendarEntryId 必须是非空字符串');
  if (!finiteNumber(now)) return invalidInput('now 必须是有限数字（epoch ms），不得读墙钟');
  let entry = null;
  try {
    entry = calendarStore().get({ actor, id: calendarEntryId });
  } catch (_) {
    entry = null;
  }
  if (!entry) return entryNotFound();
  const session = {
    id: 'calrec-session-' + digest16('calendar-recording-session|' + actor + '|' + calendarEntryId + '|' + now + '|' + Math.random().toString(36).slice(2)),
    actor,
    calendarEntryId,
    startedAt: now,
  };
  sessions.set(session.id, session);
  return { ok: true, session: { id: session.id, calendarEntryId: session.calendarEntryId, startedAt: session.startedAt } };
}

// 录音结束：保存为语音笔记并关联日历条目；会话一次性，成功后不可再次 finish、不得覆盖旧笔记。
export function finishCalendarRecording({ actor, sessionId, text, at } = {}) {
  if (!validActor(actor)) return invalidActor();
  if (!nonEmptyString(sessionId)) return invalidInput('sessionId 必须是非空字符串');
  if (typeof text !== 'string' || !text.trim()) return invalidInput('text 必须是非空字符串（录音转写正文）');
  if (!finiteNumber(at)) return invalidInput('at 必须是有限数字（epoch ms）');
  const session = sessions.get(sessionId);
  if (!session || session.actor !== actor) return sessionNotFound();
  const normalized = text.trim();
  const noteId = 'calrec-' + digest16('calendar-recording-note|' + actor + '|' + sessionId);
  const written = appendConfirmedNote({ actor, filePath: notesPath() }, (notes) => {
    const existing = notes.find((note) => note && note.id === noteId);
    if (existing) return { ok: true, created: false, note: existing };
    return {
      ok: true,
      created: true,
      note: {
        id: noteId,
        text: normalized,
        source: CALENDAR_RECORDING_SOURCE,
        at,
        calendarEntryId: session.calendarEntryId,
        sessionId,
      },
    };
  });
  if (!written || !written.ok) return fail('calendar_recording.storage_error', '录音笔记保存失败，请重试');
  sessions.delete(sessionId);
  const note = written.note;
  return { ok: true, note: { id: note.id, calendarEntryId: note.calendarEntryId, text: note.text, at: note.at } };
}

// 回放对照读口：只返回本 actor 的录音笔记；calendarEntryId 过滤；未知/未录音条目返回空列表（不编造）。
export function listCalendarRecordings({ actor, calendarEntryId } = {}) {
  if (!validActor(actor)) return invalidActor();
  if (calendarEntryId !== undefined && calendarEntryId !== null && !nonEmptyString(calendarEntryId)) {
    return invalidInput('calendarEntryId 必须是非空字符串（或缺省）');
  }
  const read = readVoiceNotes({ actor, filePath: notesPath() }, 500);
  if (!read || !read.ok) return fail('calendar_recording.storage_error', '录音笔记读取失败，请重试');
  const scoped = (read.items || []).filter((note) => note && typeof note.calendarEntryId === 'string' && note.calendarEntryId);
  const items = scoped
    .filter((note) => calendarEntryId === undefined || calendarEntryId === null || note.calendarEntryId === calendarEntryId)
    .map((note) => ({ noteId: note.id, calendarEntryId: note.calendarEntryId, text: note.text, at: note.at }))
    .filter((item) => nonEmptyString(item.noteId) && nonEmptyString(item.text) && finiteNumber(item.at));
  return { ok: true, items };
}
