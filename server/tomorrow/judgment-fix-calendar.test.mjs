// judgment-fix-calendar.test.mjs —— P1 修复 4：日历证据写失败显式上报（不再静默吞）。
// 原 bug：scheduleEntry 成功落库日历条目后，recordCalendarSaved 被 try/catch {} 吞掉，
//        事件层写失败（ok:false 或抛异常）客户端完全无感知。
// 修复：写失败显式返回 {status:503, body:{ok:false, object:'error', code:'demo.event_write_failed', message}}。
// 验证：成功路径 200 + 事件可读回；失败路径 503 可观测；derive/requestId 重放不重复写证据。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'judgment-fix-calendar-'));
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: path.join(dir, 'store'),
  TOMORROW_CALENDAR_PATH: path.join(dir, 'calendar.json'),
  TOMORROW_STATE_PATH: path.join(dir, 'state.json'),
  TOMORROW_AUTHN_ENABLED: '0',
  SCHEDULER_ENABLED: '0',
});
delete process.env.TOMORROW_DEMO_ACTOR;

// env 必须先于 application/calendar.js 导入（calendarEntries 默认存储按 env 构造路径）。
const { scheduleEntry } = await import('./application/calendar.js');
const { ensureSqlite } = await import('../store/sqlite.js');

const NOW = new Date(2026, 11, 2, 12).getTime();
const startAt = new Date(NOW + 86400000).toISOString();
const calendarFile = () => JSON.parse(fs.readFileSync(process.env.TOMORROW_CALENDAR_PATH, 'utf8'));
const eventCount = () => ensureSqlite().prepare('SELECT count(*) AS n FROM tomorrow_events').get().n;

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch {}
  delete globalThis.__todaySqlite;
  fs.rmSync(dir, { recursive: true, force: true });
});

test('手动日历保存成功：200 + 条目落库 + calendar 事件证据可读回', () => {
  const result = scheduleEntry('alice', { title: '会面', startAt });
  assert.equal(result.status, 200);
  assert.equal(result.body.object, 'calendar-entry');
  assert.equal(result.body.created, true);
  assert.equal(result.body.entry.actor, 'alice');
  const file = calendarFile();
  assert.equal(file.entries.length, 1);
  assert.equal(file.entries[0].title, '会面');
  const rows = ensureSqlite().prepare("SELECT * FROM tomorrow_events WHERE actor=? AND channel='calendar'").all('alice');
  assert.equal(rows.length, 1, '手工条目的证据事件必须写库');
  assert.ok(rows[0].text.includes('会面'));
});

test('事件写失败显式上报：503 + ok:false + demo.event_write_failed，不吞且可观测', (t) => {
  const db = ensureSqlite();
  const original = db.prepare.bind(db);
  t.mock.method(db, 'prepare', function (sql) {
    if (String(sql).includes('INSERT INTO tomorrow_events')) throw new Error('journal write fault');
    return original(sql);
  });
  const result = scheduleEntry('alice', { title: '写失败可见', startAt });
  assert.equal(result.status, 503);
  assert.equal(result.body.ok, false);
  assert.equal(result.body.object, 'error');
  assert.equal(result.body.code, 'demo.event_write_failed');
  assert.match(result.body.message, /事件写入失败/);
  // 日历条目本身已落库（写失败发生在证据写入阶段；响应消息明示该状态，客户端可重试/对账）。
  assert.ok(calendarFile().entries.some((e) => e.title === '写失败可见'));
});

test('证据写底层异常同样显式上报：503 + demo.event_write_failed（不抛到路由层）', (t) => {
  const db = ensureSqlite();
  const original = db.prepare.bind(db);
  // 底层抛 RangeError 会经 recordEvent 归一为 ok:false（code invalid_input）；
  // recordEvidence 对“返回 ok:false”与“直接抛异常”统一转成 503 + event_write_failed，路由层不吞、不炸。
  t.mock.method(db, 'prepare', function (sql) {
    if (String(sql).includes('INSERT INTO tomorrow_events')) throw new RangeError('unexpected journal fault');
    return original(sql);
  });
  const result = scheduleEntry('alice', { title: '异常写失败可见', startAt });
  assert.equal(result.status, 503);
  assert.equal(result.body.ok, false);
  assert.equal(result.body.code, 'demo.event_write_failed');
});

test('derive 推导条目复用来源事件，不额外写证据事件', async () => {
  const { recordEvent } = await import('./events/record.js');
  const source = recordEvent({ actor: 'alice', channel: 'plan', text: '来源标题',
    tags: { T3: { value: startAt } }, sourceKey: 'jfx-calendar-derive', occurredAt: startAt });
  assert.equal(source.ok, true);
  const before = eventCount();
  const result = scheduleEntry('alice', { action: 'derive', eventId: source.eventId });
  assert.equal(result.status, 200);
  assert.equal(result.body.entry.inferred, true);
  assert.deepEqual(result.body.entry.derivedFrom, [source.eventId]);
  assert.equal(eventCount(), before, 'derive 不新增事件');
});

test('同 requestId 重放返回 created:false，且不重复写证据', () => {
  const before = eventCount();
  const first = scheduleEntry('alice', { title: '幂等条目', startAt, requestId: 'jfx-req-1' });
  assert.equal(first.status, 200);
  assert.equal(first.body.created, true);
  assert.equal(eventCount(), before + 1, '首次创建写一条证据');
  const second = scheduleEntry('alice', { title: '幂等条目', startAt, requestId: 'jfx-req-1' });
  assert.equal(second.status, 200);
  assert.equal(second.body.created, false);
  assert.equal(second.body.entry.id, first.body.entry.id);
  assert.equal(eventCount(), before + 1, '重放不再写证据');
});
