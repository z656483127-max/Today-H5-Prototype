// 统一质检层入口（D 线 · 底座第四期 2026-12-10）【L3】
// 三个出口：
//   ① 登记表   —— checks.js（现有核对项的唯一清单：谁守什么、命中算哪一类）
//   ② 单次核对 —— measureChatOutput / measureCardOutput（给定输入把相关核对跑一遍，逐项三态）
//   ③ 每轮摘要 —— createQualityTurn / qualityEmit（消费事件，每轮给运行账补一条 quality 摘要）
// F1 质检前移（2026-12-11）：precheck.js —— 发出前拦下「明显没做成」→ 模型重写一次 → 再核 → 通过才发；
//   失败回退 reply.js 版本（含更正），并落 quality.precheck 观察事件。开关同为 TOMORROW_QUALITY_V1（默认关）。
// 设计约束：只读 reply.js 与 tckCard.js（只 import 纯函数），不改任何判定与正文；
//           运行时开关 TOMORROW_QUALITY_V1 默认关，关时包装器原样返回下游 emit / 原样调用 turn.generate。
export {
  QUALITY_SCHEMA, SURFACES, CLASSES, CHECKS, CHECK_IDS,
  checkById, checksFor, checkIdSet, checkIdOfClaim,
} from './checks.js';
export { measureChatOutput, summarize, chatCheckIds } from './chatOutput.js';
export { measureCardOutput, DAY_IN_TITLE_RE } from './cardOutput.js';
export {
  PRECHECK_SCHEMA, PRECHECK_EVENT, PRECHECK_FLAG, precheckV1Enabled,
  captureEmissions, outputFacts, decidePrecheck, verifyRewrite, rewriteWithTurn,
  createQualityPrecheck, safeRewrite, replayChatCases,
  extractArtifactMarkers, realArtifactsOf, buildRewriteMessages, ensureArtifactCards,
} from './precheck.js';
export {
  QUALITY_TURN_SCHEMA, QUALITY_STEP_NAME, QUALITY_FLAG, qualityV1Enabled,
  createQualityTurn, qualityEmit, decodeQualityStep,
} from './turn.js';
