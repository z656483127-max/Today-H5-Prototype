import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { recordFeedbackSaved } from './ingest.js';
import { cascadeDelete, deleteEvent, recordEvent, retireFeedbackProjection } from './record.js';
import { eventIdOf } from './identity.js';

const db = new DatabaseSync(':memory:');
globalThis.__todaySqlite = db;
after(() => { delete globalThis.__todaySqlite; db.close(); });

const when = '2026-11-30T08:00:00.000Z';
const save = (actor, id, kind = 'dismiss') =>
  recordFeedbackSaved({ actor, fb: { feedbackId: id, taskId: 'same-task', kind, createdAt: when } });
const retire = (actor, feedbackId) => retireFeedbackProjection({ actor, feedbackId });
const source = (id) => db.prepare('SELECT * FROM tomorrow_events WHERE event_id = ?').get(id);
const activeLinks = (id) => db.prepare('SELECT target_id FROM tomorrow_projections WHERE event_id = ? AND removed_at IS NULL ORDER BY target_id')
  .all(id).map((row) => row.target_id);

test('同一时刻同一任务的两条反馈有独立源，重放不增加观测次数', () => {
  const actor = 'independent';
  const first = save(actor, 'fb-first', 'not_interested');
  const second = save(actor, 'fb-second');
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.notEqual(first.eventId, second.eventId);
  assert.notEqual(source(first.eventId).identity_key, source(second.eventId).identity_key);
  assert.equal(first.eventId, eventIdOf(actor, source(first.eventId).identity_key));
  assert.deepEqual(source(first.eventId).identity_key.split('|').slice(0, 4), ['', '', '', '']);
  assert.equal(save(actor, 'fb-second').eventId, second.eventId);
  assert.equal(source(second.eventId).observation_count, 1);

  const anotherActor = save('another', 'fb-first');
  assert.deepEqual(retire(actor, 'fb-first'), { ok: true, retired: 1 });
  assert.ok(source(first.eventId).deleted_at);
  assert.equal(source(first.eventId).text, null);
  assert.deepEqual(activeLinks(second.eventId), ['fb-second']);
  assert.deepEqual(activeLinks(anotherActor.eventId), ['fb-first']);
  assert.equal(retire(actor, 'fb-first').retired, 0);
  assert.equal(save(actor, 'fb-first').code, 'conflict');
});

test('墓碑后的投影清理可重试，且同目标的其他账号投影不受影响', () => {
  const targetId = 'retry-scoped-projection';
  const project = [{ target: 'memory', targetId }];
  const owner = 'tombstone-owner';
  const other = 'tombstone-other';
  const own = recordEvent({ actor: owner, channel: 'memory', text: 'owner', project, forceNew: true });
  const foreign = recordEvent({ actor: other, channel: 'memory', text: 'other', project, forceNew: true });
  assert.ok(own.ok && foreign.ok);
  assert.ok(source(own.eventId) && source(foreign.eventId), 'both event fixtures must be persisted');
  deleteEvent({ actor: other, eventId: own.eventId });
  assert.equal(source(own.eventId).text, 'owner');
  assert.deepEqual(activeLinks(own.eventId), [targetId]);

  db.exec(`CREATE TEMP TRIGGER interrupt_tombstone_projection BEFORE UPDATE ON tomorrow_projections
    WHEN OLD.target_id = 'retry-scoped-projection' BEGIN SELECT RAISE(ABORT, 'interrupted cleanup'); END`);
  try {
    assert.equal(deleteEvent({ actor: owner, eventId: own.eventId }).ok, false);
    assert.ok(source(own.eventId).deleted_at);
    assert.deepEqual(activeLinks(own.eventId), [targetId]);
  } finally {
    db.exec('DROP TRIGGER interrupt_tombstone_projection');
  }
  const retried = cascadeDelete({ actor: owner, target: 'memory', targetId });
  assert.deepEqual(retried, { ok: true, removed: [own.eventId] });
  assert.deepEqual(activeLinks(own.eventId), []);
  assert.deepEqual(activeLinks(foreign.eventId), [targetId]);
  assert.equal(source(foreign.eventId).text, 'other');
});

test('旧共用源可逐条撤回，保留另一条投影，原文在首次撤回时清除', () => {
  const actor = 'shared';
  const id = recordEvent({ actor, channel: 'feedback', text: '旧反馈的原文', project: [
    { target: 'judgment', targetId: 'old-a' }, { target: 'judgment', targetId: 'old-b' },
  ] }).eventId;
  assert.equal(save(actor, 'old-a').code, 'conflict');
  assert.equal(retire(actor, 'old-a').retired, 1);
  assert.deepEqual(activeLinks(id), ['old-b']);
  assert.equal(source(id).deleted_at, null);
  assert.equal(source(id).text, null);
  assert.equal(save(actor, 'old-a').code, 'conflict');
  assert.equal(retire(actor, 'old-b').retired, 1);
  assert.deepEqual(activeLinks(id), []);
  assert.ok(source(id).deleted_at);
});

test('首次写入与故障恢复均拒绝重用旧孤儿投影，仅原时间和载荷一致的待办可恢复', () => {
  const actor = 'orphan';
  const fb = { feedbackId: 'orphan-id', kind: 'dismiss', taskId: 'new-task', createdAt: when };
  const old = recordEvent({ actor, channel: 'feedback', text: '早先撤回的评论',
    project: [{ target: 'judgment', targetId: fb.feedbackId }] });
  for (const allowReplay of [false, true]) {
    assert.equal(recordFeedbackSaved({ actor, fb, allowReplay }).code, 'conflict');
  }
  assert.equal(source(old.eventId).observation_count, 1);

  const intent = { ...fb, feedbackId: 'new-intent' };
  const saved = recordFeedbackSaved({ actor, fb: intent, allowReplay: false });
  assert.equal(saved.ok, true);
  assert.equal(recordFeedbackSaved({ actor, fb: intent, allowReplay: false }).code, 'conflict');
  for (const changes of [{ kind: 'not_interested' }, { taskId: 'other-task' }, { createdAt: '2026-12-01T08:00:00.000Z' }]) {
    assert.equal(recordFeedbackSaved({ actor, fb: { ...intent, ...changes }, allowReplay: true }).code, 'conflict');
  }
  const recovered = recordFeedbackSaved({ actor, fb: intent, allowReplay: true });
  assert.deepEqual(recovered, { ok: true, eventId: saved.eventId, replayed: true });
  assert.equal(source(saved.eventId).observation_count, 1);
});

test('历史共用源中的非 judgment 投影、同人非反馈原文均保留', () => {
  for (const channel of ['feedback', 'memory']) {
    const actor = 'mixed-' + channel;
    const id = recordEvent({ actor, channel, text: '原文', project: [
      { target: 'judgment', targetId: 'mixed' }, { target: 'memory', targetId: 'fact' },
    ] }).eventId;
    assert.equal(retire(actor, 'mixed').retired, 1);
    assert.deepEqual(activeLinks(id), ['fact']);
    assert.equal(source(id).deleted_at, null);
    assert.equal(source(id).text, channel === 'feedback' ? null : '原文');
  }
});

test('新增和撤回发生 SQLite 写错时事务回滚，重试各收敛一次', () => {
  const actor = 'retry';
  db.exec(`CREATE TEMP TRIGGER reject_feedback_projection BEFORE INSERT ON tomorrow_projections
    WHEN NEW.target_id = 'retry-fb' BEGIN SELECT RAISE(ABORT, 'injected insert failure'); END`);
  try {
    assert.equal(save(actor, 'retry-fb').code, 'storage_error');
    assert.equal(db.prepare('SELECT count(*) AS n FROM tomorrow_events WHERE actor = ?').get(actor).n, 0);
  } finally { db.exec('DROP TRIGGER reject_feedback_projection'); }
  const saved = save(actor, 'retry-fb');
  assert.equal(saved.ok, true);

  db.exec(`CREATE TEMP TRIGGER reject_feedback_retirement BEFORE UPDATE OF deleted_at ON tomorrow_events
    WHEN OLD.actor = 'retry' BEGIN SELECT RAISE(ABORT, 'injected withdrawal failure'); END`);
  try {
    assert.equal(retire(actor, 'retry-fb').code, 'storage_error');
    assert.deepEqual(activeLinks(saved.eventId), ['retry-fb']);
    assert.equal(source(saved.eventId).deleted_at, null);
  } finally { db.exec('DROP TRIGGER reject_feedback_retirement'); }
  assert.equal(retire(actor, 'retry-fb').retired, 1);
  assert.equal(retire(actor, 'retry-fb').retired, 0);
  assert.ok(source(saved.eventId).deleted_at);
});

test('评价里的引文保留在可撤回源中，不另外写入心情或身体状态', () => {
  const actor = 'feedback-quoted-text';
  const fb = { feedbackId: 'fb-quote', kind: 'rating', rating: 'down', createdAt: when,
    msgId: 'msg-quoted', comment: '回答里的“我好累、很难过”是引用错误' };
  const saved = recordFeedbackSaved({ actor, fb });
  assert.equal(saved.ok, true);
  const event = source(saved.eventId);
  assert.equal(event.text, fb.comment);
  const tags = JSON.parse(event.tags_json);
  assert.equal(tags.T4.channel, 'feedback');
  assert.equal(tags.T1.value, '');
  assert.ok(tags.T7 && tags.T9);
  assert.equal(db.prepare('SELECT count(*) AS n FROM tomorrow_day_state WHERE actor=?').get(actor).n, 0);
  assert.equal(retire(actor, fb.feedbackId).retired, 1);
  assert.equal(source(saved.eventId).text, null);
});
