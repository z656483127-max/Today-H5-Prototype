// store.test.mjs —— TCK 卡片包存储（任务卡⑧）：指纹去重、越权读 403、超限 429、归属与清单口径。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTckBundleStore, dayKeyOf } from './index.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tck-store-'));
const T0 = Date.parse('2026-12-07T12:00:00.000Z');
const H = (seed) => seed.padEnd(64, 'A').slice(0, 64).replace(/\+/g, '-').replace(/\//g, '_');
const h1 = H('111');
const h2 = H('222');
const zipOf = (text) => Buffer.from('zip:' + text);
let caseNo = 0;
// 每个用例独立子目录：断言互不串扰。
const freshStore = (opts = {}) => createTckBundleStore({ dir: path.join(dir, 'case' + (++caseNo)), now: () => T0, ...opts });

test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });

test('保存/读取往返：zip 字节一致，清单与用量口径正确', () => {
  const s = freshStore({ dailyLimit: 5 });
  const saved = s.save({ hash: h1, zip: zipOf('a'), ownerId: 'owner-a', cardId: 'card.1', title: '卡一' });
  assert.equal(saved.ok, true);
  assert.equal(saved.created, true);
  assert.deepEqual(saved.quota, { used: 1, limit: 5, dayKey: dayKeyOf(T0) });
  const got = s.get({ hash: h1, ownerId: 'owner-a' });
  assert.equal(got.ok, true);
  assert.deepEqual(got.zip, zipOf('a'));
  assert.equal(got.record.cardId, 'card.1');
  const usage = s.usage({ ownerId: 'owner-a' });
  assert.deepEqual(usage, { ok: true, used: 1, limit: 5, dayKey: dayKeyOf(T0) });
  const listed = s.list({ ownerId: 'owner-a' });
  assert.equal(listed.ok, true);
  assert.deepEqual(listed.items.map((i) => i.hash), [h1]);
});

test('指纹去重：同 owner 同 hash 再存 = created:false、不重复计次、zip 字节只存一份', () => {
  const s = freshStore({ dailyLimit: 2 });
  assert.equal(s.save({ hash: h1, zip: zipOf('a'), ownerId: 'owner-a' }).created, true);
  const again = s.save({ hash: h1, zip: zipOf('a'), ownerId: 'owner-a' });
  assert.equal(again.ok, true);
  assert.equal(again.created, false);
  assert.equal(again.record.hash, h1);
  assert.equal(again.quota.used, 1, '去重命中不重复计次');
  const bundleFiles = fs.readdirSync(path.join(dir, 'case' + caseNo, 'bundles')).filter((f) => f.endsWith('.tckb'));
  assert.equal(bundleFiles.length, 1, '同内容只落一份 zip');
});

test('每日上限：第 N+1 笔新生成 → 429（带 quota），重复内容不受限', () => {
  const s = freshStore({ dailyLimit: 2 });
  assert.equal(s.save({ hash: h1, zip: zipOf('1'), ownerId: 'owner-a' }).ok, true);
  assert.equal(s.save({ hash: h2, zip: zipOf('2'), ownerId: 'owner-a' }).ok, true);
  const over = s.save({ hash: H('333'), zip: zipOf('3'), ownerId: 'owner-a' });
  assert.equal(over.ok, false);
  assert.equal(over.status, 429);
  assert.equal(over.code, 'tck.daily_limit');
  assert.deepEqual(over.quota, { used: 2, limit: 2, dayKey: dayKeyOf(T0) });
  // 其他 owner 不受影响
  assert.equal(s.save({ hash: h1, zip: zipOf('1'), ownerId: 'owner-b' }).ok, true);
});

test('越权读 403：hash 存在但归属他人；未知 hash 404', () => {
  const s = freshStore({ dailyLimit: 5 });
  s.save({ hash: h1, zip: zipOf('a'), ownerId: 'owner-a' });
  const foreign = s.get({ hash: h1, ownerId: 'owner-b' });
  assert.equal(foreign.ok, false);
  assert.equal(foreign.status, 403);
  assert.equal(foreign.code, 'tck.forbidden');
  const missing = s.get({ hash: H('999'), ownerId: 'owner-a' });
  assert.equal(missing.ok, false);
  assert.equal(missing.status, 404);
});

test('清单按本地日隔离、倒序；显式 day 可读历史日', () => {
  let t = T0;
  const s = freshStore({ dailyLimit: 10, now: () => t });
  s.save({ hash: h1, zip: zipOf('1'), ownerId: 'owner-a', title: '卡一' });
  t = T0 + 60_000;
  s.save({ hash: h2, zip: zipOf('2'), ownerId: 'owner-a', title: '卡二' });
  const d0 = dayKeyOf(T0);
  const list0 = s.list({ ownerId: 'owner-a' });
  assert.deepEqual(list0.items.map((i) => i.hash), [h2, h1], '倒序（最新在前）');
  const d1 = dayKeyOf(T0 + 24 * 60 * 60 * 1000);
  assert.equal(s.list({ ownerId: 'owner-a', day: d1 }).items.length, 0);
  assert.deepEqual(s.list({ ownerId: 'owner-a', day: d0 }).items.map((i) => i.hash), [h2, h1]);
  assert.equal(s.list({ ownerId: 'owner-b' }).items.length, 0, '清单按 owner 隔离');
});

test('参数校验：非法 hash/owner/zip/cardId/title 直接抛 TypeError，不落盘', () => {
  const s = freshStore();
  const caseDir = path.join(dir, 'case' + caseNo);
  assert.throws(() => s.save({ hash: 'short', zip: zipOf('a'), ownerId: 'owner-a' }), TypeError);
  assert.throws(() => s.save({ hash: h1, zip: zipOf('a'), ownerId: '' }), TypeError);
  assert.throws(() => s.save({ hash: h1, zip: 'not-a-buffer', ownerId: 'owner-a' }), TypeError);
  assert.throws(() => s.save({ hash: h1, zip: Buffer.alloc(0), ownerId: 'owner-a' }), TypeError);
  assert.throws(() => s.save({ hash: h1, zip: zipOf('a'), ownerId: 'owner-a', cardId: '' }), TypeError);
  assert.throws(() => s.save({ hash: h1, zip: zipOf('a'), ownerId: 'owner-a', title: 'x'.repeat(201) }), TypeError);
  assert.throws(() => s.get({ hash: 'bad', ownerId: 'owner-a' }), TypeError);
  assert.equal(fs.existsSync(path.join(caseDir, 'index.json')), false, '非法输入零落盘');
});
