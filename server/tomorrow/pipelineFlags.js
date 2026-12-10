// pipelineFlags.js —— G3「判断与投递管道」独立开关（2026-12-11）
//
// 约定：每项一个开关、默认关（只有字面量 '1' 才开）；关闭时该能力的所有写入/读侧加性字段都不出现，
// 既有推送/feed 行为逐字不变。新增开关同步登记 docs/env-registry.json（env-registry 测试会拦漏登记）。
// 这里集中读 env 字面量，避免各模块自己读 env 造成口径漂移（登记门见 server/tomorrow/env-registry.test.mjs）。
export const eventContractV2Enabled = (env = process.env) => env.TOMORROW_EVENT_CONTRACT_V2 === '1';
export const admissionStateV2Enabled = (env = process.env) => env.TOMORROW_ADMISSION_STATE_V2 === '1';
export const importanceLedgerEnabled = (env = process.env) => env.TOMORROW_IMPORTANCE_LEDGER === '1';
export const actOutcomeV2Enabled = (env = process.env) => env.TOMORROW_ACT_OUTCOME_V2 === '1';
export const deliveryOutcomeJournalEnabled = (env = process.env) => env.TOMORROW_DELIVERY_OUTCOME_JOURNAL === '1';
export const relayV2Enabled = (env = process.env) => env.TOMORROW_RELAY_V2 === '1';
export const sourceRunsEnabled = (env = process.env) => env.TOMORROW_SOURCE_RUNS === '1';
export const fairFeedEnabled = (env = process.env) => env.TOMORROW_FAIR_FEED === '1';
export const admissionVisibilityEnabled = (env = process.env) => env.TOMORROW_ADMISSION_VISIBILITY === '1';

// 延迟记账阈值（N）：挂起次数 > N 的「不重要」项放弃；重要项只累计不放弃。
// 非正整数/缺失一律回落 3（不因配置错把记账变成 0 次）。
export const DEFAULT_IMPORTANCE_DEFERRAL_MAX = 3;
export function importanceDeferralMax(env = process.env) {
  const raw = Number(env.TOMORROW_IMPORTANCE_DEFERRAL_MAX);
  return Number.isSafeInteger(raw) && raw >= 1 && raw <= 100 ? raw : DEFAULT_IMPORTANCE_DEFERRAL_MAX;
}

// 公平排期等待阈值：挂起超过 24h 的项在 feed 排序里提一档（aged_fairness 的最小实现）。
export const FAIR_WAIT_MS = 24 * 3600 * 1000;
