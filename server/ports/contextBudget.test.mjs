import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 隔离约定（与 server/tomorrow/*.test.mjs 一致）：静态 import 前固定存储环境，
// 再动态 import 被测模块。被测模块本身是纯函数，不触碰存储/网络/真实 .env。
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'contextBudget-test-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = dir;
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
const budget = await import('./contextBudget.js');

const { estimateTokensFromBytes, IMAGE_TOKENS, computeBudget, fitInputBudget } = budget;

test('estimateTokensFromBytes：取整与边界（n<0 → 0）', () => {
  assert.equal(estimateTokensFromBytes(0), 512);
  assert.equal(estimateTokensFromBytes(1), 512); // floor(1/3)=0
  assert.equal(estimateTokensFromBytes(2), 512);
  assert.equal(estimateTokensFromBytes(3), 513); // floor(3/3)=1
  assert.equal(estimateTokensFromBytes(99), 545); // 33+512
  assert.equal(estimateTokensFromBytes(100), 545);
  assert.equal(estimateTokensFromBytes(102), 546); // 34+512
  assert.equal(estimateTokensFromBytes(-1), 0);
  assert.equal(estimateTokensFromBytes(-10000), 0);
  assert.equal(IMAGE_TOKENS, 1024);
});

test('computeBudget：默认参数公式', () => {
  // total=floor(16000*0.9)=14400；maxOutput=min(4096,16384,max(128,3600))=3600；inputBudget=10800
  assert.deepEqual(computeBudget(), {
    contextWindow: 16000,
    total: 14400,
    reserveRatio: 0.9,
    maxOutput: 3600,
    inputBudget: 10800,
    reasoningTokens: 16384,
  });
});

test('computeBudget：minOutput 下限与三个上限各自生效', () => {
  // total 太小：maxOutput 抬到 minOutput=128（floor(500/4)=125 < 128）
  const small = computeBudget({ contextWindow: 1000, reserveRatio: 0.5 });
  assert.equal(small.total, 500);
  assert.equal(small.maxOutput, 128);
  assert.equal(small.inputBudget, 372);
  // reasoningTokens 成为上限
  const reas = computeBudget({ reasoningTokens: 200 });
  assert.equal(reas.maxOutput, 200);
  assert.equal(reas.inputBudget, 14400 - 200);
  // maxOutputCap 成为上限
  const cap = computeBudget({ maxOutputCap: 100 });
  assert.equal(cap.maxOutput, 100);
  assert.equal(cap.inputBudget, 14400 - 100);
});

// 逐消息估算：ASCII 文本 byteLength=字符数；floor(n/3)+512
// sys(3B)=513；turn1=u'aaaa'(513)+a'bb'(512)=1025；turn2=u'cccc'(513)+a'dd'(512)=1025；turn3=u'eeee'(513)
const msgs = () => [
  { role: 'system', content: 'sys' },
  { role: 'user', content: 'aaaa' },
  { role: 'assistant', content: 'bb' },
  { role: 'user', content: 'cccc' },
  { role: 'assistant', content: 'dd' },
  { role: 'user', content: 'eeee' },
];

test('fitInputBudget：从新到旧保留轮次；轮次原子裁剪；system 永远保留', () => {
  const r = fitInputBudget({ messages: msgs(), inputBudget: 2564 });
  assert.equal(r.ok, true);
  assert.equal(r.code, 'ok');
  assert.equal(r.keptTurns, 2); // turn2+turn3 保留，turn1 整轮被裁
  assert.equal(r.estimatedTokens, 2051); // 513+1025+513
  assert.equal(r.latestTurnTokens, 513);
  assert.deepEqual(r.trimmed.map((m) => m.role), ['system', 'user', 'assistant', 'user']);
  assert.deepEqual(r.trimmed.map((m) => m.content), ['sys', 'cccc', 'dd', 'eeee']);
  // 预算再紧，system 仍在 trimmed 中，且只保留最新一轮
  const tight = fitInputBudget({ messages: msgs(), inputBudget: 1026 });
  assert.equal(tight.keptTurns, 1);
  assert.deepEqual(tight.trimmed.map((m) => m.content), ['sys', 'eeee']);
});

test('fitInputBudget：只剩最新一轮仍超 → latest_turn_exceeds（不返回 trimmed）', () => {
  const r = fitInputBudget({ messages: msgs(), inputBudget: 800 });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'latest_turn_exceeds');
  assert.equal(r.keptTurns, 0);
  assert.equal(r.estimatedTokens, 513); // system 估算仍返回
  assert.equal(r.latestTurnTokens, 513);
  assert.equal('trimmed' in r, false);
});

test('fitInputBudget：图片按 1024/张计入最新轮（预算边界各取一边）', () => {
  const withImages = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'eeee', images: ['i1', 'i2'] }, // 513 + 2*1024 = 2561
  ];
  const r = fitInputBudget({ messages: withImages, inputBudget: 3074 }); // 513+2561 恰好等于预算
  assert.equal(r.ok, true);
  assert.equal(r.estimatedTokens, 3074);
  assert.equal(r.latestTurnTokens, 2561);
  const over = fitInputBudget({ messages: withImages, inputBudget: 3073 });
  assert.equal(over.ok, false);
  assert.equal(over.code, 'latest_turn_exceeds');
});

test('fitInputBudget：content 数组中的 image 部分同样计数；无 user 时保留 system', () => {
  const mixed = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: [{ type: 'text', text: 'eee' }, { type: 'image' }, { type: 'image_url' }] },
  ];
  const r = fitInputBudget({ messages: mixed, inputBudget: 10000 });
  assert.equal(r.ok, true);
  // content 为非字符串时文本按 0 字节（模块设计决定），仅图片部分计入：512 + 2*1024
  assert.equal(r.latestTurnTokens, 512 + 2 * 1024);
  assert.equal(r.estimatedTokens, 513 + 512 + 2 * 1024);
  const sysOnly = fitInputBudget({ messages: [{ role: 'system', content: 'sys' }], inputBudget: 10 });
  assert.equal(sysOnly.ok, true);
  assert.equal(sysOnly.keptTurns, 0);
  assert.deepEqual(sysOnly.trimmed.map((m) => m.role), ['system']);
  const empty = fitInputBudget({ messages: [], inputBudget: 0 });
  assert.equal(empty.ok, true);
  assert.equal(empty.keptTurns, 0);
  assert.equal(empty.estimatedTokens, 0);
});
