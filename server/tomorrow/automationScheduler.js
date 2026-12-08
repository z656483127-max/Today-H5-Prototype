import { withFileLock } from './fileLock.js';
import { persistStateAtomic } from '../../lib/atomicJson.js';
import { storeForOwner } from './authn/ownerStore.js';
import { readDeliveredCount } from './events/state.js';
import { publishAutomationOccurrence, pendingConflict, automationStorageError as unavailable } from './automationDispatchJournal.js';
import { NOTIFY_POLICIES, automationPath, validId, validTime, readAutomations, occurrenceOf } from './automationState.js';

export { NOTIFY_POLICIES } from './automationState.js';
export const AUTOMATION_DAILY_CAP = 5;
const error = (code,message) => ({ok:false,code,message});
const missing = () => error('automation.not_found','自动化不存在或当前账号不可用');
const validRequest = input => input && validId(input.actor) && validTime(input.now);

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
      const count = readDeliveredCount(actor, now);
      if (count === null) return unavailable();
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
      return publishAutomationOccurrence({ actor, row, task, occurrence, sourceId, now, filePath, state });
    });
  } catch { return unavailable(); }
}
