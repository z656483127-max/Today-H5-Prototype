// B1b #44 关系库（规则版）：节点=人/事/主题；边=关系，三层 kind × 三层 depth。
// kind：fact（事实，不衰减）/ intent（意图）/ dynamic（动态，随时间衰减）
// depth：core（核心）/ peripheral（周边）/ stranger（陌生）
// JSON 域存储（与 memory.json 同模式：文件锁 + 原子写）；纯函数层：decayEdge / 校验 / 常量。
// 口径：规则版演示——强度=累计证据计数（upsert 递增）；衰减只作用于 dynamic 边（乘 factor）；不冒充 user_state 推断。
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {persistStateAtomic} from './feedback.js';

export const RELATION_KINDS = ['fact', 'intent', 'dynamic'];
export const RELATION_DEPTHS = ['core', 'peripheral', 'stranger'];
// KG-04 来源：model=模型抽取 / rule=规则版 / manual=关系页手建（用户编辑也算 manual）。
export const RELATION_ORIGINS = ['model', 'rule', 'manual'];
const LABEL_MAX = 20;
const LABEL_HISTORY_MAX = 10;
const validActor = actor => typeof actor === 'string' && !!actor.trim();
const fail = (code, message) => ({ ok: false, object: 'error', code, message });

export function normalizeNode(v) { return typeof v === 'string' ? v.trim() : ''; }
function validLabelHistory(history) {
  return Array.isArray(history) && history.length <= LABEL_HISTORY_MAX && history.every((h) =>
    h && typeof h === 'object' && typeof h.label === 'string' && h.label.length <= LABEL_MAX &&
    (h.at === undefined || Number.isFinite(h.at)));
}
export function validEdgeInput(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return false;
  if (!normalizeNode(b.from) || !normalizeNode(b.to) || b.from.length > 200 || b.to.length > 200) return false;
  if (!RELATION_KINDS.includes(b.kind) || !RELATION_DEPTHS.includes(b.depth)) return false;
  if (b.strength !== undefined && (!Number.isFinite(b.strength) || b.strength <= 0)) return false;
  if (b.label !== undefined && (typeof b.label !== 'string' || b.label.length > LABEL_MAX)) return false;
  // KG-04：来源与叫法历史（旧边没有这两个字段 = 合法，读时用 originOf 推断）
  if (b.origin !== undefined && !RELATION_ORIGINS.includes(b.origin)) return false;
  if (b.labelHistory !== undefined && !validLabelHistory(b.labelHistory)) return false;
  return true;
}

// 纯函数：动态边按 factor 衰减（0<factor<1）；fact/intent 不衰减（原样返回）；非法输入 null。
export function decayEdge(edge, { factor, now = Date.now() } = {}) {
  if (!edge || typeof edge !== 'object') return null;
  const f = Number(factor);
  if (!Number.isFinite(f) || f <= 0 || f >= 1) return null;
  if (edge.kind !== 'dynamic') return edge;
  return { ...edge, strength: Math.max(0, edge.strength * f), updatedAt: now };
}

// ---------- 并发写锁（与 feedback.js 同模式：O_EXCL 锁 + PID/stale 清理；写入复用 persistStateAtomic 的 tmp+fsync+rename） ----------
function isStaleLock(lockPath) {
  try {
    const raw = fs.readFileSync(lockPath, 'utf8').trim();
    const pid = parseInt(raw, 10);
    if (!Number.isInteger(pid) || pid <= 0) return true;
    try { process.kill(pid, 0); return false; } catch (e) { return e && e.code === 'ESRCH'; }
  } catch (_) {
    return true;
  }
}

function withWriteLock(filePath, fn) {
  const lockPath = filePath + '.lock';
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  let fd = null;
  for (let attempt = 0; attempt < 200; attempt += 1) {
    try {
      fd = fs.openSync(lockPath, 'wx');
      break;
    } catch (e) {
      if (!e || e.code !== 'EEXIST') throw e;
      if (isStaleLock(lockPath)) {
        try { fs.unlinkSync(lockPath); } catch (_) {}
        continue;
      }
      const until = Date.now() + 5;
      while (Date.now() < until) { /* 短暂等待锁释放 */ }
    }
  }
  if (fd === null) throw new Error('relations busy (lock held)');
  try {
    try { fs.writeFileSync(fd, String(process.pid), 'utf8'); } catch (_) {}
    return fn();
  } finally {
    try { fs.closeSync(fd); } catch (_) {}
    try { fs.unlinkSync(lockPath); } catch (_) {}
  }
}

export function createRelationStore({ filePath = process.env.TOMORROW_RELATIONS_PATH || path.join(process.env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'relations.json'), now = Date.now } = {}) {
  function read() {
    if (!fs.existsSync(filePath)) return { version: 1, edges: [] };
    const x = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (x.version !== 1 || !Array.isArray(x.edges) || x.edges.some(e => !e || typeof e.id !== 'string' || typeof e.actor !== 'string' || !validEdgeInput(e))) throw Error('invalid relations store');
    return x;
  }
  function transaction(fn) {
    try {
      return withWriteLock(filePath, () => {
        const state = read();
        const r = fn(state);
        if (!r.ok) return r;
        const w = persistStateAtomic(filePath, state);
        return w.ok ? r : fail('storage_error', w.message);
      });
    } catch (e) {
      return fail('storage_error', 'relations busy: ' + String((e && e.message) || e));
    }
  }
  const sameEdge = (e, b) => e.from === b.from && e.to === b.to && e.kind === b.kind && e.depth === b.depth;
  return {
    upsert(actor, b) {
      if (!validActor(actor)) return fail('invalid_input', 'actor required');
      if (!validEdgeInput(b)) return fail('invalid_input', 'invalid relation edge (from/to/kind/depth required)');
      const inc = b.strength !== undefined ? b.strength : 1;
      return transaction(s => {
        const from = normalizeNode(b.from), to = normalizeNode(b.to);
        const old = s.edges.find(e => e.actor === actor && sameEdge(e, { ...b, from, to }));
        if (old) {
          old.strength = Math.round((old.strength + inc) * 1000) / 1000;
          old.updatedAt = now();
          if (b.label) {
            const next = b.label.trim();
            // KG-04：叫法变更保留历史（最多 10 条），不丢旧叫法（research §4-问题5 解法3）；来源不覆盖。
            if (old.label && next && old.label !== next) {
              old.labelHistory = [...(Array.isArray(old.labelHistory) ? old.labelHistory : []), { label: old.label, at: old.updatedAt }].slice(-LABEL_HISTORY_MAX);
            }
            old.label = next;
          }
          return { ok: true, edge: { ...old }, created: false };
        }
        const origin = RELATION_ORIGINS.includes(b.origin) ? b.origin : 'manual';
        const edge = { id: 'rel-' + randomUUID(), actor, from, to, kind: b.kind, depth: b.depth, strength: Math.round(inc * 1000) / 1000, updatedAt: now(), origin, ...(b.label ? { label: b.label.trim() } : {}) };
        s.edges.push(edge);
        return { ok: true, edge: { ...edge }, created: true };
      });
    },
    decay(actor, { from, to, kind, depth, factor }) {
      if (!validActor(actor)) return fail('invalid_input', 'actor required');
      const f = Number(factor);
      if (!Number.isFinite(f) || f <= 0 || f >= 1) return fail('invalid_input', 'factor must be in (0,1)');
      const key = { from: normalizeNode(from), to: normalizeNode(to), kind, depth };
      if (!validEdgeInput(key)) return fail('invalid_input', 'invalid relation edge');
      return transaction(s => {
        const old = s.edges.find(e => e.actor === actor && sameEdge(e, key));
        if (!old) return fail('not_found', 'relation edge not found');
        const was = old.strength;
        const next = decayEdge(old, { factor: f, now: now() });
        if (next === old) return { ok: true, edge: { ...old }, decayed: false, reason: '非动态边不衰减' };
        old.strength = next.strength; old.updatedAt = next.updatedAt;
        return { ok: true, edge: { ...old }, decayed: true, before: was, after: old.strength };
      });
    },
    revoke(actor, b) {
      if (!validActor(actor)) return fail('invalid_input', 'actor required');
      if (!validEdgeInput(b)) return fail('invalid_input', 'invalid relation edge');
      return transaction(s => {
        const from = normalizeNode(b.from), to = normalizeNode(b.to);
        const old = s.edges.find(e => e.actor === actor && sameEdge(e, { ...b, from, to }));
        if (!old) return fail('not_found', 'relation edge not found');
        s.edges = s.edges.filter(e => e !== old);
        return { ok: true, removed: old.id };
      });
    },
    listByDepth(actor, depth) {
      if (!validActor(actor)) return fail('invalid_input', 'actor required');
      if (!RELATION_DEPTHS.includes(depth)) return fail('invalid_input', 'invalid depth');
      try { return { ok: true, items: read().edges.filter(e => e.actor === actor && e.depth === depth) }; }
      catch (e) { return fail('storage_error', e.message); }
    },
    grouped(actor) {
      if (!validActor(actor)) return fail('invalid_input', 'actor required');
      try {
        const edges = read().edges.filter(e => e.actor === actor);
        const groups = { core: [], peripheral: [], stranger: [] };
        edges.forEach(e => groups[e.depth].push(e));
        return { ok: true, groups, counts: { core: groups.core.length, peripheral: groups.peripheral.length, stranger: groups.stranger.length }, total: edges.length };
      } catch (e) { return fail('storage_error', e.message); }
    },
    relatedTo(actor, subject) {
      if (!validActor(actor)) return fail('invalid_input', 'actor required');
      const s = normalizeNode(subject);
      if (!s) return fail('invalid_input', 'subject required');
      try {
        const edges = read().edges.filter(e => e.actor === actor && (e.from === s || e.to === s));
        const byDepth = { core: [], peripheral: [], stranger: [] };
        edges.forEach(e => byDepth[e.depth].push(e));
        return { ok: true, subject: s, edges, byDepth, counts: { core: byDepth.core.length, peripheral: byDepth.peripheral.length, stranger: byDepth.stranger.length } };
      } catch (e) { return fail('storage_error', e.message); }
    },
  };
}
