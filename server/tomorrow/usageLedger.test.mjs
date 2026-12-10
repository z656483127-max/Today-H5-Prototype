// P7 成本账验收
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { costOf, recordUsage, usageSummary, USAGE_KINDS, PRICE } from './usageLedger.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('成本计算：chat/search 按 token，asr 按秒，tts 按千字', () => {
  const c1 = costOf({ kind: 'chat', inputTokens: 1e6, outputTokens: 0 });
  assert.equal(c1, PRICE.inputPerMTokens);
  const c2 = costOf({ kind: 'chat', inputTokens: 0, outputTokens: 1e6 });
  assert.equal(c2, PRICE.outputPerMTokens);
  const c3 = costOf({ kind: 'asr', seconds: 60 });
  assert.ok(Math.abs(c3 - 0.24) < 1e-9);
  const c4 = costOf({ kind: 'tts', chars: 1000 });
  assert.ok(Math.abs(c4 - 0.3) < 1e-9);
});

test('非法 kind / 缺 actor 拒绝', () => {
  assert.equal(recordUsage({ actor: 'a', kind: 'bogus' }).ok, false);
  assert.equal(recordUsage({ kind: 'chat' }).ok, false);
  assert.ok(USAGE_KINDS.length === 6, 'chat/search/labels/asr/tts/fetch');
});

test('labels 类（2026-12-09 ccmeth 成本可观测）：标签调用按 token 计价；byKind.labels 只在有账时出现（约旧 JSON 形状）', () => {
  // 标签调用与 chat/search 同价目（input/output per MTokens），可单独归因
  assert.equal(costOf({ kind: 'labels', inputTokens: 1e6, outputTokens: 0 }), PRICE.inputPerMTokens);
  assert.equal(costOf({ kind: 'labels', inputTokens: 0, outputTokens: 1e6 }), PRICE.outputPerMTokens);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-labels-'));
  const env = { TOMORROW_USAGE_PATH: path.join(dir, 'usage.json') };
  const a = 'actor-labels';
  // 无标签账时：旧 byKind 四桶形状不变（GET /api/tomorrow/usage 关态响应字节冻结，billing.test 锁定）
  const before = usageSummary({ actor: a, env });
  assert.equal(before.ok, true);
  assert.equal('labels' in before.byKind, false, '无标签账时不出现 labels 桶');
  assert.deepEqual(Object.keys(before.byKind), ['chat', 'search', 'asr', 'tts'], '旧四桶顺序不变');
  // 有标签账：kind=labels 进 byKind.labels，token/成本/总计可查
  assert.equal(recordUsage({ actor: a, kind: 'labels', model: 'deepseek-chat', inputTokens: 1500, outputTokens: 100, env }).ok, true);
  const s = usageSummary({ actor: a, env });
  assert.equal(s.byKind.labels.n, 1);
  assert.equal(s.byKind.labels.inputTokens, 1500);
  assert.equal(s.byKind.labels.outputTokens, 100);
  assert.ok(s.byKind.labels.cost > 0, '标签成本按 token 计价');
  assert.ok(Math.abs(s.totalCost - s.byKind.labels.cost) < 1e-6, '总计包含标签类');
  assert.equal(s.events, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('fetch 类（2026-12-10 P0 官方 Fetch）：按成功请求次数计价；byKind.fetch 只在有账时出现（旧形状不回归）', () => {
  // 官方 5 元 / 1000 次成功请求（HTTP 200 且有正文才计费）
  assert.equal(costOf({ kind: 'fetch', requests: 1000 }), 5);
  assert.equal(costOf({ kind: 'fetch', requests: 0 }), 0);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-fetch-'));
  const env = { TOMORROW_USAGE_PATH: path.join(dir, 'usage.json') };
  const a = 'actor-fetch';
  const before = usageSummary({ actor: a, env });
  assert.deepEqual(Object.keys(before.byKind), ['chat', 'search', 'asr', 'tts'], '无 fetch 账时不出现 fetch 桶（/api/tomorrow/usage 关态字节不变）');
  assert.equal(recordUsage({ actor: a, kind: 'fetch', model: 'deepseek-fetch', requests: 3, env }).ok, true);
  const s = usageSummary({ actor: a, env });
  assert.equal(s.byKind.fetch.n, 1, '一次记账一条事件');
  assert.equal(s.byKind.fetch.requests, 3, '请求次数按次累计');
  assert.ok(Math.abs(s.byKind.fetch.cost - 0.015) < 1e-9, '3 次 × 0.005 元');
  assert.ok(Math.abs(s.totalCost - s.byKind.fetch.cost) < 1e-6, '总计含 fetch');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('记账 + 聚合：条数/用量/成本按 kind 分开，总计=分项和', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-'));
  const env = { TOMORROW_USAGE_PATH: path.join(dir, 'usage.json') };
  const a = 'actor-test';
  assert.equal(recordUsage({ actor: a, kind: 'chat', model: 'deepseek-flash', inputTokens: 1000, outputTokens: 500, env }).ok, true);
  assert.equal(recordUsage({ actor: a, kind: 'asr', seconds: 10, env }).ok, true);
  assert.equal(recordUsage({ actor: a, kind: 'tts', chars: 2000, env }).ok, true);
  const s = usageSummary({ actor: a, env });
  assert.equal(s.ok, true);
  assert.equal(s.events, 3);
  assert.equal(s.byKind.chat.n, 1);
  assert.equal(s.byKind.chat.inputTokens, 1000);
  assert.equal(s.byKind.asr.seconds, 10);
  assert.equal(s.byKind.tts.chars, 2000);
  const sum = s.byKind.chat.cost + s.byKind.search.cost + s.byKind.asr.cost + s.byKind.tts.cost;
  assert.ok(Math.abs(s.totalCost - sum) < 1e-6);
  assert.ok(s.totalCost > 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('红线：只记用量与成本，无评分字段', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage2-'));
  const env = { TOMORROW_USAGE_PATH: path.join(dir, 'usage.json') };
  recordUsage({ actor: 'u', kind: 'chat', inputTokens: 10, outputTokens: 5, env });
  const s = usageSummary({ actor: 'u', env });
  const json = JSON.stringify(s);
  assert.ok(!/score|rating|等级|评分/.test(json));
  fs.rmSync(dir, { recursive: true, force: true });
});
