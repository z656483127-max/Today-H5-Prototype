import {
  appendConfirmedNote, readVoiceNotes, resolveVoiceNotesPath, voiceNoteIdOf, VOICE_NOTES_VERSION,
} from '../voiceNoteStore.js';
import { recordVoiceTurn } from '../../store/eventCommands.js';

export { resolveVoiceNotesPath, voiceNoteIdOf, VOICE_NOTES_VERSION };

export const VOICE_NOTE_MAX = 2000;
const VOICE_NOTE_LIMIT = 200;
export const VOICE_NOTE_SOURCE = '语音 · 转写';

// 校验入参（纯函数，可测）
export function validVoiceNote(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  if (typeof input.text !== 'string' || !input.text.trim()) return false;
  if (input.text.length > VOICE_NOTE_MAX) return false;
  if (typeof input.operationId !== 'string' || !input.operationId.trim()) return false;
  if (input.operationId.length > 128) return false;
  return true;
}

// The user confirms this text explicitly. Replaying that confirmation is allowed
// even at capacity, and an operation cannot be reassigned to another transcript.
export function saveVoiceNote({ actor, text, operationId, env = process.env, now = Date.now() } = {}) {
  if (!actor) return { ok: false, code: 'invalid_input', message: '缺 actor' };
  if (!validVoiceNote({ text, operationId })) return { ok: false, code: 'invalid_input', message: 'text 非空 ≤2000 且 operationId 必填' };
  const id = voiceNoteIdOf({ actor, operationId });
  const saved = appendConfirmedNote({ actor, filePath: resolveVoiceNotesPath(env) }, (notes) => {
    const hit = notes.find((note) => note.id === id);
    const normalized = text.trim();
    if (hit) return hit.text === normalized
      ? { ok: true, created: false, note: hit }
      : { ok: false, code: 'operation_conflict' };
    if (notes.length >= VOICE_NOTE_LIMIT) return { ok: false, code: 'note_limit' };
    return { ok: true, created: true, note: { id, text: normalized, source: VOICE_NOTE_SOURCE, at: now } };
  });
  // P0-1：已确认的语音转写进事件层（channel=voice，voiceNoteId 为原文锚点，note id 幂等）。
  // 观察属于旁路：失败不影响已保存的笔记。
  if (saved.ok && saved.note) {
    try {
      recordVoiceTurn({ actor, voiceNoteId: saved.note.id, operationId, text: saved.note.text, occurredAt: saved.note.at });
    } catch { /* 事件观察失败不影响语音笔记主链 */ }
  }
  return saved;
}

export function listVoiceNotes({ actor, limit = 50, env = process.env } = {}) {
  const count = Math.max(1, Math.min(VOICE_NOTE_LIMIT, Number(limit) || 50));
  return readVoiceNotes({ actor, filePath: resolveVoiceNotesPath(env) }, count);
}
