import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'batch3-calendar-ports-'));
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite', STORE_DATA_DIR: path.join(dir, 'store'), LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'), TOMORROW_STATE_PATH: path.join(dir, 'state.json'),
  TOMORROW_CALENDAR_PATH: path.join(dir, 'route-calendar.json'), P5_SESSION_SECRET: 'batch3-calendar-test-secret',
  TOMORROW_DEMO_SESSION: '1', TOMORROW_AUTHN_ENABLED: '0', SCHEDULER_ENABLED: '0',
});
delete process.env.TOMORROW_DEMO_ACTOR;
module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@/')) {
      const base = path.join(ROOT, specifier.slice(2));
      for (const candidate of [base + '.js', path.join(base, 'index.js')]) {
        if (fs.existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
});
const { deriveCalendarEntries, bucketGroupOf } = await import('./calendarRelation.js');
const { createCalendarStore } = await import('./calendarStore.js');
const { connectorCapability } = await import('./capabilities/connector/index.js');
const { healthSourceCapability } = await import('./capabilities/health-source/index.js');
const NOW = new Date(2026, 11, 1, 12).getTime();
const startAt = new Date(NOW + 86400000).toISOString();
const entryInput = { actor: 'alice', title: '会面', startAt };
const storeAt = (name) => createCalendarStore({ filePath: path.join(dir, name + '.json'), now: () => NOW });

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch {}
  delete globalThis.__todaySqlite;
  fs.rmSync(dir, { recursive: true, force: true });
});

test('derive preserves source identity and input, including distinct Unicode ids', () => {
  const events = Object.freeze(['evt-1', 'evt-2', '\ud800', '\ufffd'].map((id) => Object.freeze({ id, title: ' 原文标题 ', startAt })));
  const first = deriveCalendarEntries({ events });
  assert.equal(first.ok, true);
  assert.equal(new Set(first.entries.map((entry) => entry.id)).size, events.length);
  assert.deepEqual(first, deriveCalendarEntries({ events }));
  assert.deepEqual(first.entries.map((entry) => entry.derivedFrom[0]), events.map((event) => event.id));
  assert.ok(first.entries.every((entry) => entry.title === ' 原文标题 ' && entry.startAt === startAt));
  first.entries[0].derivedFrom.push('forged');
  assert.deepEqual(deriveCalendarEntries({ events }).entries[0].derivedFrom, ['evt-1']);
  for (const input of [undefined, null, {}, { events: 3 }, { events: {} }]) {
    assert.equal(deriveCalendarEntries(input).code, 'invalid_input');
  }
});

test('derive accepts epoch milliseconds including zero, preserves ISO offsets, and skips invalid anchors', () => {
  const offset = '2026-12-01T09:30:00-08:00';
  const anchors = [0, -1, offset, NaN, Infinity, 8640000000000001, -8640000000000001, null, false, []];
  const events = anchors.map((startAt, i) => ({ id: 'anchor-' + i, title: '日程', startAt }));
  const result = deriveCalendarEntries({ events });
  assert.equal(result.ok, true);
  assert.deepEqual(result.entries.map(e => [e.derivedFrom[0], e.startAt]), [
    ['anchor-0', '1970-01-01T00:00:00.000Z'],
    ['anchor-1', '1969-12-31T23:59:59.999Z'],
    ['anchor-2', offset],
  ]);
});

test('inferred provenance survives a fresh store instance; arrays are copied and ordered', () => {
  const store = storeAt('durable');
  const sources = ['evt-b', ' evt-a '];
  const created = store.create({ ...entryInput, inferred: true, derivedFrom: sources });
  assert.equal(created.ok, true);
  sources.push('forged-after-create');
  created.entry.derivedFrom.push('changed-response');
  const fresh = storeAt('durable');
  const read = fresh.get({ actor: 'alice', id: created.entry.id });
  assert.deepEqual(read.derivedFrom, ['evt-b', ' evt-a ']);
  assert.equal(read.inferred, true);
  assert.equal(fresh.get({ actor: 'bob', id: read.id }), null);
  assert.deepEqual(fresh.list({ actor: 'bob' }), []);
  const grouped = bucketGroupOf({ entries: [read], now: NOW });
  grouped.items[0].derivedFrom.push('changed-view');
  assert.deepEqual(read.derivedFrom, ['evt-b', ' evt-a ']);
});

test('legacy manual rows read as false/[] without changing their file', () => {
  const store = storeAt('legacy');
  const legacy = { version: 1, entries: [{ ...entryInput, id: 'old-1', derivedFrom: ['not-an-inferred-source'] }] };
  fs.writeFileSync(store.filePath, JSON.stringify(legacy));
  const before = fs.readFileSync(store.filePath, 'utf8');
  for (const row of [store.get({ actor: 'alice', id: 'old-1' }), ...store.list({ actor: 'alice' })]) {
    assert.equal(row.inferred, false);
    assert.deepEqual(row.derivedFrom, []);
  }
  assert.equal(fs.readFileSync(store.filePath, 'utf8'), before);
});

test('bad inference metadata cannot create storage, including sparse source arrays', () => {
  const store = storeAt('invalid');
  for (const inferred of ['true', 1, null, {}]) {
    assert.equal(store.create({ ...entryInput, inferred, derivedFrom: ['evt-1'] }).code, 'invalid_input');
  }
  for (const derivedFrom of [undefined, [], new Array(1), ['evt-1', , 'evt-2'], [null], ['  '], 'evt-1']) {
    assert.equal(store.create({ ...entryInput, inferred: true, derivedFrom }).code, 'invalid_input');
  }
  assert.equal(fs.existsSync(store.filePath), false);
  assert.equal(fs.existsSync(store.filePath + '.lock'), false);
});

test('requestId keeps old-field replay semantics but rejects changed inference provenance', () => {
  const store = storeAt('idempotence');
  const input = { ...entryInput, requestId: 'same-request', inferred: true, derivedFrom: ['evt-1', 'evt-2'] };
  const first = store.create(input);
  assert.equal(store.create({ ...input, title: '旧字段重复请求仍返回原条目' }).entry.id, first.entry.id);
  const before = fs.readFileSync(store.filePath, 'utf8');
  for (const changed of [{ inferred: false }, { derivedFrom: ['evt-2', 'evt-1'] }, { derivedFrom: ['evt-new'] }]) {
    assert.equal(store.create({ ...input, ...changed }).code, 'conflict');
    assert.equal(fs.readFileSync(store.filePath, 'utf8'), before);
  }
  const manual = store.create({ ...entryInput, requestId: 'manual' });
  assert.equal(manual.ok, true);
  assert.equal(store.create({ ...input, requestId: 'manual' }).code, 'conflict');
  assert.equal(store.create({ ...input, actor: 'bob' }).created, true);
});

test('corrupt persisted provenance fails closed and is not replaced on create', () => {
  const store = storeAt('corrupt');
  fs.writeFileSync(store.filePath, JSON.stringify({ version: 1, entries: [{ ...entryInput, id: 'bad', inferred: true, derivedFrom: [] }] }));
  const before = fs.readFileSync(store.filePath, 'utf8');
  assert.deepEqual(store.list({ actor: 'alice' }), []);
  assert.equal(store.create(entryInput).code, 'storage_error');
  assert.equal(fs.readFileSync(store.filePath, 'utf8'), before);
});

test('manual calendar API rejects claimed inference and cannot override session actor', async () => {
  const { issueSession } = await import('../p5/auth.js');
  const route = await import('../../app/api/tomorrow/calendar/route.js');
  const request = (body, actor = 'demo-operator') => new Request('http://local/api/tomorrow/calendar', {
    method: 'POST', headers: { 'x-p5-session': issueSession(actor), 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  for (const body of [null, [], { ...entryInput, inferred: true, derivedFrom: ['bob-event'] }, { ...entryInput, inferred: 'true' }]) {
    assert.equal((await route.POST(request(body))).status, 400);
  }
  assert.equal(fs.existsSync(process.env.TOMORROW_CALENDAR_PATH), false);
  const response = await route.POST(request({ ...entryInput, actor: 'bob', derivedFrom: ['bob-event'] }));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.entry.actor, 'demo-operator');
  assert.equal(body.entry.inferred, false);
  assert.deepEqual(body.entry.derivedFrom, []);
  assert.equal((await route.POST(request(entryInput, 'bob'))).status, 403);
});

test('derive API uses an active owned event, preserves its title, and replays without recording another source', async () => {
  const { issueSession } = await import('../p5/auth.js');
  const { recordEvent } = await import('./events/record.js');
  const { ensureSqlite } = await import('../store/sqlite.js');
  const route = await import('../../app/api/tomorrow/calendar/route.js');
  const db = ensureSqlite();
  const source = recordEvent({ actor: 'demo-operator', channel: 'plan', text: '  来源原文标题  ',
    tags: { T3: { value: startAt } }, sourceKey: 'calendar-derive-valid', occurredAt: startAt });
  assert.equal(source.ok, true);
  const call = (body) => route.POST(new Request('http://local/api/tomorrow/calendar', {
    method: 'POST', headers: { 'x-p5-session': issueSession('demo-operator'), 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }));
  const beforeCount = db.prepare('SELECT count(*) AS n FROM tomorrow_events').get().n;
  const input = { action: 'derive', eventId: source.eventId, actor: 'bob' };
  const firstResponse = await call(input);
  assert.equal(firstResponse.status, 200);
  const first = await firstResponse.json();
  assert.equal(first.entry.actor, 'demo-operator');
  assert.equal(first.entry.title, '  来源原文标题  ');
  assert.equal(first.entry.startAt, startAt);
  assert.equal(first.entry.inferred, true);
  assert.deepEqual(first.entry.derivedFrom, [source.eventId]);
  assert.equal(first.note, '根据事件时间推断，待确认');
  const second = await (await call(input)).json();
  assert.equal(second.entry.id, first.entry.id);
  assert.equal(second.created, false);
  assert.equal(db.prepare('SELECT count(*) AS n FROM tomorrow_events').get().n, beforeCount);
  const grouped = await (await route.GET(new Request('http://local/api/tomorrow/calendar', {
    headers: { 'x-p5-session': issueSession('demo-operator') },
  }))).json();
  assert.deepEqual(grouped.items.find((entry) => entry.id === first.entry.id).derivedFrom, [source.eventId]);
});

test('derive API reads the numeric T3 written on plan confirmation', async () => {
  const { issueSession } = await import('../p5/auth.js');
  const { recordPlanConfirmed } = await import('../store/eventCommands.js');
  const { ensureSqlite } = await import('../store/sqlite.js');
  const route = await import('../../app/api/tomorrow/calendar/route.js');
  const actor = 'demo-operator';
  const source = recordPlanConfirmed({ actor,
    run: { draft: { items: [{ what: '核对计划日程', when: '明天下午三点' }] } },
    task: { id: 'plan-calendar-numeric' },
  });
  assert.equal(source.ok, true);
  const row = ensureSqlite().prepare('SELECT tags_json FROM tomorrow_events WHERE actor=? AND event_id=?')
    .get(actor, source.eventId);
  const epochMs = JSON.parse(row.tags_json).T3.value;
  assert.ok(Number.isFinite(epochMs));
  const response = await route.POST(new Request('http://local/api/tomorrow/calendar', {
    method: 'POST', headers: { 'x-p5-session': issueSession(actor), 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'derive', eventId: source.eventId }),
  }));
  assert.equal(response.status, 200);
  const { entry } = await response.json();
  assert.equal(entry.startAt, new Date(epochMs).toISOString());
  assert.equal(entry.inferred, true);
  assert.deepEqual(entry.derivedFrom, [source.eventId]);
});

test('derive API rejects foreign, missing, deleted, withdrawn, unanchored, or forged event sources without writes', async () => {
  const { issueSession } = await import('../p5/auth.js');
  const { recordEvent } = await import('./events/record.js');
  const { ensureSqlite } = await import('../store/sqlite.js');
  const route = await import('../../app/api/tomorrow/calendar/route.js');
  const db = ensureSqlite();
  const source = (key, values = {}) => recordEvent({ actor: 'demo-operator', channel: 'plan', text: '来源事件',
    tags: { T3: { value: startAt } }, sourceKey: key, occurredAt: startAt, ...values });
  const foreign = source('calendar-foreign', { actor: 'bob' });
  const deleted = source('calendar-deleted');
  db.prepare('UPDATE tomorrow_events SET deleted_at=? WHERE event_id=?').run(new Date(NOW).toISOString(), deleted.eventId);
  const withdrawn = source('calendar-withdrawn', { channel: 'feedback', project: [{ target: 'judgment', targetId: 'missing-feedback' }] });
  const noTime = source('calendar-no-time', { tags: {} });
  const badTime = source('calendar-bad-time', { tags: { T3: { value: 'not-a-time' } } });
  const valid = source('calendar-valid-forgery-check');
  const cases = [
    [{ action: 'derive', eventId: foreign.eventId, actor: 'bob' }, 404],
    [{ action: 'derive', eventId: 'nonexistent-event' }, 404],
    [{ action: 'derive', eventId: deleted.eventId }, 404],
    [{ action: 'derive', eventId: withdrawn.eventId }, 404],
    [{ action: 'derive', eventId: noTime.eventId }, 400],
    [{ action: 'derive', eventId: badTime.eventId }, 400],
    [{ action: 'derive', eventId: valid.eventId, title: '伪造标题' }, 400],
    [{ action: 'derive', eventId: valid.eventId, derivedFrom: ['foreign'] }, 400],
    [{ action: 'derive', eventIds: [valid.eventId] }, 400],
    [{ action: 'unknown', title: '坏操作', startAt }, 400],
  ];
  const before = fs.readFileSync(process.env.TOMORROW_CALENDAR_PATH, 'utf8');
  for (const [body, expectedStatus] of cases) {
    const response = await route.POST(new Request('http://local/api/tomorrow/calendar', {
      method: 'POST', headers: { 'x-p5-session': issueSession('demo-operator'), 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }));
    assert.equal(response.status, expectedStatus, JSON.stringify(body));
  }
  assert.equal(fs.readFileSync(process.env.TOMORROW_CALENDAR_PATH, 'utf8'), before);
});

test('derive API returns 409 when a requestId names a different source', async () => {
  const { issueSession } = await import('../p5/auth.js');
  const { recordEvent } = await import('./events/record.js');
  const route = await import('../../app/api/tomorrow/calendar/route.js');
  const sources = ['a', 'b'].map((key) => recordEvent({ actor: 'demo-operator', channel: 'plan', text: '同标题',
    tags: { T3: { value: startAt } }, sourceKey: 'calendar-request-conflict-' + key, occurredAt: startAt }));
  const call = (eventId) => route.POST(new Request('http://local/api/tomorrow/calendar', {
    method: 'POST', headers: { 'x-p5-session': issueSession('demo-operator'), 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'derive', eventId, requestId: 'derive-request-conflict' }),
  }));
  assert.equal((await call(sources[0].eventId)).status, 200);
  const before = fs.readFileSync(process.env.TOMORROW_CALENDAR_PATH, 'utf8');
  assert.equal((await call(sources[1].eventId)).status, 409);
  assert.equal(fs.readFileSync(process.env.TOMORROW_CALENDAR_PATH, 'utf8'), before);
});

test('reserved ports cannot be enabled by mutation and do not start timers or read input', async (t) => {
  const blocked = new Proxy({}, { get() { throw new Error('input was read'); } });
  const timer = t.mock.method(globalThis, 'setInterval', () => { throw new Error('timer was started'); });
  for (const port of [connectorCapability, healthSourceCapability]) {
    assert.ok(Object.isFrozen(port) && Object.isFrozen(port.meta));
    assert.throws(() => { port.meta.enabled = true; }, TypeError);
    assert.equal((await port.run(blocked)).code, 'unavailable');
    assert.equal((await port.probe()).ok, false);
  }
  assert.equal(timer.mock.callCount(), 0);
});
