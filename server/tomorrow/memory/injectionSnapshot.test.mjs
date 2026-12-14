// P0-3 注入快照审计测试（2026-12-13，xagent Snapshot/memory_run_audits 口径）：
// 快照哈希确定性、审计文本/解析、system 事件落库与 sourceKey 重放幂等（只存 id 不存原文）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { injectionSnapshotOf, injectionAuditText, parseInjectionFactIds, INJECT_EVENT_PREFIX } from './injectionSnapshot.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-inject-snap-'));
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: dir,
  LEGACY_STORE_DIR: dir,
  TOMORROW_AUTHN_ENABLED: '0',
});

test('快照哈希确定性：同输入同哈希，换轮/换检索集换哈希', () => {
  const a = injectionSnapshotOf({ actor: 'u1', conversationId: 'main', turnId: 't1', retrievedIds: ['f1', 'f2'], stats: { residentCount: 12, indexCount: 90, indexOmitted: 21, retrievedCount: 2, bytes: 1200 }, at: 1000 });
  const b = injectionSnapshotOf({ actor: 'u1', conversationId: 'main', turnId: 't1', retrievedIds: ['f1', 'f2'], stats: { residentCount: 12, indexCount: 90, indexOmitted: 21, retrievedCount: 2, bytes: 1200 }, at: 1000 });
  assert.equal(a.hash, b.hash);
  assert.equal(a.hash.length, 64);
  assert.notEqual(injectionSnapshotOf({ actor: 'u1', conversationId: 'main', turnId: 't2', retrievedIds: ['f1'], stats: {}, at: 1000 }).hash, a.hash);
  assert.notEqual(injectionSnapshotOf({ actor: 'u1', conversationId: 'main', turnId: 't1', retrievedIds: ['f9'], stats: {}, at: 1000 }).hash, a.hash);
});

test('检索 id 去重 + 上限 20', () => {
  const ids = Array.from({ length: 25 }, (_, i) => 'f' + (i % 10));
  const snap = injectionSnapshotOf({ actor: 'u', retrievedIds: ids, stats: {} });
  assert.ok(snap.retrieved.length <= 20);
  assert.equal(new Set(snap.retrieved).size, snap.retrieved.length);
});

test('审计文本：前缀 + 计数 + ids，可解析回读', () => {
  const snap = injectionSnapshotOf({ actor: 'u', conversationId: 'c1', turnId: 't1', retrievedIds: ['f1', 'f2'], stats: { residentCount: 3, indexCount: 40, indexOmitted: 7, retrievedCount: 2, bytes: 900 } });
  const text = injectionAuditText(snap);
  assert.ok(text.startsWith(INJECT_EVENT_PREFIX + '#'));
  assert.match(text, /resident=3/);
  assert.match(text, /index=40/);
  assert.match(text, /omitted=7/);
  assert.match(text, /retrieved=2/);
  assert.match(text, /bytes=900/);
  assert.deepEqual(parseInjectionFactIds(text), ['f1', 'f2']);
  assert.deepEqual(parseInjectionFactIds('检索命中：f1,f2'), [], '只认注入前缀');
});

test('system 事件落库：正文带前缀与计数，sourceKey 重放幂等（同轮重试不重复插行）', async () => {
  const { recordInjectionEvent } = await import('../../store/eventCommands.js');
  const { listEventsFor } = await import('../discovery/eventReader.js');
  const actor = 'own-snap-audit';
  const snap = injectionSnapshotOf({ actor, conversationId: 'main', turnId: 'turn-a', retrievedIds: ['fact-x'], stats: { residentCount: 2, indexCount: 5, indexOmitted: 0, retrievedCount: 1, bytes: 300 } });
  const first = recordInjectionEvent({ actor, conversationId: 'main', turnId: 'turn-a', snapshot: snap });
  assert.equal(first.ok, true, JSON.stringify(first));
  const again = recordInjectionEvent({ actor, conversationId: 'main', turnId: 'turn-a', snapshot: snap });
  assert.equal(again.ok, true, '重放应幂等');
  const rows = listEventsFor(actor, { limit: 20 }).filter((e) => String(e && e.text || '').startsWith(INJECT_EVENT_PREFIX));
  assert.equal(rows.length, 1, '同 sourceKey 不重复插行');
  assert.match(rows[0].text, /resident=2/);
  assert.ok(rows[0].text.includes('ids=fact-x'));
});

test('无快照/缺哈希：跳过不写', async () => {
  const { recordInjectionEvent } = await import('../../store/eventCommands.js');
  assert.deepEqual(recordInjectionEvent({ actor: 'u', snapshot: null }), { ok: false, skipped: true });
  assert.equal(recordInjectionEvent({ actor: 'u', snapshot: {} }).ok, false);
});

test('隐私：审计文本不含 actor/问句原文，只有哈希/计数/事实 id', () => {
  const snap = injectionSnapshotOf({ actor: 'own-张三', retrievedIds: ['fact-1'], stats: {} });
  const text = injectionAuditText(snap);
  assert.ok(!text.includes('own-张三'));
  assert.ok(!text.includes('张三'));
});
