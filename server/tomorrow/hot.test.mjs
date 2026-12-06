// hot.test.mjs — B1b #51 feed 九态投递映射 + M05 人物段 7 天热度聚合（纯函数测试，无副作用）。
// 覆盖：feedToDeliveryState 五映射（give_now/give_brief/later/skip/无 judgment）+ suppressed 压住 + J 层口径兼容；
//       hotOf 人物段聚合（identity_key 第 2 段）、7 天窗口过滤、observation_count 观察计数、top5 截断与文案。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { feedToDeliveryState } from './deliveryStates.js';
import { hotOf } from '../../app/api/tomorrow/insight/hot/route.js';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { recordEvent, deleteEvent } from './events/record.js';
import { eventCountsOf } from './events/counts.js';
import { listEventsFor } from './discovery/eventReader.js';
import { listPending } from './discovery/candidateStore.js';

test('feedToDeliveryState 五映射：give_now→push / give_brief→pending / later→deferred_dnd / skip→suppressed / 无 judgment→unknown', () => {
  assert.equal(feedToDeliveryState({ verdict: 'give_now' }), 'push');
  assert.equal(feedToDeliveryState({ verdict: 'give_brief' }), 'pending');
  assert.equal(feedToDeliveryState({ verdict: 'later' }), 'deferred_dnd');
  assert.equal(feedToDeliveryState({ verdict: 'skip' }), 'suppressed');
  assert.equal(feedToDeliveryState({}), 'unknown');
  assert.equal(feedToDeliveryState(null), 'unknown');
  assert.equal(feedToDeliveryState(undefined), 'unknown');
});

test('feedToDeliveryState：suppressed 压住优先 → suppressed；J 层 verdict（keep/reform/defer/drop）兼容口径', () => {
  assert.equal(feedToDeliveryState({ verdict: 'give_now', suppressed: true }), 'suppressed');
  assert.equal(feedToDeliveryState({ verdict: 'later', suppressed: true }), 'suppressed');
  assert.equal(feedToDeliveryState({ verdict: 'keep' }), 'push');
  assert.equal(feedToDeliveryState({ verdict: 'reform' }), 'pending');
  assert.equal(feedToDeliveryState({ verdict: 'defer' }), 'deferred_dnd');
  assert.equal(feedToDeliveryState({ verdict: 'drop' }), 'suppressed');
});

const NOW = Date.parse('2026-11-30T12:00:00Z');
const item = (key, count, evidenceEntryCount = 0, uniqueEvidenceCount = 0) => ({
  key, text: '最近 7 天出现 ' + count + ' 次', count, observationCount: count, evidenceEntryCount, uniqueEvidenceCount,
});
const ev = (identity_key, daysAgo, observation_count) => ({
  identity_key,
  occurred_at: new Date(NOW - daysAgo * 86400000).toISOString(),
  ...(observation_count === undefined ? {} : { observation_count }),
});

test('hotOf：按人物段聚合 7 天内次数 → 降序 top5 → 「最近 7 天出现 N 次」', () => {
  const events = [
    ev('主题A|张三', 1), ev('主题B|张三', 2), ev('主题C|张三', 3),
    ev('主题D|李四', 1), ev('主题E|李四', 4),
    ev('主题F|王五', 2),
    ev('主题G|赵六', 1), ev('主题H|赵六', 1),
    ev('主题I|钱七', 1),
    ev('主题J|孙八', 1),
    ev('主题K|周九', 1),
  ];
  const r = hotOf(events, { now: NOW });
  assert.equal(r.object, 'insight-hot');
  assert.equal(r.items.length, 5, '只取 top5');
  assert.deepEqual(r.items, [
    item('张三', 3), item('李四', 2), item('赵六', 2), item('王五', 1), item('钱七', 1),
  ]);
});

test('hotOf：7 天外不计入；observation_count 存在则用观察计数；无人物段退回第 1 段主题', () => {
  const events = [
    ev('话题1|张三', 1, 2),   // 观察计数 2
    ev('话题2|张三', 2, 3),   // 观察计数 3 → 张三合计 5
    ev('话题3|张三', 8),      // 8 天前 → 不在窗口
    ev('无人物段主题', 1),     // 无 '|' → 整段作 key
    ev('话题4|李四', 9),      // 9 天前 → 不在窗口
  ];
  const r = hotOf(events, { now: NOW });
  assert.deepEqual(r.items, [
    item('张三', 5), item('无人物段主题', 1),
  ]);
  assert.deepEqual(hotOf([], { now: NOW }).items, []);
});

function eventFixture(t) {
  const db = new DatabaseSync(':memory:');
  const previous = globalThis.__todaySqlite;
  globalThis.__todaySqlite = db;
  t.after(() => {
    if (previous === undefined) delete globalThis.__todaySqlite;
    else globalThis.__todaySqlite = previous;
    db.close();
  });
  // Actual pre-040 installation with a migration journal and an already-open connection.
  const migrations = new URL('../data/migrations/', import.meta.url);
  db.exec('CREATE TABLE schema_migrations(version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  const applied = db.prepare('INSERT INTO schema_migrations VALUES (?, ?)');
  for (const name of readdirSync(migrations).sort().filter(name => /^\d+_.*\.sql$/.test(name) && parseInt(name, 10) < 40)) {
    db.exec(readFileSync(new URL(name, migrations), 'utf8'));
    applied.run(name, new Date(NOW).toISOString());
  }
  const at = new Date(NOW - 60000).toISOString();
  db.prepare("INSERT INTO tomorrow_events (event_id, actor, identity_key, channel, occurred_at, recorded_at, depth) VALUES ('old', 'legacy', 'old', 'system', ?, ?, 'mid')")
    .run(at, at);
  const observe = (sourceKey, fields = {}) => recordEvent({
    actor: 'owner', channel: 'insight', recordedAt: at, occurredAt: at, sourceKey, ...fields,
  });
  const events = (actor = 'owner') => listEventsFor(actor, { feedbackIds: '[]' });
  return { db, observe, events, at };
}

test('旧库句柄已打开时，首个照见请求迁移后仍能读到旧事件和候选，随后新观察可写', (t) => {
  const { db, events, observe, at } = eventFixture(t);
  const version = () => db.prepare("SELECT COUNT(*) AS n FROM schema_migrations WHERE version='040_event_evidence.sql'").get().n;
  assert.equal(version(), 0);
  db.prepare("INSERT INTO insight_candidates(candidate_id,actor,kind,category,text,basis_json,status,created_at) VALUES ('cand-old','legacy','repeat','understand','旧候选','[\"old\"]','pending',?)").run(at);
  assert.deepEqual(listPending({ actor:'legacy', feedbackIds:'[]' }).map(c => c.candidateId), ['cand-old']);
  assert.equal(version(), 1);
  assert.deepEqual(events('legacy').map(e => e.event_id), ['old']);
  assert.ok(observe('after-upgrade', { evidenceUrl: 'https://example.test' }).ok);
  assert.equal(events()[0].evidence_count, 1);
});

test('证据写入可按 URL 或来源指纹；同组跨事件去重、账号隔离、历史默认值归零', (t) => {
  const { db, observe, events } = eventFixture(t);
  const url = 'https://example.test/doc';
  const r = observe('a|周一', { evidence: [{ url: 'https://EXAMPLE.test/doc' }, { url }, { fingerprint: 'source-2' }] });
  assert.ok(r.ok);
  assert.ok(observe('b|周一', { sourceUrl: url }).ok);
  assert.ok(observe('c|周一', { sourceFingerprint: 'source-2' }).ok);
  assert.ok(observe('a|周一', { evidenceUrl: url, actor: 'second' }).ok);
  assert.deepEqual(hotOf(events(), { now: NOW }).items, [item('周一', 3, 5, 2)]);
  assert.deepEqual(hotOf(events('second'), { now: NOW }).items, [item('周一', 1, 1, 1)]);
  assert.equal(eventCountsOf(db, 'old').evidenceEntryCount, 0);
  assert.equal(events('legacy')[0].freshUntil, null);
  assert.deepEqual(hotOf(events('legacy'), { now: NOW }).items, [item('old', 1)]);
});

test('天然衰减采用观察时间；已过期依据降序但保留真实次数，已重新观察的组获得新期限', (t) => {
  const { observe, events, at } = eventFixture(t);
  const past = new Date(NOW - 1).toISOString();
  const future = new Date(NOW + 48 * 3600000).toISOString();
  assert.ok(observe('expired', { freshUntil: past }).ok);
  assert.ok(observe('expired', { evidence: { freshUntil: past } }).ok);
  assert.ok(observe('default').ok);
  assert.ok(observe('future-event', { occurredAt: future }).ok);
  const defaultExpiry = new Date(Date.parse(at) + 24 * 3600000).toISOString();
  assert.equal(events().find(e => e.identity_key === 'future-event').freshUntil, defaultExpiry);
  assert.deepEqual(hotOf(events(), { now: NOW }).items, [item('default', 1), item('expired', 2)]);
  assert.ok(observe('expired', { evidence: { freshUntil: future } }).ok);
  assert.ok(observe('expired', { freshUntil: past }).ok);
  assert.equal(events().find(e => e.identity_key === 'expired').freshUntil, future);
  assert.deepEqual(hotOf(events(), { now: NOW }).items, [item('expired', 4), item('default', 1)]);
});

test('证据与观察同事务；证据或投影写失败可重试，墓碑清除指纹且不能复活', (t) => {
  const { db, observe, events } = eventFixture(t);
  const evidenceUrl = 'https://example.test/proof';
  const first = observe('atomic', { evidenceUrl });
  assert.ok(first.ok);
  db.exec("CREATE TRIGGER stop_evidence BEFORE INSERT ON tomorrow_event_evidence BEGIN SELECT RAISE(ABORT, 'stop'); END");
  assert.equal(observe('atomic', { evidenceUrl }).ok, false);
  db.exec('DROP TRIGGER stop_evidence');
  db.exec("CREATE TRIGGER stop_projection BEFORE INSERT ON tomorrow_projections BEGIN SELECT RAISE(ABORT, 'stop'); END");
  assert.equal(observe('other', { evidenceUrl, project: [{target:'task',targetId:'bad'}] }).ok, false);
  db.exec('DROP TRIGGER stop_projection');
  assert.equal(events().length, 1);
  assert.equal(eventCountsOf(db, first.eventId).observationCount, 1);
  assert.equal(eventCountsOf(db, first.eventId).evidenceEntryCount, 1);
  assert.ok(observe('atomic', { evidenceUrl }).ok);
  assert.equal(eventCountsOf(db, first.eventId).evidenceEntryCount, 2);
  assert.ok(deleteEvent({ actor:'owner', eventId:first.eventId }).ok);
  assert.equal(observe('atomic', { evidenceUrl }).ok, false);
  assert.deepEqual(events(), []);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM tomorrow_event_evidence').get().n, 0);
});

test('J1 feed skip 分来源：用户忽略/屏蔽 → suppressed；判断层低价值 → no_delivery（Today：不给 ≠ 压住）', () => {
  assert.equal(feedToDeliveryState({ verdict: 'skip', code: 'user_dismiss' }), 'suppressed');
  assert.equal(feedToDeliveryState({ verdict: 'skip', code: 'suppressed' }), 'suppressed');
  assert.equal(feedToDeliveryState({ verdict: 'skip', code: 'USER_DISMISS' }), 'suppressed', 'feed 里 judgment.code 是大写');
  assert.equal(feedToDeliveryState({ verdict: 'skip', code: 'MUTED' }), 'suppressed');
  assert.equal(feedToDeliveryState({ verdict: 'skip', code: 'DONE' }), 'no_delivery');
  assert.equal(feedToDeliveryState({ verdict: 'skip', code: 'CAP_OVER' }), 'no_delivery');
  assert.equal(feedToDeliveryState({ verdict: 'skip', code: 'low_value' }), 'no_delivery');
  assert.equal(feedToDeliveryState({ verdict: 'skip' }), 'suppressed', '无 code 的旧调用方不变');
});
