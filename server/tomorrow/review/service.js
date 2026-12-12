// P1 复盘 / 统计（2026-12-12，feature/p1-review-stats）：复盘应用服务【L4】。
//
// HTTP 入口（L5）只依赖本服务：开关判定 → 周期解析 → 读模型（L3）→ 纯统计（shared-contract）
// →（可选）生成报告（L3 reportService + 模型）→ 快照存储（L3）。
//
// 口径：
//   · now 可选（epoch ms，测试/复盘注入，同 proactive/ask 的约定）；窗口永远按服务端业务时区算；
//   · GET 统计永远只读、不调模型；模型只在 generate 时调用，失败有规则版兜底；
//   · 报告 stale = 落库时的统计快照与当前统计不一致（数据变了，报告没重生成）；
//   · 开关 TOMORROW_REVIEW_STATS !== '0' 才开；关 = 三个端点 404、库不读写。
import { businessTimeZone } from '../businessDay.js';
import { errorBody } from '../errorEnvelope.js';
import { resolveWindow, windowsEndingAt, TREND_WINDOWS } from './period.js';
import { computeStats } from './stats.js';
import { statsSignature } from './report.js';
import { readOwnerFacts } from './read.js';
import { getReviewReport, saveReviewReport } from './store.js';
import { generateReviewReport, reviewPromptVersion } from './reportService.js';

export const REVIEW_FLAG = 'TOMORROW_REVIEW_STATS';
export const REVIEW_STATS_SCHEMA = 'review-stats/1';

const KINDS = Object.freeze(['week', 'month']);

/** 开关：默认开（只读聚合 + 新端点，关掉 = 全 404）。 */
export function reviewStatsEnabled(env = process.env) {
  return env[REVIEW_FLAG] !== '0';
}

/** 注入时钟：缺省/空 → 当前时间；显式非法（NaN/负数/非数字）→ null（调用方回 400）。 */
export function normalizeReviewNow(value) {
  if (value === undefined || value === null || value === '') return Date.now();
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

export function parseReviewKind(value) {
  return KINDS.includes(value) ? value : null;
}

function disabled(kind) {
  return {
    status: 404,
    body: errorBody('review.disabled', '复盘/统计未开启（' + REVIEW_FLAG + '=0 时关闭）'),
    kind: kind || null,
  };
}

function failure(message, detail) {
  return {
    status: 503,
    body: errorBody('demo.storage_error', message || '复盘数据暂时不可读，请稍后再试'),
    ...(detail ? { detail: String(detail).slice(0, 200) } : {}),
  };
}

function reportView(report, { stale = false } = {}) {
  if (!report) return null;
  return {
    kind: report.kind,
    periodStart: report.periodStart,
    periodEnd: report.periodEnd,
    text: report.text,
    source: report.source,
    model: report.model ?? null,
    promptVersion: report.promptVersion ?? null,
    generatedAt: report.generatedAt ?? null,
    stale: stale === true,
  };
}

function storedSignature(report) {
  return statsSignature(report && report.stats && report.stats.scorecard, report && report.stats);
}

function resolveContext(kind, now, env, deps) {
  const zone = businessTimeZone(env);
  const window = resolveWindow(kind, now, zone);
  const windows = windowsEndingAt(window, TREND_WINDOWS[kind]);
  const facts = readOwnerFacts({ actor: deps.actor, now, zone, deps: deps.read || {} });
  const stats = computeStats({ kind, window, windows, facts });
  stats.habitDomainAvailable = facts.habitDomainAvailable === true;
  return { zone, window, windows, facts, stats };
}

/**
 * GET 统计（只读）：四指标 + 热力图 + 趋势 + 最近一份报告（带 stale 标记）。
 * @returns {{status:number, body:object}}
 */
export function reviewStatsFor(actor, { kind = 'week', now = Date.now(), env = process.env, deps = {} } = {}) {
  const normalizedKind = parseReviewKind(kind);
  if (!reviewStatsEnabled(env)) return disabled(normalizedKind);
  if (!normalizedKind) return { status: 400, body: errorBody('demo.invalid_input', 'kind 只能是 week/month') };
  const at = normalizeReviewNow(now);
  if (at === null) return { status: 400, body: errorBody('demo.invalid_input', 'now 必须是正的毫秒时间戳') };
  let context;
  try {
    context = resolveContext(normalizedKind, at, env, { actor, ...deps });
  } catch (error) {
    return failure('复盘数据暂时不可读，请稍后再试', (error && error.message) || error);
  }
  const { stats } = context;
  const signature = statsSignature(stats.scorecard, stats);
  let stored = null;
  let reportStorage = 'ok';
  try {
    const read = getReviewReport({ ownerId: actor, kind: normalizedKind, periodStart: stats.period.startDay });
    if (read && read.ok) stored = read.report;
    else reportStorage = 'unavailable';
  } catch {
    reportStorage = 'unavailable';
  }
  const report = reportView(stored, { stale: !!stored && storedSignature(stored) !== signature });
  return {
    status: 200,
    body: {
      object: 'tomorrow-review-stats',
      schemaVersion: REVIEW_STATS_SCHEMA,
      kind: normalizedKind,
      period: stats.period,
      scorecard: stats.scorecard,
      heatmap: stats.heatmap,
      trend: stats.trend,
      report,
      reportStorage,
      empty: stats.empty === true,
      habitDomainAvailable: stats.habitDomainAvailable === true,
      generatedAt: new Date(at).toISOString(),
    },
  };
}

/**
 * POST 生成（或刷新）一份周报/月报：模型优先 + 规则兜底，落库后返回。
 * force !== true 且同周期报告不 stale → 直接返回旧报告（不重复调模型）。
 */
export async function generateReviewFor(actor, { kind = 'week', now = Date.now(), force = false, env = process.env, deps = {} } = {}) {
  const normalizedKind = parseReviewKind(kind);
  if (!reviewStatsEnabled(env)) return disabled(normalizedKind);
  if (!normalizedKind) return { status: 400, body: errorBody('demo.invalid_input', 'kind 只能是 week/month') };
  const at = normalizeReviewNow(now);
  if (at === null) return { status: 400, body: errorBody('demo.invalid_input', 'now 必须是正的毫秒时间戳') };
  let context;
  try {
    context = resolveContext(normalizedKind, at, env, { actor, ...deps });
  } catch (error) {
    return failure('复盘数据暂时不可读，请稍后再试', (error && error.message) || error);
  }
  const { stats } = context;
  const signature = statsSignature(stats.scorecard, stats);
  let existing = null;
  try {
    const read = getReviewReport({ ownerId: actor, kind: normalizedKind, periodStart: stats.period.startDay });
    if (read && read.ok && read.report) existing = read.report;
  } catch {
    existing = null;
  }
  if (existing && force !== true && storedSignature(existing) === signature) {
    return {
      status: 200,
      body: {
        object: 'tomorrow-review-report',
        schemaVersion: REVIEW_STATS_SCHEMA,
        kind: normalizedKind,
        period: stats.period,
        created: false,
        persisted: true,
        report: reportView(existing, { stale: false }),
      },
    };
  }
  const generated = await generateReviewReport({
    kind: normalizedKind,
    stats,
    actor,
    periodStart: stats.period.startDay,
    transport: typeof deps.transport === 'function' ? deps.transport : null,
  });
  const text = generated && generated.text ? generated.text : '';
  const view = {
    kind: normalizedKind,
    periodStart: stats.period.startDay,
    periodEnd: stats.period.endDay,
    text,
    source: generated && generated.source === 'model' ? 'model' : 'rule',
    model: (generated && generated.model) || null,
    promptVersion: reviewPromptVersion(normalizedKind),
    generatedAt: new Date(at).toISOString(),
    stale: false,
  };
  let persisted = false;
  try {
    const saved = saveReviewReport({
      ownerId: actor,
      kind: normalizedKind,
      periodStart: stats.period.startDay,
      periodEnd: stats.period.endDay,
      stats,
      text,
      source: view.source,
      model: view.model,
      promptVersion: view.promptVersion,
      now: at,
    });
    persisted = !!(saved && saved.ok);
  } catch {
    persisted = false;
  }
  return {
    status: 200,
    body: {
      object: 'tomorrow-review-report',
      schemaVersion: REVIEW_STATS_SCHEMA,
      kind: normalizedKind,
      period: stats.period,
      created: true,
      persisted,
      ...(generated && generated.degraded ? { degraded: generated.degraded } : {}),
      ...(generated && generated.detail ? { degradedDetail: generated.detail } : {}),
      report: view,
    },
  };
}
