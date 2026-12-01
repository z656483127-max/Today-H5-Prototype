// 记忆抽取「待确认队列」（gateway 接线 · 2026-11-30）
// 记忆抽取模型/规则产出的候选先落这里，等用户确认（确认→POST /api/tomorrow/memory 落库；不对→移除）。
// 设计约束：候选不自动落库；队列只存"待确认"，已确认/已否决即删；同一文本去重。
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { persistStateAtomic } from './feedback.js';
import { withFileLock } from './fileLock.js';

const DATA_DIR = process.env.STORE_DATA_DIR || process.env.LEGACY_STORE_DIR || path.join(process.cwd(), '.data');
const FILE = process.env.TOMORROW_EXTRACT_PATH || path.join(DATA_DIR, 'extract-pending.json');

const CAP_PER_ACTOR = 100;

function read() {
  try {
    const state = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (state?.version !== 1 || !Array.isArray(state.pending) ||
        !state.pending.every(p => p && typeof p.actor === 'string' && p.actor &&
          typeof p.id === 'string' && p.id && typeof p.text === 'string')) {
      throw new Error('候选存储格式或版本不受支持');
    }
    const keys = state.pending.map(p => JSON.stringify([p.actor, p.id]));
    if (new Set(keys).size !== keys.length) throw new Error('候选编号重复');
    return state;
  } catch (error) {
    if (error.code === 'ENOENT') return { version: 1, pending: [] };
    throw error;
  }
}

function mutate(change) {
  try {
    return withFileLock(FILE, () => {
      const state = read();
      const result = change(state);
      const write = persistStateAtomic(FILE, state);
      if (!write.ok) throw new Error(write.message);
      return result;
    });
  } catch (error) {
    return { ok: false, code: 'extract.storage_error',
      message: error.code === 'EEXIST' ? '候选存储正忙，请重试' : '候选存储不可用，未保存更改' };
  }
}

export function listPending(actor, { limit = 20 } = {}) {
  if (!actor) return [];
  return read().pending.filter((p) => p.actor === actor).slice(-limit).reverse();
}

export function addPending(actor, facts, { originText = '' } = {}) {
  if (!actor || !Array.isArray(facts) || !facts.length) return { ok: true, added: 0 };
  return mutate(state => appendCandidates(state, actor, facts, originText));
}

function appendCandidates(state, actor, facts, originText) {
  const nowIso = new Date().toISOString();
  let added = 0;
  for (const f of facts) {
    const text = String((f && f.text) || '').trim();
    if (!text) continue;
    const scope = f.scope || 'global';
    const subject = ['self', 'agent', 'other'].includes(f.subject) ? f.subject : 'self';
    const type = f.type === 'taboo' ? 'taboo' : 'fact';
    const existing = state.pending.find(p => p.actor === actor && p.text === text &&
      (p.scope || 'global') === scope && (p.subject || 'self') === subject);
    // A later explicit "别再提" must survive an earlier ordinary extraction of the same text.
    if (existing && (type !== 'taboo' || existing.type === 'taboo')) continue;
    const candidate = {
      id: existing?.id || 'ex-' + randomUUID(),
      actor,
      text,
      type,
      scope,
      domain: f.domain || null,
      subject,
      certainty: ['stated', 'confirmed', 'inferred'].includes(f.certainty) ? f.certainty : 'inferred',
      source: f.source || '对话抽取（待确认）',
      originText: String(originText || '').slice(0, 500),
      at: nowIso,
    };
    if (existing) state.pending.splice(state.pending.indexOf(existing), 1);
    else added++;
    state.pending.push(candidate);
  }
  const owned = state.pending.filter(p => p.actor === actor);
  if (owned.length > CAP_PER_ACTOR) {
    const keep = new Set(owned.slice(-CAP_PER_ACTOR));
    state.pending = state.pending.filter(p => p.actor !== actor || keep.has(p));
  }
  return { ok: true, added };
}

export function removePending(actor, id) {
  return mutate(state => {
    const before = state.pending.length;
    state.pending = state.pending.filter((p) => !(p.actor === actor && p.id === id));
    return { ok: true, removed: before !== state.pending.length };
  });
}

export function clearPending(actor) {
  return mutate(state => {
    state.pending = state.pending.filter((p) => p.actor !== actor);
    return { ok: true };
  });
}
