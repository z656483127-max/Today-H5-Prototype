// P1 复盘 / 统计（2026-12-12，feature/p1-review-stats）：复盘报告快照存储【L3，migration 055】。
//
// 一行 = 一个 owner 一个周期（week/month）的一份周报/月报：
//   UNIQUE(owner_id, kind, period_start) → 同周期重生成是 upsert，不会堆行；
//   stats_json = 生成时的统计快照（用来判断「数据变了、报告没重生成」= stale）；
//   report_md = 报告正文（模型版或规则版），source/model/prompt_version 留审计链。
// 只由 L4 应用服务调用（service.js）；读失败/写失败都返回显式错误码，不静默丢。
import { randomUUID } from 'node:crypto';
import { ensureSqlite } from '../../store/sqlite.js';

export const REVIEW_TABLE = 'tomorrow_review_reports';
export const REVIEW_REPORT_SCHEMA = 'review-report/1';
export const REVIEW_REPORT_KINDS = Object.freeze(['week', 'month']);
export const REVIEW_REPORT_SOURCES = Object.freeze(['model', 'rule']);
export const MAX_REPORT_TEXT = 20000;
// 每个 owner 每种周期（周/月）保留最近 24 份：不做无限增长，也不删当前这份。
export const MAX_REPORTS_PER_KIND = 24;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const text = (value, max = 200) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null);
const isDay = (value) => typeof value === 'string' && DAY_RE.test(value);
const validKind = (value) => REVIEW_REPORT_KINDS.includes(value);
const fail = (message) => ({ ok: false, code: 'review.storage_error', message });

function iso(ms) {
  return new Date(ms).toISOString();
}

function normalizeStats(stats) {
  return stats && typeof stats === 'object' && !Array.isArray(stats) ? stats : {};
}

function mapRow(row) {
  let stats = {};
  try { stats = JSON.parse(row.stats_json || '{}'); } catch { stats = {}; }
  return {
    reportId: row.report_id,
    ownerId: row.owner_id,
    kind: row.kind,
    periodStart: row.period_start,
    periodEnd: row.period_end,
    stats,
    text: row.report_md,
    source: row.source,
    model: row.model ?? null,
    promptVersion: row.prompt_version ?? null,
    generatedAt: row.generated_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function validateSaveInput(input) {
  const ownerId = text(input && input.ownerId);
  const kind = input && input.kind;
  const periodStart = input && input.periodStart;
  const periodEnd = input && input.periodEnd;
  const body = text(input && input.text, MAX_REPORT_TEXT);
  if (!ownerId) return { error: 'ownerId 必填' };
  if (!validKind(kind)) return { error: 'kind 只能是 week/month' };
  if (!isDay(periodStart) || !isDay(periodEnd) || periodStart > periodEnd) return { error: 'periodStart/periodEnd 必须是 YYYY-MM-DD 且 start<=end' };
  if (!body) return { error: '报告正文不能为空' };
  if (!REVIEW_REPORT_SOURCES.includes(input && input.source)) return { error: 'source 只能是 model/rule' };
  return { value: { ownerId, kind, periodStart, periodEnd, body } };
}

/** 写一份报告（同周期 upsert）并修剪到最近 MAX_REPORTS_PER_KIND 份。 */
export function saveReviewReport(input = {}) {
  const checked = validateSaveInput(input);
  if (checked.error) return { ok: false, code: 'review.invalid_input', message: checked.error };
  const { ownerId, kind, periodStart, periodEnd, body } = checked.value;
  const now = Number.isFinite(Number(input.now)) ? Number(input.now) : Date.now();
  const stamp = iso(now);
  const stats = normalizeStats(input.stats);
  const model = text(input.model, 120);
  const promptVersion = text(input.promptVersion, 160);
  try {
    const db = ensureSqlite();
    db.prepare(`INSERT INTO ${REVIEW_TABLE}
      (report_id, owner_id, kind, period_start, period_end, stats_json, report_md, source, model, prompt_version, generated_at, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(owner_id, kind, period_start) DO UPDATE SET
        period_end=excluded.period_end, stats_json=excluded.stats_json, report_md=excluded.report_md,
        source=excluded.source, model=excluded.model, prompt_version=excluded.prompt_version,
        generated_at=excluded.generated_at, updated_at=excluded.updated_at`)
      .run('review-' + randomUUID(), ownerId, kind, periodStart, periodEnd, JSON.stringify(stats), body,
        input.source, model, promptVersion, stamp, stamp, stamp);
    db.prepare(`DELETE FROM ${REVIEW_TABLE} WHERE owner_id=? AND kind=? AND report_id NOT IN
      (SELECT report_id FROM ${REVIEW_TABLE} WHERE owner_id=? AND kind=? ORDER BY period_start DESC LIMIT ?)`)
      .run(ownerId, kind, ownerId, kind, MAX_REPORTS_PER_KIND);
    const row = db.prepare(`SELECT * FROM ${REVIEW_TABLE} WHERE owner_id=? AND kind=? AND period_start=?`)
      .get(ownerId, kind, periodStart);
    return { ok: true, report: mapRow(row) };
  } catch (error) {
    return { ...fail('复盘报告存储暂不可用'), detail: String((error && error.message) || error).slice(0, 200) };
  }
}

/** 读某个 owner 某周期的一份报告；没有返回 {ok:true, report:null}。 */
export function getReviewReport({ ownerId, kind, periodStart } = {}) {
  const owner = text(ownerId);
  if (!owner || !validKind(kind) || !isDay(periodStart)) {
    return { ok: false, code: 'review.invalid_input', message: 'ownerId/kind/periodStart 不合法' };
  }
  try {
    const row = ensureSqlite().prepare(`SELECT * FROM ${REVIEW_TABLE} WHERE owner_id=? AND kind=? AND period_start=?`)
      .get(owner, kind, periodStart);
    return { ok: true, report: row ? mapRow(row) : null };
  } catch (error) {
    return { ...fail('复盘报告暂时不可读'), detail: String((error && error.message) || error).slice(0, 200) };
  }
}

/** 最近一份报告（按周期倒序；诊断/脚本用，不参与主链路）。 */
export function latestReviewReport({ ownerId, kind } = {}) {
  const owner = text(ownerId);
  if (!owner || !validKind(kind)) return { ok: false, code: 'review.invalid_input', message: 'ownerId/kind 不合法' };
  try {
    const row = ensureSqlite().prepare(`SELECT * FROM ${REVIEW_TABLE} WHERE owner_id=? AND kind=?
      ORDER BY period_start DESC LIMIT 1`).get(owner, kind);
    return { ok: true, report: row ? mapRow(row) : null };
  } catch (error) {
    return { ...fail('复盘报告暂时不可读'), detail: String((error && error.message) || error).slice(0, 200) };
  }
}
