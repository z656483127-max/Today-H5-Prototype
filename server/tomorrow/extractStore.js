// 记忆抽取「待确认队列」（gateway 接线 · 2026-11-30）
// 记忆抽取模型/规则产出的候选先落这里，等用户确认（确认→POST /api/tomorrow/memory 落库；不对→移除）。
// 设计约束：候选不自动落库；队列只存"待确认"，已确认/已否决即删；同一文本去重。
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const DATA_DIR = process.env.STORE_DATA_DIR || process.env.LEGACY_STORE_DIR || path.join(process.cwd(), '.data');
const FILE = process.env.TOMORROW_EXTRACT_PATH || path.join(DATA_DIR, 'extract-pending.json');

function read() {
  try {
    if (!fs.existsSync(FILE)) return { version: 1, pending: [] };
    const x = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return { version: 1, pending: Array.isArray(x.pending) ? x.pending : [] };
  } catch (_) {
    return { version: 1, pending: [] };
  }
}

function write(state) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = FILE + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, FILE);
}

export function listPending(actor, { limit = 20 } = {}) {
  if (!actor) return [];
  return read().pending.filter((p) => p.actor === actor).slice(-limit).reverse();
}

export function addPending(actor, facts, { originText = '' } = {}) {
  if (!actor || !Array.isArray(facts) || !facts.length) return { ok: true, added: 0 };
  const state = read();
  const nowIso = new Date().toISOString();
  let added = 0;
  for (const f of facts) {
    const text = String((f && f.text) || '').trim();
    if (!text) continue;
    // 同 actor 同文本已在队列 → 跳过（去重）
    if (state.pending.some((p) => p.actor === actor && p.text === text)) continue;
    state.pending.push({
      id: 'ex-' + randomUUID().slice(0, 12),
      actor,
      text,
      type: f.type === 'taboo' ? 'taboo' : 'fact',
      scope: f.scope || 'global',
      domain: f.domain || null,
      subject: ['self', 'agent', 'other'].includes(f.subject) ? f.subject : 'self',
      certainty: ['stated', 'confirmed', 'inferred'].includes(f.certainty) ? f.certainty : 'inferred',
      source: f.source || '对话抽取（待确认）',
      originText: String(originText || '').slice(0, 500),
      at: nowIso,
    });
    added++;
  }
  // 队列上限 100，超出丢最旧
  if (state.pending.length > 100) state.pending = state.pending.slice(-100);
  write(state);
  return { ok: true, added };
}

export function removePending(actor, id) {
  const state = read();
  const before = state.pending.length;
  state.pending = state.pending.filter((p) => !(p.actor === actor && p.id === id));
  write(state);
  return { ok: true, removed: before !== state.pending.length };
}

export function clearPending(actor) {
  const state = read();
  state.pending = state.pending.filter((p) => p.actor !== actor);
  write(state);
  return { ok: true };
}
