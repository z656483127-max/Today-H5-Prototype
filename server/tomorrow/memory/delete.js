import { deleteEvent, recordEvent } from '../events/record.js';
import { recordMemorySaved } from '../events/ingest.js';
import { withMemoryProjection } from './projection.js';

// The SQLite transaction hides partial projection changes. A failed JSON remove rolls
// them back. If the final SQLite commit fails, active owner links identify a safe retry.
export function deleteMemory(store, actor, id, {force=false, version} = {}) {
  return withMemoryProjection(db => {
    const links = db.prepare(`SELECT e.event_id, e.channel FROM tomorrow_events e
      JOIN tomorrow_projections p USING(event_id) WHERE e.actor=? AND p.target='memory'
      AND p.target_id=? AND p.removed_at IS NULL`).all(actor,id);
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
    const removed = force ? store.removeForce(actor,id) : store.remove(actor,id,version);
    const recover = !removed.ok && removed.code === 'not_found' && links.length > 0;
    if (!removed.ok && !recover) return removed;
    return force ? {ok:true,removed:[id]} : {ok:true};
  });
}
