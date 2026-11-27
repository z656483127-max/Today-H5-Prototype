// 反例单元（DSH 独立分支交付，Codex 集成时决定修复）。
// 语义：[REPRO] 测试 = 复现当前实现行为（green 代表"复现成功"，不代表行为正确）。
// 每条复现注明「建议预期」，供 Codex 逐项判定后修复。本文件不改共享源码。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateTokensFromBytes, computeBudget, fitInputBudget, IMAGE_TOKENS } from './contextBudget.js';

const SYS = (n) => ({ role: 'system', content: '系'.repeat(n) });
const USR = (n) => ({ role: 'user', content: '用'.repeat(n) });

test('[REPRO] B1 system-only 超预算 → 当前 ok:true（system 无上限保留）', () => {
  // 建议预期：systemTokens > inputBudget 时应显式失败（如 code:'system_exceeds_budget'），
  // 而不是 ok:true 假装放行——system 提示超过可用输入预算时请求实际不可发送。
  const r = fitInputBudget({ messages: [SYS(4000)], inputBudget: 100 });
  assert.equal(r.ok, true);
  assert.equal(r.code, 'ok');
  assert.equal(r.trimmed.length, 1);
  assert.ok(r.estimatedTokens > 100, 'system 估算已超预算，但返回 ok:true');
});

test('[REPRO] B2 content 为数组时文本部分按 0 字节计', () => {
  // 建议预期：多模态数组 content 应累计 type==='text' 的 part.text 字节。
  // 当前 0 字节 → 只计 512 开销 + 图片，长文本轮被严重低估。
  const arr = { role: 'user', content: [{ type: 'text', text: '你好'.repeat(500) }, { type: 'image_url', image_url: { url: 'x' } }] };
  const ra = fitInputBudget({ messages: [arr], inputBudget: 100000 });
  // 文本 3000 字节若被计量 → floor(3000/3)=1000 token；当前按 0 字节 → 只计 512 开销 + 1024 图片。
  assert.equal(ra.latestTurnTokens, 512 + IMAGE_TOKENS, '数组 content 的文本字节未被计量');
  assert.ok(ra.latestTurnTokens < 512 + 1000 + IMAGE_TOKENS, '若文本被计量应更高');
});

test('[REPRO] B3 inputBudget=NaN → ok:true 全量保留（NaN 比较恒 false 被当作无限预算）', () => {
  // 建议预期：非法预算参数显式拒绝（invalid_input），不得静默全量保留。
  const r = fitInputBudget({ messages: [USR(1000)], inputBudget: NaN });
  assert.equal(r.ok, true);
  assert.equal(r.keptTurns, 1);
});

test('[REPRO] B4 inputBudget 缺省(undefined) → ok:true 全量保留', () => {
  // 建议预期：inputBudget 必填，缺省显式拒绝。
  const r = fitInputBudget({ messages: [USR(1000)] });
  assert.equal(r.ok, true);
  assert.equal(r.keptTurns, 1);
});

test('[REPRO] B5 inputBudget=-1 → 返回 latest_turn_exceeds（错误码误导，实为非法参数）', () => {
  // 建议预期：负预算应报 invalid_input，而非 latest_turn_exceeds。
  const r = fitInputBudget({ messages: [USR(100)], inputBudget: -1 });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'latest_turn_exceeds');
});

test('[REPRO] B6 computeBudget({contextWindow:0}) → inputBudget=-128（负数预算）', () => {
  // 建议预期：contextWindow 非法（<=0）应显式拒绝。
  const b = computeBudget({ contextWindow: 0 });
  assert.equal(b.total, 0);
  assert.equal(b.maxOutput, 128);
  assert.equal(b.inputBudget, -128);
});

test('[REPRO] B7 computeBudget({contextWindow:NaN}) → 全链 NaN 传播', () => {
  // 建议预期：非法 contextWindow 显式拒绝。
  const b = computeBudget({ contextWindow: NaN });
  assert.ok(Number.isNaN(b.total));
  assert.ok(Number.isNaN(b.inputBudget));
});

test('[REPRO] B8 estimateTokensFromBytes(NaN) → NaN（仅 n<0 被防护）', () => {
  // 建议预期：非有限数一律 0（与 n<0 同口径）。
  assert.ok(Number.isNaN(estimateTokensFromBytes(NaN)));
});
