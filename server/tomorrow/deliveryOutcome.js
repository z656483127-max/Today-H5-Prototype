// deliveryOutcome.js —— 9 态 actOutcome 的单一映射入口（G3 ③，2026-12-11）
//
// 纯映射在 contracts/pipelineStates.js（零依赖共享契约）；本文件只做应用层再导出，
// 供 L4 application/feed、pushGuardian 与测试按「投递结果」语义引用。
// 落库：server/store/deliveryJournal.js（开关 TOMORROW_DELIVERY_OUTCOME_JOURNAL）。
export {
  ACT_OUTCOMES, isActOutcome, actOutcomeOf, actOutcomeOfObservation, deliveryJudgmentOf,
  nextDeferral as applyImportanceDeferral,
} from './contracts/pipelineStates.js';
