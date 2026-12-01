// voiceNotes.js —— B2 语音笔记（转写→确认保存，独立域，不进 C5 自动注入）
// 契约（与 Codex 对齐）：
//   - 独立存储（voiceNotes.json，actor 分区），不写入 memory 全局事实 → 不会每轮注入
//   - source: '语音 · 转写' 供记忆页「语音」Tab 展示
//   - 稳定操作 ID：voice-<hash16('voice|'+actor+'|'+operationId)> → 重复确认只保存一条
//   - 取消/转写失败 = 不调用保存端点 = 零写入；失败显式（不静默）
// 红线：不编内容（只存用户确认过的转写原文）；失败显式。
import fs from 'node:fs';
import path from 'node:path';
import { persistStateAtomic } from './feedback.js';
import { hash16 } from './events/identity.js';

export const VOICE_NOTES_VERSION = 1;
export const VOICE_NOTE_MAX = 2000;
const VOICE_NOTE_LIMIT = 200;
export const VOICE_NOTE_SOURCE = '语音 · 转写';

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

// 校验入参（纯函数，可测）
export function validVoiceNote(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  if (typeof input.text !== 'string' || !input.text.trim()) return false;
  if (input.text.length > VOICE_NOTE_MAX) return false;
  if (typeof input.operationId !== 'string' || !input.operationId.trim()) return false;
  if (input.operationId.length > 128) return false;
  return true;
}

// 保存（显式确认后调用；幂等：同 operationId 重复调用不重复保存）
export function saveVoiceNote({ actor, text, operationId, env = process.env, now = Date.now() } = {}) {
  if (!actor) return { ok: false, code: 'invalid_input', message: '缺 actor' };
  if (!validVoiceNote({ text, operationId })) return { ok: false, code: 'invalid_input', message: 'text 非空 ≤2000 且 operationId 必填' };
  const id = voiceNoteIdOf({ actor, operationId });
  return tx(resolveVoiceNotesPath(env), (state) => {
    const list = notesFor(state, actor);
    const hit = list.find((n) => n.id === id);
    const normalized = text.trim();
    if (hit) return hit.text === normalized
      ? { ok: true, created: false, note: hit }
      : { ok: false, code: 'operation_conflict' };
    if (list.length >= VOICE_NOTE_LIMIT) return { ok: false, code: 'note_limit' };
    const note = { id, text: normalized, source: VOICE_NOTE_SOURCE, at: now };
    state.actors = { ...state.actors, [actor]: [note, ...list] };
    return { ok: true, created: true, note };
  });
}

// 读列表（按时间倒序）
export function listVoiceNotes({ actor, limit = 50, env = process.env } = {}) {
  const cur = loadState(resolveVoiceNotesPath(env));
  if (!cur.ok) return { ok: false, code: 'storage_error' };
  const list = notesFor(cur.state, actor);
  const n = Math.max(1, Math.min(VOICE_NOTE_LIMIT, Number(limit) || 50));
  return { ok: true, items: list.slice(0, n) };
}
