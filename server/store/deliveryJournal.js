// store/deliveryJournal.js —— 投递结果 9 态 + 重要度延迟账（G3 ②③，2026-12-11）
//
// 存储：复用 016 预留的 delivery_states（048 迁移加列），主键 (actor, task_id)。
//   · state = Today 九态 actOutcome；同一行同时记录 importance/selection/deferral_count/pending_since；
//   · 只由写路径（push tick / 手动 push / 观测期 tick）在开关打开时调用，GET /feed 仍零写入；
//   · 开关关闭时本模块不被调用，016 的 JSON 运行口径（deliveryStates.createDeliveryStore）不变。
// 开关：TOMORROW_DELIVERY_OUTCOME_JOURNAL（落库）、TOMORROW_IMPORTANCE_LEDGER（账本读侧/写侧）。
import { ensureSqlite } from './sqlite.js';
import { ACT_OUTCOMES, IMPORTANCE_SELECTIONS as OUTCOME_SELECTIONS } from '../tomorrow/contracts/pipelineStates.js';
export { ACT_OUTCOMES, OUTCOME_SELECTIONS };
const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);
const int = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : null);
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const failure = () => ({ ok: false, code: 'delivery_journal.storage_error', message: '投递结果账本暂时不可用' });

function mapRow(row) {
  const parse = (value, fallback) => {
    if (typeof value !== 'string' || !value) return fallback;
    try { const parsed = JSON.parse(value); return parsed ?? fallback; } catch { return fallback; }
  };
  return {
    actor: row.actor,
    itemId: row.task_id,
    itemKind: row.item_kind ?? null,
    outcome: row.state,
    label: row.label ?? null,
    form: row.form ?? null,
    reason: row.reason ?? null,
    reasonCode: row.reason_code ?? null,
    decision: row.decision ?? null,
    importance: row.importance ?? null,
    selection: row.selection ?? null,
    deferralCount: Number.isSafeInteger(row.deferral_count) ? row.deferral_count : 0,
    pendingSince: row.pending_since ?? null,
    route: parse(row.route_json, null),
    dayKey: row.day_key ?? null,
    source: row.source ?? null,
    deliveryId: row.delivery_id ?? null,
    meta: parse(row.meta_json, null),
    createdAt: row.created_at ?? null,
    updatedAt: row.updated_at ?? null,
  };
}

// 绝对状态写入（调用方先用 nextDeferral 算出 count/pendingSince/selection）。
export function recordDeliveryOutcome(record = {}) {
  const actor = text(record.actor);
  const itemId = text(record.itemId);
  if (!actor || !itemId) return { ok: false, code: 'delivery_journal.invalid_input', message: 'actor/itemId 必填' };
  if (!ACT_OUTCOMES.includes(record.outcome)) {
    return { ok: false, code: 'delivery_journal.invalid_input', message: '非法 actOutcome：' + String(record.outcome) };
  }
  const selection = record.selection === null || record.selection === undefined ? null
    : (OUTCOME_SELECTIONS.includes(record.selection) ? record.selection : null);
  if (record.selection !== null && record.selection !== undefined && selection === null) {
    return { ok: false, code: 'delivery_journal.invalid_input', message: '非法 selection：' + String(record.selection) };
  }
  const deferralCount = int(record.deferralCount) ?? 0;
  const dayKey = DAY_RE.test(String(record.dayKey || '')) ? record.dayKey
    : (DAY_RE.test(String(record.dayKey || '').slice(0, 10)) ? String(record.dayKey).slice(0, 10) : null);
  const nowIso = new Date(Number.isFinite(Number(record.now)) ? Number(record.now) : Date.now()).toISOString();
  const values = {
    item_kind: text(record.itemKind),
    decision: text(record.decision),
    importance: text(record.importance),
    selection,
    deferral_count: deferralCount,
    pending_since: text(record.pendingSince),
    reason_code: text(record.reasonCode),
    route_json: record.route ? JSON.stringify(record.route) : null,
    day_key: dayKey,
    source: text(record.source),
    delivery_id: text(record.deliveryId),
    meta_json: record.meta ? JSON.stringify(record.meta) : null,
    created_at: nowIso,
  };
  try {
    ensureSqlite().prepare(`INSERT INTO delivery_states
      (actor, task_id, state, form, label, reason, updated_at, item_kind, decision, importance, selection,
       deferral_count, pending_since, reason_code, route_json, day_key, source, delivery_id, meta_json, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(actor, task_id) DO UPDATE SET
        state=excluded.state, form=excluded.form, label=excluded.label, reason=excluded.reason,
        updated_at=excluded.updated_at, item_kind=excluded.item_kind, decision=excluded.decision,
        importance=excluded.importance, selection=excluded.selection,
        deferral_count=excluded.deferral_count, pending_since=excluded.pending_since,
        reason_code=excluded.reason_code, route_json=excluded.route_json, day_key=excluded.day_key,
        source=excluded.source, delivery_id=excluded.delivery_id, meta_json=excluded.meta_json,
        created_at=COALESCE(delivery_states.created_at, excluded.created_at)`)
      .run(actor, itemId, record.outcome, text(record.form), text(record.label) ?? record.outcome,
        text(record.reason), nowIso, values.item_kind, values.decision, values.importance, values.selection,
        values.deferral_count, values.pending_since, values.reason_code, values.route_json, values.day_key,
        values.source, values.delivery_id, values.meta_json, values.created_at);
    return { ok: true, record: readDeliveryOutcome({ actor, itemId }) };
  } catch {
    return failure();
  }
}

export function readDeliveryOutcome({ actor, itemId } = {}) {
  if (!text(actor) || !text(itemId)) return null;
  try {
    const row = ensureSqlite().prepare('SELECT * FROM delivery_states WHERE actor=? AND task_id=?').get(actor, itemId);
    return row ? mapRow(row) : null;
  } catch {
    return null;
  }
}

export function listDeliveryOutcomes({ actor, limit = 100 } = {}) {
  if (!text(actor) || !Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
    return { ok: false, code: 'delivery_journal.invalid_input', message: 'actor/limit 无效' };
  }
  try {
    const rows = ensureSqlite().prepare(`SELECT * FROM delivery_states WHERE actor=? ORDER BY updated_at DESC LIMIT ?`)
      .all(actor, limit).map(mapRow);
    return { ok: true, items: rows };
  } catch { return failure(); }
}

// 按 (actor, day) 的分布（管理台一次查询；不按人逐天 N+1）。
export function deliveryOutcomeDistribution({ fromDay = null, toDay = null, actor = null, owners = null } = {}) {
  const byState = Object.fromEntries(ACT_OUTCOMES.map((state) => [state, 0]));
  const bySelection = Object.fromEntries(OUTCOME_SELECTIONS.map((selection) => [selection, 0]));
  const where = [];
  const params = [];
  if (typeof actor === 'string' && actor) { where.push('actor=?'); params.push(actor); }
  else if (Array.isArray(owners) && owners.length) {
    where.push('actor IN (' + owners.map(() => '?').join(',') + ')');
    params.push(...owners);
  }
  if (DAY_RE.test(String(fromDay || ''))) { where.push('day_key>=?'); params.push(fromDay); }
  if (DAY_RE.test(String(toDay || ''))) { where.push('day_key<=?'); params.push(toDay); }
  const sql = `SELECT actor, day_key AS dayKey, state, selection, COUNT(*) AS n FROM delivery_states`
    + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' GROUP BY actor, day_key, state, selection';
  try {
    const rows = ensureSqlite().prepare(sql).all(...params);
    const perActorDay = new Map();
    for (const row of rows) {
      const key = String(row.actor) + '\u0000' + String(row.dayKey ?? '');
      let entry = perActorDay.get(key);
      if (!entry) {
        entry = { actor: row.actor, dayKey: row.dayKey ?? null, total: 0,
          byState: Object.fromEntries(ACT_OUTCOMES.map((state) => [state, 0])),
          bySelection: Object.fromEntries(OUTCOME_SELECTIONS.map((selection) => [selection, 0])) };
        perActorDay.set(key, entry);
      }
      if (Object.hasOwn(entry.byState, row.state)) entry.byState[row.state] += row.n;
      if (entry.bySelection[row.selection] !== undefined) entry.bySelection[row.selection] += row.n;
      entry.total += row.n;
      if (Object.hasOwn(byState, row.state)) byState[row.state] += row.n;
      if (bySelection[row.selection] !== undefined) bySelection[row.selection] += row.n;
    }
    return { ok: true, total: Object.values(byState).reduce((sum, n) => sum + n, 0), byState, bySelection,
      rows: [...perActorDay.values()] };
  } catch { return { ...failure(), byState, bySelection, total: 0, rows: [] }; }
}

// 重要度账本读取（feed 读侧叠加；缺失=无记账，不补默认值）。
export function readImportanceLedger({ actor, itemIds = [] } = {}) {
  const out = new Map();
  if (!text(actor) || !Array.isArray(itemIds) || !itemIds.length) return out;
  const ids = itemIds.filter((id) => typeof id === 'string' && id).slice(0, 500);
  if (!ids.length) return out;
  try {
    const rows = ensureSqlite().prepare(`SELECT task_id, importance, selection, deferral_count, pending_since, decision, reason_code
      FROM delivery_states WHERE actor=? AND task_id IN (${ids.map(() => '?').join(',')})`).all(actor, ...ids);
    for (const row of rows) out.set(row.task_id, {
      importance: row.importance ?? null,
      selection: row.selection ?? null,
      deferralCount: Number.isSafeInteger(row.deferral_count) ? row.deferral_count : 0,
      pendingSince: row.pending_since ?? null,
      decision: row.decision ?? null,
      reasonCode: row.reason_code ?? null,
    });
    return out;
  } catch {
    return out;
  }
}
