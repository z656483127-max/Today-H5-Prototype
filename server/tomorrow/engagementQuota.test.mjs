// engagementQuota.test.mjs —— B1b #43 迎合配额纯函数 + JSON 域状态存储测试。
// 覆盖：quotaPhase 阈值切换（第 3 次 truth）、存储 record 三次→phase 翻转、主题隔离、跨天重置、
//       quotaN 可覆盖、非法输入、纯函数不 mutate、损坏 fail-closed。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { quotaPhase, createQuotaStore, DEFAULT_QUOTA_N, quotaKeyOf } from './engagementQuota.js';

test('quotaPhase：count < quotaN → accommodate；count >= quotaN → truth（第 3 次 must_truth）', () => {
  assert.deepEqual(quotaPhase({ count: 0, quotaN: 3 }), { phase: 'accommodate', timesAsked: 0 });
  assert.deepEqual(quotaPhase({ count: 1, quotaN: 3 }), { phase: 'accommodate', timesAsked: 1 });
  assert.deepEqual(quotaPhase({ count: 2, quotaN: 3 }), { phase: 'accommodate', timesAsked: 2 });
  assert.deepEqual(quotaPhase({ count: 3, quotaN: 3 }), { phase: 'truth', timesAsked: 3 });
  assert.deepEqual(quotaPhase({ count: 4, quotaN: 3 }), { phase: 'truth', timesAsked: 4 });
});

test('quotaPhase：quotaN 可覆盖；非法值回退默认 3', () => {
  assert.equal(quotaPhase({ count: 2, quotaN: 2 }).phase, 'truth');
  assert.equal(quotaPhase({ count: 5, quotaN: 0 }).phase, 'truth', 'quotaN<=0 回退 3');
  assert.equal(quotaPhase({ count: 0 }).phase, 'accommodate');
});

test('quotaKeyOf：同义文本（时间词差异）归并同一主题键', () => {
  assert.equal(quotaKeyOf('明天联系王总确认合作'), quotaKeyOf('下周联系王总确认合作'));
  assert.notEqual(quotaKeyOf('联系王总确认合作'), quotaKeyOf('整理季度报表'));
});

test('存储：同主题三次提问 → 第 3 次 phase=truth，计数 1→2→3', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quota-'));
  const store = createQuotaStore({ filePath: path.join(dir, 'q.json'), now: () => 1700000000000 });
  const r1 = store.record('u1', '联系王总确认合作');
  const r2 = store.record('u1', '明天联系王总确认合作');
  const r3 = store.record('u1', '联系王总确认合作');
  assert.equal(r1.phase, 'accommodate'); assert.equal(r1.timesAsked, 1);
  assert.equal(r2.phase, 'accommodate'); assert.equal(r2.timesAsked, 2);
  assert.equal(r3.phase, 'truth'); assert.equal(r3.timesAsked, 3);
  const g = store.get('u1', '联系王总确认合作');
  assert.equal(g.phase, 'truth');
  assert.equal(g.timesAsked, 3);
});

test('存储：主题隔离——不同主题独立计数；异 actor 独立', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quota-'));
  const store = createQuotaStore({ filePath: path.join(dir, 'q.json'), now: () => 1700000000000 });
  store.record('u1', '联系王总');
  store.record('u1', '联系王总');
  assert.equal(store.get('u1', '整理报表').timesAsked, 0, '不同主题独立');
  assert.equal(store.get('u2', '联系王总').timesAsked, 0, '异 actor 独立');
  assert.equal(store.list('u1').length, 1);
});

test('存储：跨天重置（主题层计数，重置口径=当日）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quota-'));
  const file = path.join(dir, 'q.json');
  let nowMs = Date.parse('2026-11-28T10:00:00.000Z');
  const store = createQuotaStore({ filePath: file, now: () => nowMs });
  store.record('u1', '联系王总');
  store.record('u1', '联系王总');
  assert.equal(store.get('u1', '联系王总').timesAsked, 2);
  nowMs = Date.parse('2026-11-29T10:00:00.000Z'); // 次日
  assert.equal(store.get('u1', '联系王总').timesAsked, 0, '跨天重置为 0');
  const r = store.record('u1', '联系王总');
  assert.equal(r.timesAsked, 1, '次日重新计数');
  assert.equal(r.phase, 'accommodate');
});

test('纯函数：quotaPhase 不改输入', () => {
  const input = { count: 3, quotaN: 3 };
  const frozen = { ...input };
  quotaPhase(input);
  assert.deepEqual(input, frozen);
});

test('存储：损坏文件 fail-closed（抛错）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quota-'));
  const file = path.join(dir, 'q.json');
  fs.writeFileSync(file, '{broken', 'utf8');
  const store = createQuotaStore({ filePath: file });
  assert.throws(() => store.get('u1', 'x'));
});

test('DEFAULT_QUOTA_N = 3', () => {
  assert.equal(DEFAULT_QUOTA_N, 3);
});
