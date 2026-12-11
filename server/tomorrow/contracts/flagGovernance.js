// G4 治理层 · 开关生命周期审计（纯函数，无 I/O，供门禁测试与 scripts/ops/flag-governance.mjs 共用）。
//
// 事实源：docs/env-registry.json。category=feature-flag 的每一条必须带：
//   stage     experiment | beta | ga | remove（含义见 registry.governance.stages）
//   owner     registry.governance.owners 里的责任人键
//   since     进入当前 stage 的日期（YYYY-MM-DD，UTC 口径）
//   reviewBy  到期复查日（YYYY-MM-DD）；过期 = 告警
// 门禁口径（任务卡 G4 ②）：
//   · stage=ga 且 since 起超过 gaRemovalDeadlineDays（默认 30）天 → 告警：全开了就该删开关代码；
//   · reviewBy < 今天 → 告警：到期没复查；
//   · 结构缺失/非法/owner 不认识/since 晚于今天/reviewBy 不晚于 since → 错误（测试直接红）。
//
// 为什么「告警」也让门禁红：告警只有能拦住合并才有意义。日期都留了未来余量，平时全绿；
// 真到期那天红的是本门禁，机器可读的 code（review_overdue / ga_removal_due）直接告诉下一任该干什么。
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 864e5;

export const STAGES = Object.freeze(['experiment', 'beta', 'ga', 'remove']);
export const DEFAULT_GA_REMOVAL_DEADLINE_DAYS = 30;
export const REQUIRED_FIELDS = Object.freeze(['stage', 'owner', 'since', 'reviewBy']);

function isDate(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const ms = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

/** UTC 日期（YYYY-MM-DD）：门禁只比日期，不受本机时区/夏令时影响。 */
export function utcToday(now = new Date()) {
  return new Date(now.getTime()).toISOString().slice(0, 10);
}

/** b - a 的天数（两个 YYYY-MM-DD；纯 UTC，整数）。 */
export function daysBetween(a, b) {
  return Math.floor((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / DAY_MS);
}

function positiveInt(value, fallback) {
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

/**
 * 审计整份 registry。
 * @returns {{ok: boolean, today: string, errors: Array, alarms: Array, counts: {total:number, byStage:Record<string,number>}, gaRemovalDeadlineDays:number}}
 */
export function auditRegistry(registry, { today = utcToday() } = {}) {
  const errors = [];
  const alarms = [];
  const vars = Array.isArray(registry && registry.vars) ? registry.vars : [];
  const governance = (registry && registry.governance) || {};
  const owners = governance.owners && typeof governance.owners === 'object' ? Object.keys(governance.owners) : [];
  const gaDeadline = positiveInt(governance.gaRemovalDeadlineDays, DEFAULT_GA_REMOVAL_DEADLINE_DAYS);
  const byStage = Object.fromEntries(STAGES.map((stage) => [stage, 0]));

  if (!governance || typeof governance !== 'object' || !owners.length) {
    errors.push({ code: 'governance_missing', message: 'registry.governance.owners 缺失或为空' });
  }

  const featureFlags = vars.filter((item) => item && item.category === 'feature-flag');
  for (const item of featureFlags) {
    const name = String(item.name || '?');
    for (const field of REQUIRED_FIELDS) {
      if (item[field] == null || item[field] === '') {
        errors.push({ code: 'field_missing', flag: name, field, message: name + ' 缺少 ' + field });
      }
    }
    if (item.stage != null && !STAGES.includes(item.stage)) {
      errors.push({ code: 'stage_invalid', flag: name, message: name + ' stage 非法：' + item.stage });
    } else if (STAGES.includes(item.stage)) {
      byStage[item.stage] += 1;
    }
    if (item.owner != null && !owners.includes(item.owner)) {
      errors.push({ code: 'owner_unknown', flag: name, message: name + ' owner 不在 governance.owners：' + item.owner });
    }
    for (const field of ['since', 'reviewBy']) {
      if (item[field] != null && !isDate(item[field])) {
        errors.push({ code: 'date_invalid', flag: name, field, message: name + ' ' + field + ' 不是 YYYY-MM-DD：' + item[field] });
      }
    }
    if (isDate(item.since) && isDate(today) && daysBetween(today, item.since) > 0) {
      errors.push({ code: 'since_future', flag: name, message: name + ' since 晚于今天（' + item.since + ' > ' + today + '）' });
    }
    if (isDate(item.since) && isDate(item.reviewBy) && daysBetween(item.since, item.reviewBy) <= 0) {
      errors.push({ code: 'review_not_after_since', flag: name, message: name + ' reviewBy 必须晚于 since（' + item.since + ' → ' + item.reviewBy + '）' });
    }
    if (isDate(item.reviewBy) && isDate(today) && daysBetween(item.reviewBy, today) > 0) {
      alarms.push({
        code: 'review_overdue',
        flag: name,
        owner: item.owner || null,
        stage: item.stage || null,
        reviewBy: item.reviewBy,
        overdueDays: daysBetween(item.reviewBy, today),
        message: name + ' 复查日 ' + item.reviewBy + ' 已过 ' + daysBetween(item.reviewBy, today) + ' 天（owner=' + (item.owner || '?') + '）',
      });
    }
    if (item.stage === 'ga' && isDate(item.since) && isDate(today) && daysBetween(item.since, today) > gaDeadline) {
      alarms.push({
        code: 'ga_removal_due',
        flag: name,
        owner: item.owner || null,
        stage: 'ga',
        since: item.since,
        gaDays: daysBetween(item.since, today),
        message: name + ' 全开（ga）已 ' + daysBetween(item.since, today) + ' 天，超过 ' + gaDeadline
          + ' 天未删开关代码（owner=' + (item.owner || '?') + '）',
      });
    }
  }

  return {
    ok: errors.length === 0 && alarms.length === 0,
    today,
    errors,
    alarms,
    counts: { total: featureFlags.length, byStage },
    gaRemovalDeadlineDays: gaDeadline,
  };
}

/** 按 stage 汇总（人看的报告 / 完成记录用）。 */
export function stageSummary(registry) {
  const vars = Array.isArray(registry && registry.vars) ? registry.vars : [];
  const rows = vars.filter((item) => item && item.category === 'feature-flag');
  return Object.fromEntries(STAGES.map((stage) => [stage, rows.filter((item) => item.stage === stage).length]));
}
