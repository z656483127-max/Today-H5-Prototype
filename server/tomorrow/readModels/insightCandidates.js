// 照见候选读取模型（L3）：聚合发现域规则（L2）与事件/候选/记忆存储（L3）。
// HTTP 入口只依赖应用服务（L4），本层向应用层转出候选发现与决策能力。
export { findCandidates } from '../discovery/finder.js';
export { saveCandidates, listPending, hasStalePending, decideCandidate } from '../discovery/candidateStore.js';
export { graduateCandidate } from '../discovery/graduate.js';
export { listEventsFor, currentFeedbackIds } from '../discovery/eventReader.js';
export { createMemoryStore } from '../memory.js';
