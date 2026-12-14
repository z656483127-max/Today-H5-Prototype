// work-health.test.mjs —— P0-6 内测运维（2026-12-14）：/api/health?detail=1 的 work 只读观测。
// 契约：
//   ① 空数据目录 → 9 个字段全为 0，不创建任何文件、不抛错；
//   ② 全 owner 聚合口径精确：events（未软删日程总数）、eventsDue（[now, now+24h) 内有发生的日程数，
//      含已开始未结束与重复日程展开）、routines/routinesDue（enabled 且 nextRunAt ≤ now+24h，含过期积压）、
//      artifacts（work-artifacts.json items 数）、reminderDeliveries/reminderDeliveryFailures（work-notifications.json；
//      走 workDeliveryStore.notificationStats，失败只认 failed===true）、
//      modelErrors（run-ledger 旧文件+分片，ok:false 且 code/name 含 model|provider|llm|upstream，按 actor+runId+步骤号去重）、
//      pendingExtraction（extract-pending.json pending 数）；
//   ③ 任一文件缺失/损坏/读不了 → 对应字段回 0，其余字段照常，不抛错、不影响 health 200；
//   ④ 只读：观测调用前后数据目录文件集合与内容不变。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const { workHealthSnapshot, WORK_HEALTH_WINDOW_MS } = await import('./application/workHealth.js');

const NOW = Date.parse('2026-12-14T04:00:00Z');
const DAY = 86_400_000;
const HOUR = 3_600_000;
const iso = (ms) => new Date(ms).toISOString();
const ZERO = {
  events: 0, eventsDue: 0, routines: 0, routinesDue: 0, artifacts: 0,
  reminderDeliveries: 0, reminderDeliveryFailures: 0, modelErrors: 0, pendingExtraction: 0,
};

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-health-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  return dir;
}
function writeJson(file, value) { fs.writeFileSync(file, JSON.stringify(value)); }
function envOf(dir) { return { STORE_DATA_DIR: dir }; }
function dirStamp(dir) {
  const out = {};
  const walk = (d, prefix) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = prefix ? prefix + '/' + entry.name : entry.name;
      const abs = path.join(d, entry.name);
      if (entry.isDirectory()) walk(abs, rel);
      else out[rel] = fs.readFileSync(abs).toString('base64');
    }
  };
  walk(dir, '');
  return out;
}
function seedSchedule(file) {
  const db = new DatabaseSync(file);
  try {
    db.exec(`CREATE TABLE tomorrow_schedule_events (
      id TEXT PRIMARY KEY, owner_id TEXT, title TEXT NOT NULL, start_at TEXT NOT NULL, end_at TEXT,
      all_day INTEGER NOT NULL DEFAULT 0, location TEXT, repeat_rule TEXT, reminders_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
    )`);
    const ins = db.prepare(`INSERT INTO tomorrow_schedule_events
      (id, owner_id, title, start_at, end_at, all_day, repeat_rule, reminders_json, created_at, updated_at, deleted_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
    const row = (id, owner, start, end, { allDay = 0, repeat = null, deleted = null } = {}) =>
      ins.run(id, owner, id, iso(start), end === null ? null : iso(end), allDay, repeat, '[]', iso(NOW - DAY), iso(NOW - DAY), deleted);
    row('due-soon', 'alice', NOW + 2 * HOUR, NOW + 3 * HOUR); // 未来 24h 内开始
    row('in-progress', 'bob', NOW - HOUR, NOW + HOUR); // 已开始未结束，与窗口有交集 → 计入
    row('far', 'alice', NOW + 48 * HOUR, NOW + 49 * HOUR); // 不在窗口
    row('deleted', 'alice', NOW + HOUR, NOW + 2 * HOUR, { deleted: iso(NOW - HOUR) }); // 软删不计
    row('daily', 'bob', NOW - 2 * DAY, null, { repeat: 'FREQ=DAILY;COUNT=10' }); // 重复展开，今日发生命中窗口
    row('all-day', 'alice', NOW + 10 * HOUR, NOW + 34 * HOUR, { allDay: 1 }); // 全天日程与窗口重叠
  } finally { db.close(); }
}

test('空数据目录：9 个字段全 0，不建任何文件、不抛错', (t) => {
  const dir = tmp(t);
  const before = dirStamp(dir);
  const snap = workHealthSnapshot({ env: envOf(dir), now: NOW });
  assert.deepEqual(snap, ZERO);
  assert.deepEqual(Object.keys(snap).sort(), Object.keys(ZERO).sort());
  assert.equal(WORK_HEALTH_WINDOW_MS, DAY);
  assert.deepEqual(dirStamp(dir), before, '只读观测不得写源目录');
});

test('全 owner 聚合口径：日程/例程/产物/投递/模型错误/待确认逐项精确，且只读', (t) => {
  const dir = tmp(t);
  seedSchedule(path.join(dir, 'app.sqlite'));
  writeJson(path.join(dir, 'routines.json'), { version: 1, routines: [
    { id: 'routine-1', ownerId: 'alice', enabled: true, nextRunAt: iso(NOW + 3 * HOUR) }, // due
    { id: 'routine-2', ownerId: 'bob', enabled: true, nextRunAt: iso(NOW + 2 * DAY) }, // 超过 24h
    { id: 'routine-3', ownerId: 'bob', enabled: false, nextRunAt: iso(NOW + HOUR) }, // 停用
    { id: 'routine-4', ownerId: 'alice', enabled: true, nextRunAt: iso(NOW - 5 * 60e3) }, // 已到期未推进 → 计入积压
  ] });
  writeJson(path.join(dir, 'work-artifacts.json'), { version: 1, items: [
    { owner: 'alice', hash: 'a' }, { owner: 'bob', hash: 'b' }, { owner: 'alice', hash: 'c' },
  ] });
  writeJson(path.join(dir, 'work-notifications.json'), { version: 1, items: [
    { id: 'n1', owner: 'alice', kind: 'event', refId: 'e1', fireAt: iso(NOW - HOUR) },
    { id: 'n2', owner: 'bob', kind: 'routine', refId: 'r1', fireAt: iso(NOW - 2 * HOUR) },
    { id: 'n3', owner: 'alice', kind: 'event', refId: 'e2', fireAt: iso(NOW - 3 * HOUR) },
    { id: 'n4', owner: 'bob', kind: 'event', refId: 'e3', fireAt: iso(NOW - 4 * HOUR), failed: true },
  ] });
  writeJson(path.join(dir, 'extract-pending.json'), { version: 1, pending: [
    { actor: 'alice', id: 'p1', text: 'x' }, { actor: 'bob', id: 'p2', text: 'y' },
  ] });
  writeJson(path.join(dir, 'run-ledger.json'), { version: 1, runs: [
    { actor: 'alice', runId: 'r1', steps: [
      { n: 1, name: 'model.complete', ok: false, code: 'provider_error' },
      { n: 2, name: 'web_fetch', ok: false, code: 'capability.failed' }, // 非模型错误
      { n: 3, name: 'model.complete', ok: true, code: null },
    ] },
    { actor: 'bob', runId: 'r2', steps: [{ n: 1, name: 'extract', ok: false, code: 'model_error' }] },
  ] });
  fs.mkdirSync(path.join(dir, 'run-ledger.json.d'), { recursive: true });
  writeJson(path.join(dir, 'run-ledger.json.d', 'shard-a.json'), { version: 1, runs: [
    { actor: 'alice', runId: 'r1', steps: [{ n: 1, name: 'model.complete', ok: false, code: 'provider_error' }] }, // 与旧文件重复 → 去重
    { actor: 'carol', runId: 'r3', steps: [{ n: 1, name: 'llm.call', ok: false, code: 'upstream_502' }] },
  ] });
  writeJson(path.join(dir, 'run-ledger.json.d', 'broken.json'), { not: 'a ledger' }); // 坏分片跳过

  const before = dirStamp(dir);
  const snap = workHealthSnapshot({ env: envOf(dir), now: NOW });
  assert.deepEqual(snap, {
    events: 5, // 6 行 - 1 软删
    eventsDue: 4, // due-soon / in-progress / daily / all-day；far 不在窗口，deleted 不计
    routines: 4,
    routinesDue: 2, // routine-1 + 已到期的 routine-4；routine-2 超过 24h、routine-3 停用
    artifacts: 3,
    reminderDeliveries: 4,
    reminderDeliveryFailures: 1, // 只认 failed===true（与 notificationStats.failCount 同口径）
    modelErrors: 3, // alice r1 步骤1（旧文件与分片同一 (actor,runId,n) 只计 1）+ bob r2 + carol r3
    pendingExtraction: 2,
  });
  assert.deepEqual(dirStamp(dir), before, '只读观测不得改写任何数据文件');
});

test('缺失/损坏/形状不对 → 对应字段回 0，其余照常，不抛错', (t) => {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'app.sqlite'), 'not a sqlite database');
  fs.writeFileSync(path.join(dir, 'routines.json'), '{oops');
  fs.writeFileSync(path.join(dir, 'work-artifacts.json'), JSON.stringify({ version: 1, items: 'not-array' }));
  fs.writeFileSync(path.join(dir, 'work-notifications.json'), '{oops');
  fs.writeFileSync(path.join(dir, 'extract-pending.json'), JSON.stringify({ version: 1, pending: {} }));
  fs.writeFileSync(path.join(dir, 'run-ledger.json'), '{oops');
  const snap = workHealthSnapshot({ env: envOf(dir), now: NOW });
  assert.deepEqual(snap, ZERO, '全部坏源都要回 0 而不是抛错');

  // 部分可读：例程可读就照常计数，坏掉的域单独回 0
  fs.writeFileSync(path.join(dir, 'routines.json'), JSON.stringify({ version: 1, routines: [
    { id: 'r', ownerId: 'a', enabled: true, nextRunAt: iso(NOW + HOUR) },
  ] }));
  const partial = workHealthSnapshot({ env: envOf(dir), now: NOW });
  assert.equal(partial.routines, 1);
  assert.equal(partial.routinesDue, 1);
  assert.equal(partial.artifacts, 0);
  assert.equal(partial.events, 0);

  // 不存在的 dataDir / env 不可用也不得抛错
  const missing = workHealthSnapshot({ env: { STORE_DATA_DIR: path.join(dir, 'no-such-dir') }, now: NOW });
  assert.deepEqual(missing, ZERO);
});
