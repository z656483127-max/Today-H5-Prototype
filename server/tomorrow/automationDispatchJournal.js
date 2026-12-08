// The candidate queue and automation receipt are separate stores. Freeze the intent on disk before
// publishing and acknowledge the occurrence only after its candidate and route are known.
import { isDeepStrictEqual } from 'node:util';
import { persistStateAtomic } from '../../lib/atomicJson.js';
import { candidatePipelineEnabled, getPublishedSource, publishCandidate } from './candidatePipeline.js';
import { automationTaskDigest } from './automationState.js';

const error = (code,message) => ({ok:false,code,message});
export const automationStorageError = () => error('automation.storage_error','自动化依据或执行回执不可读写，未确认派发，请重试');
export const pendingConflict = () => error('automation.pending_conflict','上次派发与当前任务或触发周期不一致，请核对上次结果');

export function publishAutomationOccurrence({ actor, row, task, occurrence, sourceId, now, filePath, state }) {
  if(!candidatePipelineEnabled()) return error('candidate.disabled','候选生产接线未启用，本次未派发');
  if(!task || task.status !== 'succeeded' || !task.result) return error('automation.task_unavailable','关联任务尚无可核验的成功成果');
  const { id, pendingFire: previous } = row;
  const sameOccurrence = previous?.sourceId === sourceId;
  const digest = automationTaskDigest(task);
  if (sameOccurrence && previous.taskDigest !== digest) {
    const prior = getPublishedSource({actor,sourceKind:'plan',sourceId});
    if (!prior.ok) return prior;
    if (prior.publication) return pendingConflict();
  }
  const evidence = task.result.evidence || {};
  const sameIntent = sameOccurrence && previous.taskDigest === digest;
  const pending = {sourceId,taskDigest:digest,now:sameIntent ? previous.now : now,
    source:{id:'automation:' + id,automation:{id,occurrence:occurrence.key,taskDigest:digest}},
    payload:{fact:task.result.title || task.name,evidences:[{observedAt:evidence.occurredAt,text:evidence.quotes?.[0] ?? evidence.sourceText}],
      freshUntil:task.result.freshUntil ?? evidence.freshUntil},target:{type:'task',id:row.taskId}};
  if (sameIntent && !isDeepStrictEqual(previous, JSON.parse(JSON.stringify(pending)))) return automationStorageError();
  if (!sameIntent) {
    row.pendingFire = pending;
    if(!persistStateAtomic(filePath,state).ok) return automationStorageError();
  }
  // A retry reuses frozen evidence and the same producer identity. If the final
  // JSON write fails, consumers reject the candidate until this receipt commits.
  const published = publishCandidate({actor,sourceKind:'plan',sourceId:pending.sourceId,source:pending.source,
    payload:pending.payload,target:pending.target,now});
  // A prior SQLite success reports the original lane on replay, even if its TTL
  // elapsed while the final JSON rename was interrupted.
  if (published.code === 'admission.rejected' || published.lane === 'refuse'
      || (published.ok && published.duplicate && Date.parse(pending.payload.freshUntil) <= now)) {
    delete row.pendingFire;
    return persistStateAtomic(filePath,state).ok
      ? error('candidate.refused',published.message || '候选未通过准入、路由或已过期') : automationStorageError();
  }
  if(!published.ok || !['fast','queue'].includes(published.lane)) {
    return published.ok ? error('candidate.disabled','候选接线不可用') : published;
  }
  row.lastTriggeredAt = new Date(now).toISOString();
  row.dispatches = [...(row.dispatches || []).filter(receipt => receipt.sourceId !== sourceId),
    {sourceId,candidateId:published.candidateId,lane:published.lane,taskDigest:digest,at:row.lastTriggeredAt}];
  delete row.pendingFire;
  if(!persistStateAtomic(filePath,state).ok) return automationStorageError();
  return {ok:true,dispatched:{candidateId:published.candidateId,lane:published.lane},...(published.duplicate ? {duplicate:true} : {})};
}
