// judge/importanceDeferral.js —— 重要度二分 + 延迟记账（G3 ②，2026-12-11）
//
// Today：assessments[].verdict ∈ important / not_important（二分）；summary 另有
// selected / pendingImportant 计数与两张反向清单；事件对象带 importanceDeferralCount /
// importancePendingSince。「重要度不够 → 挂着 → 记一次延后 → 计数+1」。
// 我们的口径（任务卡 2026-12-11）：重要项挂起只累计、不放弃；不重要项超过 N 次放弃（abandoned）。
//
// 纯值/纯函数集中在 contracts/pipelineStates.js（L2 与 L3/L4 共用同一份），本文件是 judge 层的语义入口。
export {
  IMPORTANCE_LEVELS, IMPORTANCE_SELECTIONS, normalizeImportance, selectionOf, nextDeferral, selectionLists,
} from '../contracts/pipelineStates.js';
