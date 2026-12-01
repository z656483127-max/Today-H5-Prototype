import { isDeepStrictEqual } from 'node:util';
import { withFileLock } from './fileLock.js';
import { persistStateAtomic } from './feedback.js';
import { storeForOwner } from './authn/ownerStore.js';
import { readDayState } from './events/state.js';
import { localDayKey } from './events/identity.js';
import { candidatePipelineEnabled, getPublishedSource, publishCandidate } from './candidatePipeline.js';
import { NOTIFY_POLICIES, automationPath, validId, validTime, readAutomations, occurrenceOf, automationTaskDigest } from './automationState.js';

export { NOTIFY_POLICIES } from './automationState.js';
export const AUTOMATION_DAILY_CAP = 5;
const error = (code,message) => ({ok:false,code,message});
const missing = () => error('automation.not_found','自动化不存在或当前账号不可用');
const unavailable = () => error('automation.storage_error','自动化依据或执行回执不可读写，未确认派发，请重试');
const validRequest = input => input && validId(input.actor) && validTime(input.now);
const pendingConflict = () => error('automation.pending_conflict','上次派发与当前任务或触发周期不一致，请核对上次结果');

export function dueAutomations(input = {}) {
  if(!validRequest(input)) return error('automation.invalid_input','需要有效账号和毫秒时间戳');
  try {
    return readAutomations().automations.filter(row => row.actor === input.actor).map(row => ({row,occurrence:occurrenceOf(row,input.now)}))
      .filter(({occurrence}) => occurrence?.due).sort((a,b) => a.occurrence.at - b.occurrence.at || (a.row.id < b.row.id ? -1 : a.row.id > b.row.id ? 1 : 0))
      .map(({row}) => ({id:row.id,taskId:row.taskId,notifyPolicy:row.notifyPolicy}));
  } catch { return unavailable(); }
}

export function fireAutomation(input = {}) {
  if(!validRequest(input) || !validId(input.id)) return missing();
  const {actor,id,now} = input;
  const filePath = automationPath();
  try {
    return withFileLock(filePath,() => {
      const state = readAutomations(filePath), row = state.automations.find(row => row.actor === actor && row.id === id);
      if(!row) return missing();
      const occurrence = occurrenceOf(row,now);
      if(!occurrence) return error('automation.not_due','自动化尚未到点、已停用或计划无效');
      if(!occurrence.due) return {ok:true,skipped:true,duplicate:true,reason:'already_triggered'};
      const daily = readDayState({actor,dayKey:localDayKey(now),fields:['deliveredToday']});
      if(!daily.ok) return unavailable();
      const hasCount = Object.hasOwn(daily.values || {},'deliveredToday');
      const count = hasCount ? daily.values.deliveredToday?.count : 0;
      if(!Number.isSafeInteger(count) || count < 0) return unavailable();
      if(count >= AUTOMATION_DAILY_CAP) return error('quota_exceeded','当天推送已达上限5条，本次未派发');
      const sourceId = 'automation:' + id + ':' + occurrence.key;
      const previous = row.pendingFire;
      const sameOccurrence = previous?.sourceId === sourceId;
      // A new daily occurrence can replace yesterday's unconfirmed intent. The
      // old SQLite row remains ineligible because it never receives a JSON receipt.
      if (previous && !sameOccurrence) {
        const earlierDaily = row.schedule.type === 'daily' && previous.source.automation.occurrence.startsWith('daily:')
          && previous.now < occurrence.at;
        if (!earlierDaily) return pendingConflict();
      }
      if (previous && previous.now > now) return pendingConflict();
      const task = storeForOwner(actor).tasks.get(row.taskId);
      if(row.notifyPolicy === 'if_action' && (!task || task.status !== 'succeeded' || !Array.isArray(task.result?.items) || !task.result.items.length)) {
        row.lastTriggeredAt = new Date(now).toISOString();
        delete row.pendingFire;
        return persistStateAtomic(filePath,state).ok ? {ok:true,skipped:true,reason:'if_action_no_action'} : unavailable();
      }
      if(!candidatePipelineEnabled()) return error('candidate.disabled','候选生产接线未启用，本次未派发');
      if(!task || task.status !== 'succeeded' || !task.result) return error('automation.task_unavailable','关联任务尚无可核验的成功成果');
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
      if (sameIntent && !isDeepStrictEqual(previous, JSON.parse(JSON.stringify(pending)))) return unavailable();
      if (!sameIntent) {
        row.pendingFire = pending;
        if(!persistStateAtomic(filePath,state).ok) return unavailable();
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
          ? error('candidate.refused',published.message || '候选未通过准入、路由或已过期') : unavailable();
      }
      if(!published.ok || !['fast','queue'].includes(published.lane)) {
        return published.ok ? error('candidate.disabled','候选接线不可用') : published;
      }
      row.lastTriggeredAt = new Date(now).toISOString();
      row.dispatches = [...(row.dispatches || []).filter(receipt => receipt.sourceId !== sourceId),
        {sourceId,candidateId:published.candidateId,lane:published.lane,taskDigest:digest,at:row.lastTriggeredAt}];
      delete row.pendingFire;
      if(!persistStateAtomic(filePath,state).ok) return unavailable();
      return {ok:true,dispatched:{candidateId:published.candidateId,lane:published.lane},...(published.duplicate ? {duplicate:true} : {})};
    });
  } catch { return unavailable(); }
}
