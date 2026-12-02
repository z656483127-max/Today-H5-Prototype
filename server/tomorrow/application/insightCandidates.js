// 照见候选应用服务（L4）：候选发现/落库/决策与毕业闭环；入口只调本服务。
export {
  findCandidates, saveCandidates, listPending, hasStalePending, decideCandidate,
  graduateCandidate, listEventsFor, currentFeedbackIds, createMemoryStore,
} from '../readModels/insightCandidates.js';
