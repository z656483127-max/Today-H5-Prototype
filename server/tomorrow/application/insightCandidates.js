// 照见候选应用服务（L4）：候选发现/落库/决策与毕业闭环；入口只调本服务。
export {
  findCandidates, saveCandidates, listPending, hasStalePending, decideCandidate,
  graduateCandidate, listEventsFor, currentFeedbackIds, createMemoryStore,
} from '../readModels/insightCandidates.js';

import {requireMemoryEdit} from '../readModels/memoryAuthorization.js';
import {decideCandidate as decide,createMemoryStore as memory} from '../readModels/insightCandidates.js';
// Authorization precedes candidate mutation as well as the memory write.
export function acknowledgeCandidate({actor,candidateId}={}) {
 const denied=requireMemoryEdit(actor);if(denied)return denied;
 const result=decide({actor,candidateId,decision:'ack'});if(!result.ok)return result;
 const saved=memory().save(actor,{text:'照见候选：'+candidateId,scope:'global',certainty:'inferred',source:'照见 · 你认的候选'});
 return saved.ok?{...result,memoryWritten:true}:saved;
}
