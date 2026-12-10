// store-batches.test.mjs —— TCK 往期简报读口 batches()（cc 2026-12-10 C2）。
// 覆盖：正例（多天多批：分期/排序/摘要字段/current）、负例（无数据/单批）、边界（跨天/跨月跨年/同毫秒早晚批）、
// 同组多批只取最新一批、无 batchId 旧记录、limit 与 keyset 游标分页（插新批不重不漏）、参数校验、归属与 hidden。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTckBundleStore, dayKeyOf, encodeBatchCursor } from './index.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tck-batches-'));
let caseNo = 0;
const OWNER = 'owner-a';
const H = (seed) => seed.padEnd(64, 'A').slice(0, 64);
const CARD_KEYS = ['cardId', 'createdAt', 'hash', 'hidden', 'kind', 'title', 'why'];
const local = (y, m, d, hh, mm) => new Date(y, m - 1, d, hh, mm, 0, 0).getTime();

// 每个用例独立子目录 + 自己的时钟：按本地时间写卡，模拟真实保存循环（每张卡晚 1 秒，批内 createdAt 递增）。
function bench(startMs) {
  let t = startMs;
  const store = createTckBundleStore({ dir: path.join(dir, 'case' + (++caseNo)), now: () => t, dailyLimit: 100 });
  return {
    store,
    now(ms) { t = ms; },
    // 落一批：cards = [[hash, title], ...]；返回该批最后一张的写入时刻
    save(atMs, slot, batchId, cards) {
      t = atMs;
      for (const [hash, title] of cards) {
        const r = store.save({ hash, zip: Buffer.from('zip:' + title), ownerId: OWNER, title, batchId, meta: { slot, why: 'why-' + title, kind: 'task' } });
        assert.equal(r.ok, true, '保存失败：' + (r.code || ''));
        t += 1000;
      }
      return t - 1000;
    },
    batches(opts = {}) { return store.batches({ ownerId: OWNER, ...opts }); },
  };
}
test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });

// 五天/五批的公共数据：12-30 早+晚、12-31 早+晚、01-01 早（跨天跨月跨年）
function weekOf() {
  const b = bench(local(2026, 12, 30, 8, 0));
  const at = {
    a1: b.save(local(2026, 12, 30, 9, 5), 'morning', 'batch-a1', [[H('a11'), 'A1-卡一'], [H('a12'), 'A1-卡二']]),
    a2: b.save(local(2026, 12, 30, 20, 10), 'evening', 'batch-a2', [[H('a21'), 'A2-卡一']]),
    b1: b.save(local(2026, 12, 31, 9, 5), 'morning', 'batch-b1', [[H('b11'), 'B1-卡一']]),
    b2: b.save(local(2026, 12, 31, 20, 10), 'evening', 'batch-b2', [[H('b21'), 'B2-卡一'], [H('b22'), 'B2-卡二'], [H('b23'), 'B2-卡三']]),
    c1: b.save(local(2027, 1, 1, 9, 5), 'morning', 'batch-c1', [[H('c11'), 'C1-卡一']]),
  };
  b.now(local(2027, 1, 1, 12, 0)); // 现在 = 2027-01-01 中午：今天这批 = batch-c1
  return { b, at };
}

test('正例：多天多批 → 按 dayKey+slot 分组成期，按批时间倒序，摘要字段稳定', () => {
  const { b } = weekOf();
  const r = b.batches();
  assert.equal(r.ok, true);
  assert.equal(r.total, 5, '五天五批 = 五期');
  assert.equal(r.hasMore, false);
  assert.equal(r.nextCursor, null);
  assert.equal(r.limit, 7, '缺省 limit=7');
  assert.deepEqual(r.items.map((x) => [x.dayKey, x.slot]), [
    ['2027-01-01', 'morning'], ['2026-12-31', 'evening'], ['2026-12-31', 'morning'], ['2026-12-30', 'evening'], ['2026-12-30', 'morning'],
  ], '最新一批在前；同一天晚间在早间之前');
  assert.deepEqual(r.items.map((x) => x.batchId), ['batch-c1', 'batch-b2', 'batch-b1', 'batch-a2', 'batch-a1']);
  assert.deepEqual(r.items.map((x) => x.count), [1, 3, 1, 1, 2], '每期卡片数');
  assert.deepEqual(r.items.map((x) => x.current), [true, false, false, false, false], '只有今天页在展示的那批 current=true');
  for (const it of r.items) {
    assert.deepEqual(Object.keys(it).sort(), ['at', 'batchId', 'cards', 'count', 'current', 'dayKey', 'slot']);
    assert.equal(typeof it.at, 'string');
    assert.equal(it.at, it.cards[it.cards.length - 1].createdAt, 'at = 该期最新一张的时间');
    for (const c of it.cards) {
      assert.deepEqual(Object.keys(c).sort(), CARD_KEYS, '卡片摘要字段固定');
      assert.equal(c.hidden, false);
      assert.equal(c.kind, 'task');
      assert.match(c.why, /^why-/);
    }
  }
  const b2 = r.items[1];
  assert.deepEqual(b2.cards.map((c) => c.title), ['B2-卡一', 'B2-卡二', 'B2-卡三'], 'cards 按生成顺序（旧→新）');
  assert.deepEqual(b2.cards.map((c) => c.hash), [H('b21'), H('b22'), H('b23')]);
});

test('负例：无数据（空索引 / 他人有卡而本人没有）→ items 空、不是错误', () => {
  const empty = createTckBundleStore({ dir: path.join(dir, 'case-empty-benign-' + Date.now()) });
  const r0 = empty.batches({ ownerId: 'nobody' });
  assert.deepEqual(r0, { ok: true, items: [], total: 0, limit: 7, hasMore: false, nextCursor: null });
  const b = bench(local(2026, 12, 30, 9, 0));
  b.save(local(2026, 12, 30, 9, 5), 'morning', 'x1', [[H('x1'), 'X1']]);
  const other = b.store.batches({ ownerId: 'other-owner' });
  assert.equal(other.ok, true);
  assert.deepEqual(other.items, [], '按 owner 隔离：他人批次不出现');
  assert.equal(other.total, 0);
});

test('负例：单批 → 一期、hasMore=false、nextCursor=null', () => {
  const b = bench(local(2026, 12, 30, 9, 0));
  b.save(local(2026, 12, 30, 9, 5), 'morning', 'only', [[H('o1'), 'O1'], [H('o2'), 'O2']]);
  const r = b.batches();
  assert.equal(r.total, 1);
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].count, 2);
  assert.equal(r.items[0].slot, 'morning');
  assert.equal(r.hasMore, false);
  assert.equal(r.nextCursor, null);
});

test('边界：同一天早/晚两批分两期；跨天后 dayKey 不同不合并（含 dayKeyOf 口径）', () => {
  const b = bench(local(2026, 12, 30, 8, 0));
  b.save(local(2026, 12, 30, 9, 5), 'morning', 'm', [[H('m1'), '早']]);
  b.save(local(2026, 12, 30, 20, 10), 'evening', 'e', [[H('e1'), '晚']]);
  b.save(local(2026, 12, 31, 9, 5), 'morning', 'm2', [[H('m2'), '次日早']]);
  const r = b.batches();
  assert.deepEqual(r.items.map((x) => [x.dayKey, x.slot]), [['2026-12-31', 'morning'], ['2026-12-30', 'evening'], ['2026-12-30', 'morning']]);
  assert.equal(r.total, 3, '早/晚不合并；跨天不合并');
  assert.equal(dayKeyOf(local(2026, 12, 30, 23, 59)), '2026-12-30');
  assert.equal(dayKeyOf(local(2026, 12, 31, 0, 1)), '2026-12-31');
});

test('边界：同毫秒写入的早批与晚批 → slot 晚→早 决定先后（排序确定性）', () => {
  const b = bench(local(2026, 12, 30, 9, 0));
  const t = local(2026, 12, 30, 9, 5);
  b.now(t);
  assert.equal(b.store.save({ hash: H('same-m'), zip: Buffer.from('z'), ownerId: OWNER, title: '早', batchId: 'same-m', meta: { slot: 'morning' } }).ok, true);
  assert.equal(b.store.save({ hash: H('same-e'), zip: Buffer.from('z'), ownerId: OWNER, title: '晚', batchId: 'same-e', meta: { slot: 'evening' } }).ok, true);
  const r = b.batches();
  assert.equal(r.total, 2);
  assert.equal(r.items[0].slot, 'evening', '同一时刻晚间批在前');
  assert.equal(r.items[0].at, r.items[1].at);
});

test('边界：跨月跨年（12-31 → 01-01）→ 两期、倒序正确、dayKey 字面稳定', () => {
  const b = bench(local(2026, 12, 31, 20, 0));
  b.save(local(2026, 12, 31, 23, 50), 'evening', 'ny-eve', [[H('ny1'), '跨年前夜']]);
  b.save(local(2027, 1, 1, 0, 10), 'morning', 'ny-day', [[H('ny2'), '跨年清晨']]);
  b.now(local(2027, 1, 1, 9, 0));
  const r = b.batches();
  assert.deepEqual(r.items.map((x) => x.dayKey), ['2027-01-01', '2026-12-31']);
  assert.deepEqual(r.items.map((x) => x.count), [1, 1]);
  assert.equal(r.items[0].current, true, '今天这批（01-01 早）current');
  assert.equal(r.items[1].current, false);
});

test('同组多批（手动刷新）：只取该组最新一批（与今天页 list 同口径）', () => {
  const b = bench(local(2026, 12, 30, 8, 0));
  b.save(local(2026, 12, 30, 9, 5), 'morning', 'first', [[H('f1'), '首卡一'], [H('f2'), '首卡二']]);
  b.save(local(2026, 12, 30, 10, 30), 'morning', 'second', [[H('s1'), '刷新卡一']]);
  const r = b.batches();
  assert.equal(r.total, 1, '同 day+slot 多批 = 一期');
  assert.equal(r.items[0].batchId, 'second');
  assert.equal(r.items[0].count, 1);
  assert.deepEqual(r.items[0].cards.map((c) => c.title), ['刷新卡一']);
});

test('无 batchId 旧记录：同组归为一期（batchId=null）；有更新的批次时只取批次', () => {
  const legacy = bench(local(2026, 12, 30, 8, 0));
  legacy.now(local(2026, 12, 30, 9, 5));
  assert.equal(legacy.store.save({ hash: H('l1'), zip: Buffer.from('z'), ownerId: OWNER, title: '旧一', meta: { slot: 'morning' } }).ok, true);
  legacy.now(local(2026, 12, 30, 9, 6));
  assert.equal(legacy.store.save({ hash: H('l2'), zip: Buffer.from('z'), ownerId: OWNER, title: '旧二', meta: { slot: 'morning' } }).ok, true);
  const r0 = legacy.batches();
  assert.equal(r0.total, 1);
  assert.equal(r0.items[0].batchId, null);
  assert.equal(r0.items[0].count, 2, '同组旧记录归一期');

  legacy.now(local(2026, 12, 30, 11, 0));
  assert.equal(legacy.store.save({ hash: H('l3'), zip: Buffer.from('z'), ownerId: OWNER, title: '新批', batchId: 'new-batch', meta: { slot: 'morning' } }).ok, true);
  const r1 = legacy.batches();
  assert.equal(r1.total, 1, '同组仍是一期');
  assert.equal(r1.items[0].batchId, 'new-batch');
  assert.deepEqual(r1.items[0].cards.map((c) => c.title), ['新批']);
});

test('分页：limit=2 逐页取完且不重不漏；nextCursor 到底为 null', () => {
  const { b } = weekOf();
  const seen = [];
  let cursor = null;
  let pages = 0;
  do {
    const r = b.batches({ limit: 2, cursor });
    assert.equal(r.ok, true);
    assert.equal(r.limit, 2);
    assert.equal(r.total, 5, 'total 不受分页影响');
    seen.push(...r.items.map((x) => x.batchId));
    pages++;
    cursor = r.nextCursor;
    if (!r.hasMore) assert.equal(r.nextCursor, null);
    if (pages > 10) break;
  } while (cursor);
  assert.equal(pages, 3, '2+2+1 三页');
  assert.deepEqual(seen, ['batch-c1', 'batch-b2', 'batch-b1', 'batch-a2', 'batch-a1'], '顺序连续、不重复');
});

test('分页：中途新写入一批，旧游标不重不漏（keyset 而非偏移）', () => {
  const { b } = weekOf();
  const p1 = b.batches({ limit: 2 });
  assert.deepEqual(p1.items.map((x) => x.batchId), ['batch-c1', 'batch-b2']);
  // 用户翻页期间，今天又生成了一批（更晚）
  b.save(local(2027, 1, 1, 18, 0), 'evening', 'batch-c2', [[H('c21'), 'C2-卡一']]);
  b.now(local(2027, 1, 1, 19, 0));
  const p2 = b.batches({ limit: 2, cursor: p1.nextCursor });
  assert.deepEqual(p2.items.map((x) => x.batchId), ['batch-b1', 'batch-a2'], '旧游标之后继续，不因新批插入而重复 b2');
  const p3 = b.batches({ limit: 2, cursor: p2.nextCursor });
  assert.deepEqual(p3.items.map((x) => x.batchId), ['batch-a1']);
  assert.equal(p3.hasMore, false);
  const fresh = b.batches({ limit: 2 });
  assert.deepEqual(fresh.items.map((x) => x.batchId), ['batch-c2', 'batch-c1'], '新批出现在第一页');
});

test('参数校验：limit 非法 400；超上限按 50；cursor 非法 400', () => {
  const { b } = weekOf();
  for (const limit of [0, -1, 1.5, 'abc', NaN, null]) {
    const r = b.batches({ limit });
    assert.equal(r.ok, false, 'limit=' + String(limit) + ' 应拒绝');
    assert.equal(r.status, 400);
    assert.equal(r.code, 'tck.invalid_limit');
  }
  assert.equal(b.batches({ limit: 100 }).limit, 50, '超上限按 50');
  assert.equal(b.batches({ limit: '3' }).items.length, 3, '数字字符串按数字处理');
  for (const cursor of ['not-a-cursor', 'eyJkIjoxfQ', encodeBatchCursor({ dayKey: '2026/12/30', slot: null, at: '2026-12-30T01:00:00.000Z' })]) {
    const r = b.batches({ cursor });
    assert.equal(r.ok, false, 'cursor 非法应拒绝：' + cursor);
    assert.equal(r.status, 400);
    assert.equal(r.code, 'tck.invalid_cursor');
  }
  assert.equal(b.batches({ cursor: '' }).ok, true, '空 cursor = 第一页');
  assert.throws(() => b.store.batches({ ownerId: '' }), TypeError, 'owner 非法直接抛');
});

test('hidden：往期里保留该卡但标 hidden，今天页 list 则移到已隐藏', () => {
  const b = bench(local(2026, 12, 30, 8, 0));
  const at = b.save(local(2026, 12, 30, 9, 5), 'morning', 'cur', [[H('h1'), '不想看'], [H('h2'), '留下']]);
  b.now(at + 60_000);
  assert.equal(b.store.feedback({ hash: H('h1'), ownerId: OWNER, action: 'dismiss' }).ok, true);
  const r = b.batches();
  assert.equal(r.total, 1);
  assert.deepEqual(r.items[0].cards.map((c) => [c.title, c.hidden]), [['不想看', true], ['留下', false]], '往期保留历史，标 hidden');
  const list = b.store.list({ ownerId: OWNER });
  assert.deepEqual(list.items.map((i) => i.title), ['留下'], '今天页照旧隐藏不想看的');
  assert.deepEqual(list.hidden.map((h) => h.title), ['不想看']);
});

test('current：只有今天最新一批为 true（昨天/今天更早批次为 false）', () => {
  const b = bench(local(2026, 12, 30, 8, 0));
  b.save(local(2026, 12, 30, 9, 5), 'morning', 'y-m', [[H('ym'), '昨日早']]);
  b.save(local(2026, 12, 31, 9, 5), 'morning', 't-m', [[H('tm'), '今早']]);
  b.now(local(2026, 12, 31, 20, 0));
  // 现在 20:00 还没有晚批：今天页展示的仍是今早那批 → current
  let r = b.batches();
  assert.deepEqual(r.items.map((x) => [x.batchId, x.current]), [['t-m', true], ['y-m', false]]);
  b.save(local(2026, 12, 31, 20, 10), 'evening', 't-e', [[H('te'), '今晚']]);
  b.now(local(2026, 12, 31, 20, 30));
  r = b.batches();
  assert.deepEqual(r.items.map((x) => [x.batchId, x.current]), [['t-e', true], ['t-m', false], ['y-m', false]], '新晚批接管 current，今早变成往期');
});
