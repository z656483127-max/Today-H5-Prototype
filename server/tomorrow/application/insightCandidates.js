// 照见候选应用服务（L4）：候选发现/落库/决策与毕业闭环；入口只调本服务。
// A5/G3：读口质量闸（纯 helper，不改 memory/**）——送达「照见」的候选先排除
// question/greeting/meta_test/system_outcome/指令回声/内部主题噪声；旧库里的脏候选也在读取时滤掉；
// 全部被滤掉时如实返回空数组（不编洞察）。A2 分型合并后 fact.kind=system_outcome|meta_test 会直接被排除。
export {
  saveCandidates, hasStalePending, decideCandidate,
  graduateCandidate, listEventsFor, currentFeedbackIds, createMemoryStore,
} from '../readModels/insightCandidates.js';

import {
  findCandidates as findCandidatesBase,
  listPending as listPendingBase,
} from '../readModels/insightCandidates.js';
import {
  eventNoiseOf, factNoiseOf, insightNoiseOf,
} from '../insightQuality.js';
import {requireMemoryEdit} from '../readModels/memoryAuthorization.js';
import {decideCandidate as decide,createMemoryStore as memory} from '../readModels/insightCandidates.js';

// 发现（读口）：先滤输入事件/事实，再滤输出候选文案（含「…」里的旧主题）。
export function findCandidates({ events = [], facts = [], ...rest } = {}) {
  const cleanEvents = (Array.isArray(events) ? events : []).filter((e) => eventNoiseOf(e) === null);
  const cleanFacts = (Array.isArray(facts) ? facts : []).filter((f) => factNoiseOf(f) === null);
  const found = findCandidatesBase({ events: cleanEvents, facts: cleanFacts, ...rest });
  return (Array.isArray(found) ? found : []).filter((c) => !c || insightNoiseOf(c.text) === null);
}

// 待定候选（读口）：过滤旧库里已落库的低质候选；仍按原顺序取前 limit 条。
export function listPending({ limit = 10, ...rest } = {}) {
  const want = Number.isSafeInteger(Number(limit)) && Number(limit) > 0 ? Number(limit) : 10;
  let rows;
  try { rows = listPendingBase({ ...rest, limit: Math.max(want, 100) }); } catch (_) { rows = []; }
  return (Array.isArray(rows) ? rows : [])
    .filter((c) => !c || insightNoiseOf(c.text) === null)
    .slice(0, want);
}

// Authorization precedes candidate mutation as well as the memory write.
export function acknowledgeCandidate({actor,candidateId}={}) {
 const denied=requireMemoryEdit(actor);if(denied)return denied;
 const result=decide({actor,candidateId,decision:'ack'});if(!result.ok)return result;
 const saved=memory().save(actor,{text:'照见候选：'+candidateId,scope:'global',certainty:'inferred',source:'照见 · 你认的候选'});
 return saved.ok?{...result,memoryWritten:true}:saved;
}
