import fs from 'node:fs';
import path from 'node:path';
import { persistStateAtomic } from './feedback.js';
import { hash16 } from './events/identity.js';

export const VOICE_NOTES_VERSION = 1;

export function resolveVoiceNotesPath(env = process.env) {
  if (env.TOMORROW_VOICE_NOTES_PATH) return env.TOMORROW_VOICE_NOTES_PATH;
  const dataDir = env.STORE_DATA_DIR || path.join(process.cwd(), 'data');
  return path.join(dataDir, 'voice-notes.json');
}

function loadState(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const j = JSON.parse(raw);
    if (!j || j.version !== VOICE_NOTES_VERSION || !j.actors || typeof j.actors !== 'object' || Array.isArray(j.actors) || Object.values(j.actors).some(list => !Array.isArray(list))) return { ok: false, error: 'invalid store' };
    return { ok: true, state: j };
  } catch (e) {
    if (e && e.code === 'ENOENT') return { ok: true, state: { version: VOICE_NOTES_VERSION, actors: {} } };
    return { ok: false, error: String((e && e.message) || e) };
  }
}

function tx(filePath, fn) {
  const lock = filePath + '.lock';
  let fd = null;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fd = fs.openSync(lock, 'wx');
    try { fs.writeSync(fd, String(process.pid)); } catch (_) {}
    const cur = loadState(filePath);
    if (!cur.ok) return { ok: false, code: 'storage_error' };
    const r = fn(cur.state);
    if (!r.ok) return r;
    if (!r.created) return r;
    const w = persistStateAtomic(filePath, cur.state);
    return w.ok ? r : { ok: false, code: 'storage_error' };
  } catch {
    return { ok: false, code: 'storage_error' };
  } finally {
    if (fd !== null) { try { fs.closeSync(fd); } catch (_) {} try { fs.unlinkSync(lock); } catch (_) {} }
  }
}

function notesFor(state, actor) {
  return Object.hasOwn(state.actors, actor) ? state.actors[actor] : [];
}

// 稳定 ID：同 actor + 同 operationId → 同 ID（幂等基础）
export function voiceNoteIdOf({ actor, operationId } = {}) {
  return 'voice-' + hash16('voice|' + String(actor || '') + '|' + String(operationId || ''));
}

// Decide against the latest actor partition while holding the existing exclusive lock.
export function appendConfirmedNote({ actor, filePath }, decide) {
  return tx(filePath, (state) => {
    const notes = notesFor(state, actor);
    const result = decide(notes);
    if (result.ok && result.created) state.actors = { ...state.actors, [actor]: [result.note, ...notes] };
    return result;
  });
}

export function readVoiceNotes({ actor, filePath }, count) {
  const cur = loadState(filePath);
  if (!cur.ok) return { ok: false, code: 'storage_error' };
  return { ok: true, items: notesFor(cur.state, actor).slice(0, count) };
}

// Clear only one owner's confirmed notes under the same lock used by appends.
export function clearConfirmedNotes({ actor, filePath }) {
  if (typeof actor !== 'string' || !actor.trim()) return { ok: false, code: 'invalid_actor' };
  return tx(filePath, (state) => {
    const removed = notesFor(state, actor).length;
    if (!removed) return { ok: true, created: false, removed: 0 };
    state.actors = { ...state.actors, [actor]: [] };
    return { ok: true, created: true, removed };
  });
}
