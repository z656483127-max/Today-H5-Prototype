// P1 记忆管家（cc 2026-12-08，AGENT-ROLES 方案 §P1；用户决定：高敏与槽位改模型判断、规则兜底）【shared-contract，纯函数零依赖】
// 并进每轮那次后台维护调用（memory/maintenance.js），不新增调用次数：
//   「敏感度」——给还没标过的记忆条目逐条标敏感类别（健康/财务/证件/他人隐私/亲密关系/普通）；标完写回条目，
//               画像、常驻、索引按标签排除高敏（规则 PROFILE_SENSITIVE_RE / T9 只在没标签时兜底）。
//   「规则复核」——规则槽位（城市/工作/称呼/饮食/我的X是Y）按新说法把旧条目判了失效；模型复核这次判得对不对，
//               判错的恢复（先规则、再模型：规则给出快速结果，模型纠偏）。
// 提示词片段已集中到 prompts/maintenance.js（文本逐字未改）；这里 re-export 保持既有调用方与测试不变。
import { LABEL_TASK, REVIEW_TASK, labelSection, reviewSection } from '../prompts/maintenance.js';

export { LABEL_TASK, REVIEW_TASK, labelSection, reviewSection };

export const SENSITIVITY_LEVELS = Object.freeze(['normal', 'health', 'finance', 'identity', 'others', 'intimate']);
export const SENSITIVITY_LABEL = Object.freeze({ normal: '普通', health: '健康', finance: '财务', identity: '证件/账号', others: '他人隐私', intimate: '亲密关系' });
export const MAX_LABELS_PER_CALL = 20;
export const MAX_REVIEWS_PER_CALL = 5;

// 只认清单内编号与合法类别；没标到的条目留空（下次再标），不猜
export function parseLabels(value, facts) {
  const rows = value && Array.isArray(value.labels) ? value.labels : [];
  const out = new Map();
  for (const r of rows) {
    const m = r && typeof r.id === 'string' ? r.id.trim().match(/^s(\d{1,3})$/) : null;
    const f = m ? facts[Number(m[1]) - 1] : null;
    const level = r && typeof r.level === 'string' ? r.level.trim().toLowerCase() : '';
    if (f && SENSITIVITY_LEVELS.includes(level) && !out.has(f.factId)) out.set(f.factId, level);
  }
  return [...out].map(([factId, level]) => ({ factId, level }));
}

export function parseReviews(value, reviews) {
  const rows = value && Array.isArray(value.review) ? value.review : [];
  const out = new Map();
  for (const r of rows) {
    const m = r && typeof r.id === 'string' ? r.id.trim().match(/^r(\d{1,2})$/) : null;
    const item = m ? reviews[Number(m[1]) - 1] : null;
    if (item && typeof r.valid === 'boolean' && !out.has(item.oldFactId)) {
      out.set(item.oldFactId, { oldFactId: item.oldFactId, newFactId: item.newFactId, valid: r.valid, reason: typeof r.reason === 'string' ? r.reason.slice(0, 200) : '' });
    }
  }
  return [...out.values()];
}
