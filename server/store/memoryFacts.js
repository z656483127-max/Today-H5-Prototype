import { candidateLabels, candidateConflictWith, confirmExtracted } from '../tomorrow/memory/extractConfirmation.js';
import { deleteEvent, recordEvent } from '../tomorrow/events/record.js';
import { projectCurrentMemory, withMemoryProjection } from '../tomorrow/memory/projection.js';
import { candidatePipelineEnabled } from '../tomorrow/candidatePipeline.js';
import { recordMemorySaved, recordMemoryVersion } from './eventCommands.js';

// Only the still-current fact version may update the event projection. The fact
// write remains committed even if the optional candidate receipt reports failure.
export function projectWrittenFact(store, actor, result, priorFact) {
  const projection = projectCurrentMemory(store, actor, result.fact, fact => priorFact
    ? recordMemoryVersion({actor, oldFact:priorFact, newFact:fact})
    : recordMemorySaved({actor, fact}));
  if (!candidatePipelineEnabled()) return result;
  if (!projection.ok) return {...result, memoryCommitted:true, candidateAdmission:{
    ok:false, code:projection.code || 'candidate_queue.storage_error', message:projection.message || projection.error,
  }};
  return projection.candidateAdmission ? {...result,candidateAdmission:projection.candidateAdmission} : result;
}

export function saveSubmittedFact(store, actor, input, {id, project, maintenanceLabels = false}) {
  // Only trusted maintenance callers opt in. Never re-submit historical text as a new statement.
  if (maintenanceLabels) return store.labelTopics(actor, input, { writer: 'steward' });
  // 候选确认：主题/目标类随候选一起入库（没有候选时 labels={}，行为不变）。
  const labels = candidateLabels(actor, input);
  const conflictWith = candidateConflictWith(actor, input);
  const merged = {...input, ...labels, domain:input.domain ?? labels.domain};
  const result = confirmExtracted(actor,input) || store.save(actor,{...merged,factId:id});
  // P0-B：更正候选确认 → 旧冲突事实失效（不删；已有槽位自动 supersede 的跳过——幂等）。
  if (result && result.ok && result.fact && !result.duplicate && Array.isArray(conflictWith) && conflictWith.length) {
    try { store.supersedeByStatement(actor, conflictWith.map((factId) => ({ factId, reason: '新说法更正（候选确认）' })), { text: input.text, at: Date.now() }); } catch { /* 对账失败不影响入库 */ }
  }
  return project && result.ok && result.fact && !result.duplicate ? projectWrittenFact(store,actor,result) : result;
}

function retireProjections(db, store, actor, id, links) {
  const now = new Date().toISOString();
  for (const row of links) {
    if (row.channel !== 'memory') {
      // A legacy event could be shared with an independently authored plan or calendar.
      db.prepare("UPDATE tomorrow_projections SET removed_at=? WHERE event_id=? AND target='memory' AND target_id=?").run(now,row.event_id,id);
      continue;
    }
    const siblings = db.prepare(`SELECT target_id FROM tomorrow_projections WHERE event_id=?
      AND target='memory' AND target_id<>? AND removed_at IS NULL`).all(row.event_id,id);
    for (const {target_id} of siblings) {
      const other = store.get(actor,target_id);
      if (other.code === 'not_found') continue;
      if (!other.ok) throw Error(other.message);
      const restored = recordMemorySaved({actor, fact:other.fact});
      if (!restored.ok || restored.eventId === row.event_id) throw Error('无法分离共用记忆事件');
    }
    const retired = deleteEvent({actor, eventId:row.event_id});
    if (!retired.ok) throw Error(retired.error);
  }
  if (links.length) {
    const audit = recordEvent({actor, channel:'system', text:'删除：memory/' + id, depth:'shallow', sourceKey:'||||memory-removed:' + id});
    if (!audit.ok) throw Error(audit.error);
  }
}

export function deleteMemory(store, actor, id, {force=false, version} = {}) {
  let finishProjection = false;
  const result = withMemoryProjection(db => {
    const links = db.prepare(`SELECT e.event_id, e.channel FROM tomorrow_events e
      JOIN tomorrow_projections p USING(event_id) WHERE e.actor=? AND p.target='memory'
      AND p.target_id=? AND p.removed_at IS NULL`).all(actor,id);
    // Validate the owner, version and nightly receipt under the JSON lock before any
    // projection writes. A projection error then aborts both sides of the deletion.
    const projection = links.length ? {retire:() => retireProjections(db,store,actor,id,links)} : {};
    const removed = force ? store.removeForce(actor,id,projection) : store.remove(actor,id,version,projection);
    if (!removed.ok) {
      // Legacy links alone cannot distinguish an interrupted delete from a compressed
      // source whose rollback receipt was subsequently invalidated.
      if (removed.code === 'not_found' && links.length) {
        return {ok:false,code:'conflict',message:'缺少原记忆已删除的凭据，无法清理关联事件'};
      }
      if (removed.code !== 'projection_pending') return removed;
      projection.retire?.();
    }
    finishProjection = links.length > 0 || removed.code === 'projection_pending';
    return force ? {ok:true,removed:[id]} : {ok:true};
  });
  if (result.ok && finishProjection) {
    const finished = store.finishProjectionDelete(actor,id);
    if (!finished.ok) return finished;
  }
  return result;
}
