// 照见发现引擎验收（五条规则 + 红线）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findCandidates } from './finder.js';

const mk = (over = {}) => ({
  event_id: 'evt-' + Math.random().toString(36).slice(2, 10),
  recorded_at: new Date(Date.now() - 86400000).toISOString(),
  identity_key: '主题|',
  channel: 'memory',
  ...over,
});

test('R1 重复：7 天 ≥3 次同主题 → repeat 候选（懂你）', () => {
  const events = [mk({ identity_key: '工作|', topicKey: '工作' }), mk({ identity_key: '工作|', topicKey: '工作' }), mk({ identity_key: '工作|', topicKey: '工作' })];
  const out = findCandidates({ events, actor: 'u1' });
  assert.ok(out.some((c) => c.kind === 'repeat' && c.category === 'understand'));
});

test('R1 重复：同一人物不同句子也聚合（聚合键=人物段）', () => {
  const events = [
    mk({ identity_key: '和王总开会|王总|task', topicKey: '和王总开会' }),
    mk({ identity_key: '和王总确认安排|王总|task', topicKey: '和王总确认安排' }),
    mk({ identity_key: '和王总同步进展|王总|task', topicKey: '和王总同步进展' }),
  ];
  const out = findCandidates({ events, actor: 'u1' });
  const rep = out.find((c) => c.kind === 'repeat');
  assert.ok(rep, '应有 repeat 候选');
  assert.ok(rep.text.includes('王总'));
});

test('新鲜度在截取前生效：旧推断保留，含一条新依据和未知时效的候选仍可入选', () => {
  const now = Date.parse('2026-12-01T12:00:00Z');
  const expired = new Date(now).toISOString(), current = new Date(now + 1).toISOString();
  const events = [];
  for (let i = 0; i < 12; i++) {
    for (let j = 0; j < 2; j++) events.push(mk({ event_id: i + '-' + j, identity_key: '主题' + i + '|',
      freshUntil: i === 11 && j === 1 ? current : i === 10 ? null : expired }));
  }
  const out = findCandidates({ events, actor: 'u1', now });
  assert.equal(out.length, 10);
  assert.deepEqual(out.slice(0, 2).map(c => c.basis[0]), ['10-0', '11-0']);
  assert.ok(out.some(c => c.basis.includes('0-0')), '过期只降排');
});

test('已保存的照见候选随时钟自然降排，混合新旧依据仍有效，降排先于 limit', (t) => {
  const { db, event } = discoveryFixture(t);
  const now = Date.parse('2026-12-01T12:00:00Z');
  for (const [id, ms] of [['old', 0], ['fresh', 1]]) {
    event(id, 'memory');
    db.prepare('UPDATE tomorrow_events SET fresh_until=? WHERE event_id=?').run(new Date(now + ms).toISOString(), id);
  }
  const candidates = [['c-old', ['old']], ['c-mixed', ['old','fresh']]].map(([candidateId, basis]) =>
    ({ candidateId, basis, kind: 'change', category: 'achieve', text: '待确认' }));
  assert.equal(saveCandidates({ actor: 'u1', candidates }).saved, 2);
  const read = time => listPending({ actor: 'u1', now: time, limit: 1 })[0];
  assert.equal(read(now).candidateId, 'c-mixed');
  assert.equal(read(now).evidenceExpired, false);
  assert.equal(read(now + 1).evidenceExpired, true);
  assert.equal(listPending({ actor: 'u1', now }).length, 2);
});

test('R2 拉扯：taboo supersedes memory → tug 候选（助你）', () => {
  const mem = mk({ event_id: 'evt-mem', channel: 'memory', text: '我喜欢奶茶' });
  const taboo = mk({ event_id: 'evt-taboo', channel: 'taboo', supersedes: 'evt-mem', text: '别再提奶茶', identity_key: '奶茶|' });
  const out = findCandidates({ events: [mem, taboo], actor: 'u1' });
  const tug = out.find((c) => c.kind === 'tug');
  assert.ok(tug, '应有拉扯候选');
  assert.equal(tug.category, 'help');
  assert.ok(tug.text.includes('改主意了'));
});

test('R3 变化：同 identity_key 多条 → change 候选', () => {
  const a = mk({ identity_key: '偏好|咖啡' });
  const b = mk({ identity_key: '偏好|咖啡' });
  const out = findCandidates({ events: [a, b], actor: 'u1' });
  assert.ok(out.some((c) => c.kind === 'change'));
});

test('R4 空白：记忆主题 30 天无事件 → gap 候选（延续你）', () => {
  const old = mk({ identity_key: '旧主题|', recorded_at: new Date(Date.now() - 40 * 86400000).toISOString() });
  const facts = [{ theme: '旧主题', text: 'x' }];
  const out = findCandidates({ events: [old], facts, actor: 'u1' });
  assert.ok(out.some((c) => c.kind === 'gap' && c.category === 'continue'));
});

test('R5 升档：mid 档同人物 7 天 ≥3 条 → 升档候选（kind=change, category=achieve）', () => {
  const events = [
    mk({ identity_key: '孩子上学|王总|task', depth: 'mid' }),
    mk({ identity_key: '孩子报班|王总|task', depth: 'mid' }),
    mk({ identity_key: '孩子比赛|王总|task', depth: 'mid' }),
  ];
  const out = findCandidates({ events, actor: 'u1' });
  const esc = out.find((c) => c.kind === 'change' && c.category === 'achieve');
  assert.ok(esc, '应有升档候选');
  assert.ok(esc.text.includes('王总'));
  assert.ok(esc.text.includes('长期关心'));
  assert.equal(esc.basis.length, 3);
});

test('红线：文案是推断口吻，无确定语气/评分', () => {
  const events = [mk({ identity_key: '工作|', topicKey: '工作' }), mk({ identity_key: '工作|', topicKey: '工作' }), mk({ identity_key: '工作|', topicKey: '工作' })];
  const out = findCandidates({ events, actor: 'u1' });
  const json = JSON.stringify(out);
  assert.ok(!json.includes('你一定'));
  assert.ok(!json.includes('你喜欢'));
  assert.ok(!json.includes('评分'));
});

test('上限 10 条', () => {
  const events = [];
  for (let i = 0; i < 20; i++) {
    events.push(mk({ identity_key: 't' + (i % 5) + '|', topicKey: 't' + (i % 5) }));
  }
  const out = findCandidates({ events, actor: 'u1' });
  assert.ok(out.length <= 10);
});

import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveCandidates, listPending, decideCandidate } from './candidateStore.js';
import { listEventsFor } from './eventReader.js';
import { graduateCandidate } from './graduate.js';
import { migrate } from '../../store/sqlite.js';

function discoveryFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'tomorrow-discovery-'));
  const stateFile = join(dir, 'feedback.json');
  const oldState = process.env.TOMORROW_STATE_PATH;
  const oldMemory = process.env.TOMORROW_MEMORY_PATH;
  process.env.TOMORROW_STATE_PATH = stateFile;
  process.env.TOMORROW_MEMORY_PATH = join(dir, 'memory.json');
  t.after(() => {
    if (oldState === undefined) delete process.env.TOMORROW_STATE_PATH;
    else process.env.TOMORROW_STATE_PATH = oldState;
    if (oldMemory === undefined) delete process.env.TOMORROW_MEMORY_PATH;
    else process.env.TOMORROW_MEMORY_PATH = oldMemory;
    rmSync(dir, { recursive: true, force: true });
  });
  const setRecords = (feedbacks) => writeFileSync(stateFile, JSON.stringify({ version: 1, feedbacks }));
  const db = new DatabaseSync(':memory:');
  const previous = globalThis.__todaySqlite;
  globalThis.__todaySqlite = db;
  t.after(() => {
    if (previous === undefined) delete globalThis.__todaySqlite;
    else globalThis.__todaySqlite = previous;
    db.close();
  });
  migrate(db);
  const now = new Date().toISOString();
  const insert = db.prepare("INSERT INTO tomorrow_events (event_id, actor, identity_key, channel, occurred_at, recorded_at, depth) VALUES (?, ?, '工作|', ?, ?, ?, 'mid')");
  const event = (id, channel = 'feedback', actor = 'u1') => insert.run(id, actor, channel, now, now);
  const mark = (eventId, feedbackId) => db.prepare("INSERT INTO tomorrow_projections (event_id, target, target_id, created_at) VALUES (?, 'judgment', ?, ?)").run(eventId, feedbackId, now);
  const unmark = (feedbackId) => db.prepare("UPDATE tomorrow_projections SET removed_at=? WHERE target='judgment' AND target_id=?").run(now, feedbackId);
  const discover = () => findCandidates({ actor: 'u1', events: listEventsFor('u1') });
  return { db, event, mark, unmark, discover, setRecords, stateFile };
}

test('撤回旧共享反馈后不再读取歧义事件，已存候选不能认领或毕业，其他证据仍可用', (t) => {
  const { db, event, mark, unmark, setRecords } = discoveryFixture(t);
  setRecords([{ feedbackId: 'fb-removed', actor: 'u1' }, { feedbackId: 'fb-still-live', actor: 'u1' }]);
  event('evt-shared');
  event('evt-keep', 'memory');
  event('evt-other-owner', 'memory', 'u2');
  mark('evt-shared', 'fb-removed');
  mark('evt-shared', 'fb-still-live');
  const candidate = (candidateId, basis) => ({ candidateId, basis, text: '我猜需要确认', kind: 'repeat', category: 'understand' });
  saveCandidates({ actor: 'u1', candidates: [candidate('stale', ['evt-shared', 'evt-keep']), candidate('kept', ['evt-keep']), candidate('gap', [])] });
  saveCandidates({ actor: 'u2', candidates: [candidate('other', ['evt-other-owner'])] });
  assert.ok(listPending({ actor: 'u1' }).some((c) => c.candidateId === 'stale'));
  unmark('fb-removed');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tomorrow_projections WHERE event_id='evt-shared' AND removed_at IS NULL").get().n, 1);
  assert.deepEqual(listEventsFor('u1').map((e) => e.event_id), ['evt-keep']);
  assert.deepEqual(listPending({ actor: 'u1' }).map((c) => c.candidateId).sort(), ['gap', 'kept']);
  assert.deepEqual(listPending({ actor: 'u2' }).map((c) => c.candidateId), ['other']);
  assert.equal(decideCandidate({ actor: 'u1', candidateId: 'stale', decision: 'ack' }).ok, false);
  assert.equal(graduateCandidate({ actor: 'u1', candidateId: 'stale' }).ok, false);
});

test('撤回后用仍达门槛的三条事件刷新同 ID 推断，低于门槛的旧推断失效，已拒绝候选保持拒绝', (t) => {
  const { db, event, discover } = discoveryFixture(t);
  for (const id of ['evt-a', 'evt-b', 'evt-c', 'evt-d']) event(id, 'memory');
  const original = discover();
  const repeat = original.find((c) => c.kind === 'repeat');
  const denied = original.find((c) => c.category === 'achieve');
  assert.equal(repeat.basis.length, 4);
  saveCandidates({ actor: 'u1', candidates: original });
  assert.equal(decideCandidate({ actor: 'u1', candidateId: denied.candidateId, decision: 'deny' }).ok, true);
  db.prepare("UPDATE tomorrow_events SET deleted_at=recorded_at WHERE event_id='evt-a'").run();
  assert.equal(decideCandidate({ actor: 'u1', candidateId: repeat.candidateId, decision: 'ack' }).ok, false);
  saveCandidates({ actor: 'u1', candidates: discover() });
  const fresh = listPending({ actor: 'u1' }).find((c) => c.candidateId === repeat.candidateId);
  assert.deepEqual(fresh.basis.toSorted(), ['evt-b', 'evt-c', 'evt-d']);
  assert.equal(listPending({ actor: 'u1' }).some((c) => c.candidateId === denied.candidateId), false);
  assert.equal(decideCandidate({ actor: 'u1', candidateId: denied.candidateId, decision: 'ack' }).ok, false);
  db.prepare("UPDATE tomorrow_events SET deleted_at=recorded_at WHERE event_id='evt-b'").run();
  saveCandidates({ actor: 'u1', candidates: discover() });
  assert.equal(listPending({ actor: 'u1' }).some((c) => c.kind === 'repeat'), false);
});


test('历史撤回只有 JSON 记录消失或归属不符时，活跃投影也不能为照见作证；源文件损坏时非反馈候选保留', (t) => {
  const { event, mark, setRecords, stateFile } = discoveryFixture(t);
  event('evt-origin', 'feedback');
  event('evt-plan', 'plan');
  mark('evt-origin', 'fb-origin');
  setRecords([{ feedbackId: 'fb-origin', actor: 'u1' }]);
  saveCandidates({ actor: 'u1', candidates: [
    { candidateId: 'sourced', text: '我猜是同一主题', kind: 'repeat', category: 'understand', basis: ['evt-origin'] },
    { candidateId: 'plain', text: '我猜与原计划有关', kind: 'change', category: 'understand', basis: ['evt-plan'] },
  ] });
  assert.equal(listPending({ actor: 'u1' }).length, 2);
  for (const records of [[], [{ feedbackId: 'fb-origin', actor: 'u2' }]]) {
    setRecords(records);
    assert.deepEqual(listEventsFor('u1').map((e) => e.event_id), ['evt-plan']);
    assert.deepEqual(listPending({ actor: 'u1' }).map((c) => c.candidateId), ['plain']);
    assert.equal(decideCandidate({ actor: 'u1', candidateId: 'sourced', decision: 'ack' }).ok, false);
  }
  writeFileSync(stateFile, 'corrupt');
  assert.deepEqual(listEventsFor('u1').map((e) => e.event_id), ['evt-plan']);
  assert.deepEqual(listPending({ actor: 'u1' }).map((c) => c.candidateId), ['plain']);
});

test('候选决定区分已失效的证据和 SQLite 故障，毕业保留可重试错误', (t) => {
  const { db } = discoveryFixture(t);
  const input = { actor: 'u1', candidateId: 'absent' };
  assert.equal(decideCandidate({ ...input, decision: 'ack' }).code, 'demo.not_found');
  db.exec('DROP TABLE insight_candidates');
  assert.equal(decideCandidate({ ...input, decision: 'ack' }).code, 'store.unavailable');
  assert.equal(graduateCandidate(input).code, 'store.unavailable');
});
