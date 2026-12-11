// B1b #44 关系库（规则版）：节点=人/事/主题；边=关系，三层 kind × 三层 depth。
// kind：fact（事实，不衰减）/ intent（意图）/ dynamic（动态，随时间衰减）
// depth：core（核心）/ peripheral（周边）/ stranger（陌生）
// JSON 域存储（与 memory.json 同模式：文件锁 + 原子写）；纯函数层：decayEdge / 校验 / 常量。
// 口径：规则版演示——强度=累计证据计数（upsert 递增）；衰减只作用于 dynamic 边（乘 factor）；不冒充 user_state 推断。
//
// L2 关系时效/双时态（2026-12-09，参照 Graphiti valid_at/invalid_at + Cognee 边身份）：
//   每条边带「事件时间 + 事务时间 + 生命周期状态」，失效=写状态而不是删边（保留历史，关系页可显示前同事/已结束）：
//     validFrom   事件时间起点：首次观察/证据时间（毫秒；未知时不编，见 route.js 的 '' 映射）
//     validTo     事件时间终点：失效/结束时写入（null=仍有效）
//     status      active（仍有效）| superseded（被新关系取代）| ended（自然结束，如前同事）| suppressed（来源被删/转禁忌，不展示）
//     supersededBy 取代这条边的新边 id；endedAt/endedReason、supersededAt、suppressedAt/suppressReason 留因
//     createdAt / updatedAt 事务时间：首次写入 / 最近一次观察（与 validFrom 语义分开，G-06 不再拿 updatedAt 冒充起始时间）
//     statusHistory 生命周期变更历史（≤10 条）
//   向后兼容：旧边没有这些字段 = active / validTo=null / validFrom 未知（读时由 statusOf 降级），不做数据迁移。
//   写入入口（四处都写失效，不止抽取时）：
//     ① 抽取：模型抽取/规则抽取（upsert 里「唯一配偶称谓」冲突自动 supersede 旧边）
//     ② 规则抽取：跳槽信号 → markFormerColleagues（旧同事边 ended，即前同事）
//     ③ 夜间维护：maintain（到期收口 + 同类唯一称谓去重 + 历史遗留对账）
//     ④ 记忆删除/转禁忌：suppressForText（删事实/别提 → 关联边 suppressed，1 跳与人物卡不再带出；墓碑语义不复活）
//        R-05/G-01 修复：按「精确的人/节点」（边的 to 或唯一亲属叫法）命中，不再拿合并别名里的泛称
//        （同事/老板/朋友…）去匹配文本——否则删「和同事开会」会把该叫法下所有人的关系边全部抑制。
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {persistStateAtomic} from './feedback.js';
import {personEntities, kinKey, UNIQUE_KIN, KIN_SYNONYMS} from './memory/personEntity.js';

export const RELATION_KINDS = ['fact', 'intent', 'dynamic'];
export const RELATION_DEPTHS = ['core', 'peripheral', 'stranger'];
// KG-04 来源：model=模型抽取 / rule=规则版 / manual=关系页手建（用户编辑也算 manual）。
export const RELATION_ORIGINS = ['model', 'rule', 'manual'];
// L2 生命周期状态（旧边缺省 active，读时 statusOf 降级 = 向后兼容）。
export const RELATION_STATUS = ['active', 'superseded', 'ended', 'suppressed'];
// 唯一配偶称谓：同一个「我」同时只应有一个现任；新关系建立时旧的同类边 supersede（换伴侣场景）。
// 只收配偶类（不能收 女儿/孩子——那可以有很多个），泛称（同事/老板）永远不触发。
export const SPOUSE_KIN = new Set(['老婆', '老公', '媳妇', '丈夫', '妻子', '爱人', '对象', '男朋友', '女朋友', '男友', '女友', '伴侣']);
// 跳槽后应转「前同事」的关系叫法（ended，不再当现任同事）。
export const COLLEAGUE_LABEL_RE = /同事|同僚/;
// R-05/G-01：可用于「精确删人」的亲属叫法（唯一称谓 + 同义叫法）。同事/老板/朋友这类泛称
// 永远不能作为删除联动的匹配键——它们是对一类人的称呼，不是某一个人的标识。
const PERSON_APPELLATIONS = new Set([...UNIQUE_KIN, ...KIN_SYNONYMS.flat()]);
const LABEL_MAX = 20;
const LABEL_HISTORY_MAX = 10;
const STATUS_HISTORY_MAX = 10;
const REASON_MAX = 40;
const validActor = actor => typeof actor === 'string' && !!actor.trim();
const fail = (code, message) => ({ ok: false, object: 'error', code, message });
const round = n => Math.round(n * 1000) / 1000;
const isTime = v => v === undefined || v === null || (Number.isFinite(v) && v >= 0);
const isReason = v => v === undefined || (typeof v === 'string' && v.length <= REASON_MAX);

export function normalizeNode(v) { return typeof v === 'string' ? v.trim() : ''; }
function validLabelHistory(history) {
  return Array.isArray(history) && history.length <= LABEL_HISTORY_MAX && history.every((h) =>
    h && typeof h === 'object' && typeof h.label === 'string' && h.label.length <= LABEL_MAX &&
    (h.at === undefined || Number.isFinite(h.at)));
}
function validStatusHistory(history) {
  return Array.isArray(history) && history.length <= STATUS_HISTORY_MAX && history.every((h) =>
    h && typeof h === 'object' && RELATION_STATUS.includes(h.status) &&
    (h.at === undefined || Number.isFinite(h.at)) && isReason(h.reason) &&
    (h.supersededBy === undefined || (typeof h.supersededBy === 'string' && h.supersededBy.length <= 100)));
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
  // L2 时效字段（旧边没有 = 合法）
  if (b.validFrom !== undefined && !isTime(b.validFrom)) return false;
  if (b.validTo !== undefined && !isTime(b.validTo)) return false;
  if (b.createdAt !== undefined && !isTime(b.createdAt)) return false;
  if (b.updatedAt !== undefined && !isTime(b.updatedAt)) return false;
  if (b.endedAt !== undefined && !isTime(b.endedAt)) return false;
  if (b.supersededAt !== undefined && !isTime(b.supersededAt)) return false;
  if (b.suppressedAt !== undefined && !isTime(b.suppressedAt)) return false;
  if (b.status !== undefined && !RELATION_STATUS.includes(b.status)) return false;
  if (b.supersededBy !== undefined && (typeof b.supersededBy !== 'string' || b.supersededBy.length > 100)) return false;
  if (b.endedReason !== undefined && !isReason(b.endedReason)) return false;
  if (b.suppressReason !== undefined && !isReason(b.suppressReason)) return false;
  if (b.statusHistory !== undefined && !validStatusHistory(b.statusHistory)) return false;
  return true;
}

/** 读时降级路径：旧边/缺字段 = active（向后兼容，不做数据迁移）。 */
export function statusOf(edge) {
  const s = edge && edge.status;
  return RELATION_STATUS.includes(s) ? s : 'active';
}
export const isActiveEdge = edge => statusOf(edge) === 'active';

// 纯函数：动态边按 factor 衰减（0<factor<1）；fact/intent 不衰减（原样返回）；非法输入 null。
export function decayEdge(edge, { factor, now = Date.now() } = {}) {
  if (!edge || typeof edge !== 'object') return null;
  const f = Number(factor);
  if (!Number.isFinite(f) || f <= 0 || f >= 1) return null;
  if (edge.kind !== 'dynamic') return edge;
  return { ...edge, strength: Math.max(0, edge.strength * f), updatedAt: now };
}

// 唯一配偶称谓归一键：媳妇/妻子/爱人 归到 老婆 一组；非配偶叫法返回 ''。
export function spouseKinOf(edge) {
  const label = String((edge && edge.label) || '').trim();
  if (!label) return '';
  const key = kinKey(label);
  return SPOUSE_KIN.has(key) || SPOUSE_KIN.has(label) ? key : '';
}
// R-05②「同义叫法不算换伴侣」：若一个节点的名字本身就是配偶叫法（媳妇/老婆/妻子/丈夫…），
// 它只是「我老婆」的另一种说法，无法据此认定换了人。返回归一键（如 媳妇→老婆），否则 ''。
export function spouseAppellationKey(value) {
  const text = String(value == null ? '' : value).trim();
  if (!text) return '';
  const key = kinKey(text);
  return SPOUSE_KIN.has(key) ? key : '';
}
const isSpouseAppellation = (value, kin) => !!kin && spouseAppellationKey(value) === kin;
// R-05②「同义互认」：把新叫法合并到已有的具名现任边上（只换叫法、加证据，不新建、不 supersede 旧边）。
function mergeSpouseAppellation(target, incomingLabel, inc, at) {
  backfillTemporal(target, at);
  target.strength = round((Number(target.strength) || 0) + inc);
  target.updatedAt = Number.isFinite(at) ? Math.max(Number(target.updatedAt) || 0, at) : Date.now();
  if (incomingLabel && target.label !== incomingLabel) {
    if (target.label) {
      target.labelHistory = [...(Array.isArray(target.labelHistory) ? target.labelHistory : []), { label: target.label, at: target.updatedAt }].slice(-LABEL_HISTORY_MAX);
    }
    target.label = incomingLabel;
  }
  return target;
}
function pushStatusHistory(edge, status, at, reason, extra = {}) {
  const row = { status, at: Number.isFinite(at) ? at : undefined, ...(reason ? { reason } : {}), ...extra };
  edge.statusHistory = [...(Array.isArray(edge.statusHistory) ? edge.statusHistory : []), row].slice(-STATUS_HISTORY_MAX);
}
function markSuperseded(edge, byId, at) {
  edge.status = 'superseded';
  edge.validTo = Number.isFinite(edge.validTo) ? edge.validTo : at;
  edge.supersededAt = at;
  if (byId) edge.supersededBy = byId;
  pushStatusHistory(edge, 'superseded', at, 'partner_changed', byId ? { supersededBy: byId } : {});
}
function markEnded(edge, at, reason) {
  edge.status = 'ended';
  edge.validTo = Number.isFinite(edge.validTo) ? edge.validTo : at;
  edge.endedAt = at;
  edge.endedReason = reason;
  pushStatusHistory(edge, 'ended', at, reason);
}
function markSuppressed(edge, at, reason) {
  edge.status = 'suppressed';
  edge.validTo = Number.isFinite(edge.validTo) ? edge.validTo : at;
  edge.suppressedAt = at;
  edge.suppressReason = reason;
  pushStatusHistory(edge, 'suppressed', at, reason);
}
function backfillTemporal(edge, at) {
  const stamp = Number.isFinite(at) ? at : Date.now();
  if (!Number.isFinite(edge.validFrom)) edge.validFrom = Number.isFinite(edge.updatedAt) ? edge.updatedAt : stamp;
  if (edge.validTo === undefined || edge.validTo === null) edge.validTo = null;
  if (!RELATION_STATUS.includes(edge.status)) edge.status = 'active';
  if (!Number.isFinite(edge.createdAt)) edge.createdAt = Number.isFinite(edge.updatedAt) ? edge.updatedAt : stamp;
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
  function snapshot() {
    try { return { ok: true, state: read() }; } catch (e) { return fail('storage_error', e.message); }
  }
  // 状态写入口共用的收口逻辑（页面/导出仍能看到历史边，persons/1 跳只认 active）。
  function applyStatus(state, ids, at, kind, reason) {
    const idSet = new Set(ids);
    let changed = 0;
    for (const edge of state.edges) {
      if (!idSet.has(edge.id)) continue;
      const st = statusOf(edge);
      if (st === 'suppressed') continue;
      // suppressed 覆盖该人的全部历史边（删事实/别提要让人物卡与 1 跳都消失）；其余只处理 active 边。
      if (kind === 'suppressed') { markSuppressed(edge, at, reason); changed += 1; continue; }
      if (st !== 'active') continue;
      if (kind === 'ended') markEnded(edge, at, reason);
      changed += 1;
    }
    return changed;
  }
  const sameEdge = (e, b) => e.from === b.from && e.to === b.to && e.kind === b.kind && e.depth === b.depth;
  return {
    // 边读口：保留全部历史边（含 ended/superseded/suppressed），供关系页 history/导出；persons 由 personEntity 过滤。
    upsert(actor, b) {
      if (!validActor(actor)) return fail('invalid_input', 'actor required');
      if (!validEdgeInput(b)) return fail('invalid_input', 'invalid relation edge (from/to/kind/depth required)');
      const inc = b.strength !== undefined ? b.strength : 1;
      const stamp = now();
      const incomingLabel = b.label ? b.label.trim() : '';
      return transaction(s => {
        const from = normalizeNode(b.from), to = normalizeNode(b.to);
        const old = s.edges.find(e => e.actor === actor && sameEdge(e, { ...b, from, to }));
        if (old) {
          backfillTemporal(old, stamp);
          if (statusOf(old) === 'suppressed') {
            // 墓碑语义（S5-⑤）：来源已删/已转禁忌的关系不再因后续提到而复活；不累加强度、不刷新时间。
            return { ok: true, edge: { ...old }, created: false, revived: false, suppressed: true };
          }
          // 曾 ended/superseded 的关系再被观察 → 视为新一段有效关系（如"又回老东家"），历史留痕。
          const wasInactive = statusOf(old) !== 'active';
          if (wasInactive) {
            pushStatusHistory(old, 'active', stamp, 'observed_again');
            old.status = 'active';
            old.validTo = null;
            delete old.endedAt;
            delete old.endedReason;
            delete old.suppressedAt;
            delete old.suppressReason;
            delete old.supersededAt;
            delete old.supersededBy;
          }
          old.strength = round(old.strength + inc);
          old.updatedAt = Number.isFinite(b.updatedAt) ? Math.max(Number(old.updatedAt) || 0, b.updatedAt) : stamp;
          if (b.label) {
            const next = b.label.trim();
            // KG-04：叫法变更保留历史（最多 10 条），不丢旧叫法（research §4-问题5 解法3）；来源不覆盖。
            if (old.label && next && old.label !== next) {
              old.labelHistory = [...(Array.isArray(old.labelHistory) ? old.labelHistory : []), { label: old.label, at: old.updatedAt }].slice(-LABEL_HISTORY_MAX);
            }
            old.label = next;
          }
          return { ok: true, edge: { ...old }, created: false, revived: wasInactive };
        }
        const origin = RELATION_ORIGINS.includes(b.origin) ? b.origin : 'manual';
        const updatedAt = Number.isFinite(b.updatedAt) ? b.updatedAt : stamp;
        // validFrom = 显式事件时间 > 消息时间(at) > 首次观察时间；明确与 updatedAt 分开（G-06）。
        const validFrom = Number.isFinite(b.validFrom) ? b.validFrom : (Number.isFinite(b.at) ? b.at : stamp);
        const kin = spouseKinOf({ label: incomingLabel });
        // R-05②「同义叫法不算换伴侣」：这次说的只是「我媳妇/我老婆」这类叫法，且已有具名现任
        // （王丽=老婆）时 → 同义互认：把新叫法合并到旧边（label/labelHistory + 证据），不新建、不 supersede。
        if (kin && isSpouseAppellation(to, kin)) {
          const partners = s.edges.filter((e) => e.actor === actor && statusOf(e) === 'active' &&
            e.to !== to && spouseKinOf(e) === kin && !isSpouseAppellation(e.to, kin));
          if (partners.length) {
            const target = partners.sort((a, b2) => (Number(b2.updatedAt) || 0) - (Number(a.updatedAt) || 0))[0];
            mergeSpouseAppellation(target, incomingLabel, inc, updatedAt);
            return { ok: true, edge: { ...target }, created: false, revived: false, merged: true, samePerson: true };
          }
        }
        const edge = {
          id: 'rel-' + randomUUID(), actor, from, to, kind: b.kind, depth: b.depth, strength: round(inc),
          createdAt: stamp, updatedAt, origin, validFrom, validTo: Number.isFinite(b.validTo) ? b.validTo : null, status: 'active',
          ...(incomingLabel ? { label: incomingLabel } : {}),
        };
        s.edges.push(edge);
        // 换伴侣：新的唯一配偶称谓建立时，旧的同类关系 superseded（保留旧边 + 指向新边，历史可查）。
        // 同义互认：任一边的 to 只是配偶叫法节点（媳妇/老婆/妻子…）时不认定换人——
        // 「王丽(老婆) → 媳妇(媳妇)」是同一人的另一种叫法，不是新伴侣。
        const superseded = [];
        if (kin) {
          for (const other of s.edges) {
            if (other === edge || other.actor !== actor) continue;
            if (statusOf(other) !== 'active' || other.to === to) continue;
            if (spouseKinOf(other) !== kin) continue;
            if (isSpouseAppellation(to, kin) || isSpouseAppellation(other.to, kin)) continue;
            markSuperseded(other, edge.id, stamp);
            superseded.push(other.id);
          }
        }
        return { ok: true, edge: { ...edge }, created: true, ...(superseded.length ? { superseded } : {}) };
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
    // 硬撤边（关系页 DELETE，可逆：重建即恢复）；失效/时效请走 markFormerColleagues/suppressForText/maintain。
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
    // ③ 跳槽/离职信号：旧「同事」边 status=ended + validTo/endedAt（关系页显示「前同事」），不删边。
    markFormerColleagues(actor, { at = now(), reason = 'job_change' } = {}) {
      if (!validActor(actor)) return fail('invalid_input', 'actor required');
      const snap = snapshot();
      if (!snap.ok) return snap;
      const stamp = Number.isFinite(at) ? at : now();
      const ids = snap.state.edges
        .filter((e) => e.actor === actor && statusOf(e) === 'active' && COLLEAGUE_LABEL_RE.test(String(e.label || '')))
        .map((e) => e.id);
      if (!ids.length) return { ok: true, changed: false, ended: 0, ids: [] };
      return transaction(s => {
        const ended = applyStatus(s, ids, stamp, 'ended', reason);
        return { ok: true, changed: ended > 0, ended, ids };
      });
    },
    // ④ 删事实/转禁忌：按事实文本里出现的「精确的人/节点」把其关系边标 suppressed（墓碑，不复活）。
    // R-05/G-01：匹配键只认边的 to（节点名）或唯一亲属叫法（老婆/媳妇…），不再用合并别名里的泛称
    // （同事/老板/朋友…）——否则删「今天和同事开了个会」会把该叫法下所有人的关系边全部抑制。
    suppressForText(actor, text, { at = now(), reason = 'fact_deleted' } = {}) {
      if (!validActor(actor)) return fail('invalid_input', 'actor required');
      const body = String(text == null ? '' : text);
      if (!body.trim()) return { ok: true, changed: false, suppressed: [], ids: [] };
      const snap = snapshot();
      if (!snap.ok) return snap;
      const stamp = Number.isFinite(at) ? at : now();
      const mine = snap.state.edges.filter((e) => e.actor === actor && statusOf(e) !== 'suppressed');
      if (!mine.length) return { ok: true, changed: false, suppressed: [], ids: [] };
      const edgeById = new Map(mine.map((e) => [e.id, e]));
      const ids = new Set();
      const entities = [];
      // 命中规则（精确到人/节点）：边的 to 出现在文本里，或边的 label 是唯一亲属叫法且出现在文本里。
      // 命中后仍按「人」整组抑制（换伴侣/同人合并后要一起消失，与删事实的数据一致性口径一致）。
      const edgeHits = (edge) => {
        if (!edge) return false;
        const node = String(edge.to || '');
        if (node && body.includes(node)) return true;
        const label = String(edge.label || '').trim();
        return !!label && PERSON_APPELLATIONS.has(label) && body.includes(label);
      };
      for (const entity of personEntities(mine, actor)) {
        const memberEdges = (entity.edgeIds || []).map((id) => edgeById.get(id)).filter(Boolean);
        if (!memberEdges.some(edgeHits)) continue;
        entities.push(entity.name);
        for (const id of entity.edgeIds || []) ids.add(id);
      }
      // 降级路径：不在「我→人」并查集里的边（手建主题/地点、from 不是本人）只按自己的 to 精确命中。
      for (const edge of mine) {
        if (edge.to && body.includes(String(edge.to))) ids.add(edge.id);
      }
      const target = [...ids].filter((id) => mine.some((e) => e.id === id));
      if (!target.length) return { ok: true, changed: false, suppressed: 0, ids: [], entities };
      return transaction(s => {
        const count = applyStatus(s, target, stamp, 'suppressed', reason);
        return { ok: true, changed: count > 0, suppressed: count, ids: target, entities };
      });
    },
    // ②/③ 夜间维护对账（memory.nightly 调用）：到期收口 + 同类唯一配偶称谓去重。
    maintain(actor, { at = now() } = {}) {
      if (!validActor(actor)) return fail('invalid_input', 'actor required');
      const snap = snapshot();
      if (!snap.ok) return snap;
      const stamp = Number.isFinite(at) ? at : now();
      const mine = snap.state.edges.filter((e) => e.actor === actor);
      if (!mine.length) return { ok: true, changed: false, ended: 0, superseded: 0 };
      const expired = mine.filter((e) => statusOf(e) === 'active' && Number.isFinite(e.validTo) && e.validTo <= stamp).map((e) => e.id);
      const spouseGroups = new Map();
      for (const e of mine) {
        if (statusOf(e) !== 'active') continue;
        const kin = spouseKinOf(e);
        if (!kin) continue;
        if (!spouseGroups.has(kin)) spouseGroups.set(kin, []);
        spouseGroups.get(kin).push(e);
      }
      const superseded = [];
      for (const [kin, list] of spouseGroups) {
        if (list.length < 2) continue;
        // R-05② 同义互认：只有「具名的不同人」（王丽 / 李婷）才算换伴侣；
        // 叫法节点（媳妇/老婆/妻子…）是同一现任的另一种称呼，不能在该人的边之间去重。
        const named = list.filter((e) => !isSpouseAppellation(e.to, kin));
        if (named.length < 2) continue;
        named.sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0) || (Number(b.strength) || 0) - (Number(a.strength) || 0));
        const keeper = named[0];
        for (const e of named.slice(1)) superseded.push({ id: e.id, by: keeper.id });
      }
      if (!expired.length && !superseded.length) return { ok: true, changed: false, ended: 0, superseded: 0 };
      return transaction(s => {
        let ended = 0;
        for (const e of s.edges) {
          if (e.actor === actor && expired.includes(e.id) && statusOf(e) === 'active') { markEnded(e, stamp, 'expired'); ended += 1; }
        }
        let supersededCount = 0;
        for (const row of superseded) {
          const e = s.edges.find((x) => x.id === row.id);
          if (e && statusOf(e) === 'active') { markSuperseded(e, row.by, stamp); supersededCount += 1; }
        }
        return { ok: true, changed: ended + supersededCount > 0, ended, superseded: supersededCount };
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
