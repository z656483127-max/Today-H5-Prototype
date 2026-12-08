import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-event-boundary-'));
Object.assign(process.env, { STORE_BACKEND: 'sqlite', STORE_DATA_DIR: dir,
  TOMORROW_CANDIDATE_PIPELINE_ENABLED: '1', TOMORROW_AUTHN_ENABLED: '0' });

const { decideEventSource } = await import('../judge/eventSource.js');
const { buildTags, depthOf, tagBehavior } = await import('../judge/behaviorTag.js');
const { recordCalendarSaved, recordPlanConfirmed } = await import('./ingest.js');
const { recordEvent } = await import('./record.js');
const { ensureSqlite } = await import('../../store/sqlite.js');

after(() => {
  globalThis.__todaySqlite?.close();
  delete globalThis.__todaySqlite;
  fs.rmSync(dir, { recursive:true, force:true });
});

test('classification computes projections and tags without creating the event database', () => {
  const decision = decideEventSource({ actor:'account', channel:'calendar', entryId:'entry-1', text:'注意开会', when:null });
  assert.deepEqual(decision.event.project, [{ target:'calendar', targetId:'entry-1' }]);
  assert.deepEqual(decision.event.tags, buildTags({ text:'注意开会', channel:'calendar', domain:'calendar', trust:'calendar' }));
  assert.equal(decision.event.depth, depthOf({ hasProjection:true, tags:decision.event.tags, channel:'calendar' }));
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('admission and routing precede the new event, and its A9 value matches the judge', () => {
  const db = ensureSqlite();
  db.exec(`CREATE TEMP TRIGGER require_route_before_event BEFORE INSERT ON tomorrow_events
    WHEN NEW.actor='route-before' AND NOT EXISTS (
      SELECT 1 FROM tomorrow_candidate_routes WHERE actor=NEW.actor AND source_id=NEW.event_id
    ) BEGIN SELECT RAISE(ABORT,'no routing decision'); END`);
  try {
    const actor = 'route-before';
    const title = '提醒你明天有会议';
    const r = recordCalendarSaved({actor,entry:{id:'entry',title}});
    assert.equal(r.ok,true,JSON.stringify(r));
    assert.equal(r.candidateAdmission.ok,true);
    assert.equal(r.candidateAdmission.lane,'queue');
    const row = db.prepare('SELECT tags_json FROM tomorrow_events WHERE actor=? AND event_id=?').get(actor,r.eventId);
    assert.equal(JSON.parse(row.tags_json).behavior.value,tagBehavior({text:title}).behavior);
  } finally { db.exec('DROP TRIGGER require_route_before_event'); }
});

test('a confirmed plan keeps its event receipt even when the optional legacy backlink cannot be updated', () => {
  const db = ensureSqlite();
  const taskId = 'plan-backlink-unavailable';
  db.prepare('INSERT INTO tasks (id, name) VALUES (?, ?)').run(taskId, '准备材料');
  db.exec(`CREATE TEMP TRIGGER reject_legacy_link BEFORE UPDATE OF event_id ON tasks
    BEGIN SELECT RAISE(ABORT, 'legacy task unavailable'); END`);
  try {
    const actor = 'backlink-owner';
    const result = recordPlanConfirmed({ actor, task: { id: taskId, name: '准备材料' }, run: { text: '准备材料' } });
    assert.equal(result.ok, true);
    const projection = db.prepare('SELECT e.actor FROM tomorrow_events e JOIN tomorrow_projections p USING (event_id) WHERE e.event_id=? AND p.target=? AND p.target_id=?')
      .get(result.eventId, 'task', taskId);
    assert.equal(projection.actor, actor);
    assert.equal(db.prepare('SELECT event_id FROM tasks WHERE id=?').get(taskId).event_id, null);
  } finally {
    db.exec('DROP TRIGGER reject_legacy_link');
  }
});

test('a failed raw write rolls back the admitted candidate, route and queue together', () => {
  const db = ensureSqlite();
  db.exec(`CREATE TEMP TRIGGER rollback_event_and_candidate BEFORE INSERT ON tomorrow_projections
    WHEN NEW.target_id='break-projection' BEGIN SELECT RAISE(ABORT,'synthetic failure'); END`);
  const actor = 'rollback-event';
  try {
    const failed = recordEvent({actor,channel:'chat',text:'一条带有单独证据的观察',project:[{target:'memory',targetId:'break-projection'}]});
    assert.equal(failed.ok,false);
    assert.equal(failed.code,'event_write_failed');
    for (const table of ['tomorrow_events','tomorrow_event_candidate_sources','tomorrow_admission_candidates','tomorrow_candidate_routes','tomorrow_route_queue']) {
      assert.equal(db.prepare('SELECT count(*) AS n FROM ' + table + ' WHERE actor=?').get(actor).n,0,table);
    }
  } finally { db.exec('DROP TRIGGER rollback_event_and_candidate'); }
});
