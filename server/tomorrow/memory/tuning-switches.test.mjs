// 批次 A 动态调配开关测试（2026-12-13，对齐总纲）：R4 开关 / 时钟位置开关 / 身份行 / 上下文水位。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { retrieveMemory } from './retrieve.js';
import { assembleSystemDynamic } from './inject.js';
import { fitChatContext, readLastContextWater } from './chatContext.js';

const FACT = { factId: 'f1', text: '喜欢蓝色', certainty: 'stated', type: 'fact', topic: '偏好' };

test('R4 开关：默认开命中内容相关，TOMORROW_MEMORY_R4=0 时不走 R4（其余分路不受影响）', () => {
  const prev = process.env.TOMORROW_MEMORY_R4;
  try {
    delete process.env.TOMORROW_MEMORY_R4;
    const on = retrieveMemory({ facts: [FACT], userText: '我喜欢什么颜色', contentHits: [FACT] });
    assert.ok(on.byReason['R4-内容相关'] >= 1, '默认开：R4 命中');
    process.env.TOMORROW_MEMORY_R4 = '0';
    const off = retrieveMemory({ facts: [FACT], userText: '我喜欢什么颜色', contentHits: [FACT] });
    assert.equal(off.byReason['R4-内容相关'], undefined, '关：R4 不命中');
    assert.equal(off.items.length, 0);
  } finally {
    if (prev === undefined) delete process.env.TOMORROW_MEMORY_R4; else process.env.TOMORROW_MEMORY_R4 = prev;
  }
});

test('时钟位置开关：默认末尾；TOMORROW_TIME_ON_TOP=1 时挪到最前（对齐 _load_prompt_b1 置顶口径）', () => {
  const prev = process.env.TOMORROW_TIME_ON_TOP;
  try {
    delete process.env.TOMORROW_TIME_ON_TOP;
    const tail = assembleSystemDynamic({ residents: [FACT], allFacts: [FACT], nowText: '2026年12月13日' });
    assert.ok(tail.text.trimEnd().endsWith('当前时间：2026年12月13日'), '默认：时间在末尾');
    process.env.TOMORROW_TIME_ON_TOP = '1';
    const head = assembleSystemDynamic({ residents: [FACT], allFacts: [FACT], nowText: '2026年12月13日' });
    assert.ok(head.text.startsWith('当前时间：2026年12月13日'), '置顶：时间在最前');
    assert.equal(head.stats.bytes > 0, true);
  } finally {
    if (prev === undefined) delete process.env.TOMORROW_TIME_ON_TOP; else process.env.TOMORROW_TIME_ON_TOP = prev;
  }
});

test('身份防串台行（D1）：systemPrompt 显式声明不是别的助手/工具/API', async () => {
  const { systemPrompt } = await import('../../../lib/prompts.js');
  assert.ok(systemPrompt().includes('不是别的助手'), '身份行必须存在');
});

test('上下文水位（lastWater）：fit 后记录 tokens/limit/pct/level，level 落在 safe/warn/danger', () => {
  const r = fitChatContext({ persona: '人格', memory: null, history: [{ role: 'user', content: '今天天气如何' }], tools: [], tail: '' });
  assert.equal(r.ok, true);
  const w = readLastContextWater();
  assert.ok(w && typeof w.tokens === 'number' && w.limit > 0);
  assert.ok(w.pct >= 0 && w.pct <= 100);
  assert.ok(['safe', 'warn', 'danger'].includes(w.level));
});
