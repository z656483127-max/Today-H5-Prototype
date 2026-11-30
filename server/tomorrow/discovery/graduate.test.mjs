// graduate.test.mjs — 照见候选「毕业闭环」期三测试（node:test）。
// 临时目录 DATA_DIR 环境变量在本进程不可行，故只测真实函数 graduateCandidate 的纯逻辑部分：
// 「找 inferred 候选记忆并升 confirmed」拆为导出的纯函数 upgradeCandidateMemory（不碰 sqlite / memory.json）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graduateCandidate, upgradeCandidateMemory } from './graduate.js';

const mkFact = (over = {}) => ({
  factId: 'fact-cand1',
  actor: 'u1',
  text: '照见候选：cand-abc123',
  scope: 'global',
  certainty: 'inferred',
  source: '照见 · 你认的候选',
  provenance: 'user_statement',
  theme: null,
  taskId: null,
  subject: 'self',
  expiresAt: null,
  type: 'fact',
  lastRefreshedAt: 1,
  decay: null,
  version: 2,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...over,
});

test('命中：inferred 且 text 匹配 → 升 confirmed，原数组不被修改，未命中条目保持原引用', () => {
  const facts = [mkFact(), mkFact({ factId: 'fact-other', text: '另一条记忆', certainty: 'stated' })];
  const out = upgradeCandidateMemory(facts, 'cand-abc123');
  assert.notEqual(out, facts); // 命中返回新数组
  assert.equal(facts[0].certainty, 'inferred'); // 输入数组未被修改
  assert.equal(out[0].certainty, 'confirmed'); // 升档成功
  assert.equal(out[0].text, '照见候选：cand-abc123');
  assert.equal(out[0].factId, 'fact-cand1');
  assert.equal(out[1], facts[1]); // 未命中的条目原引用保留
  assert.equal(out[1].certainty, 'stated');
});

test('不命中：无该候选记忆 → 原样返回（同一引用，无误升）', () => {
  const facts = [mkFact({ text: '照见候选：cand-other' })];
  const out = upgradeCandidateMemory(facts, 'cand-abc123');
  assert.equal(out, facts);
  assert.equal(out[0].certainty, 'inferred');
});

test('已经是 confirmed → 不变（同一引用）', () => {
  const facts = [mkFact({ certainty: 'confirmed' })];
  const out = upgradeCandidateMemory(facts, 'cand-abc123');
  assert.equal(out, facts);
  assert.equal(out[0].certainty, 'confirmed');
});

test('graduateCandidate 失败路径：缺入参 / decide 失败 → ok:false 且不抛', () => {
  assert.deepEqual(graduateCandidate({}), { ok: false, error: 'invalid input' });
  const r = graduateCandidate({
    actor: 'u1',
    candidateId: 'cand-abc123',
    store: { decideCandidate: () => ({ ok: false, error: 'not found' }) },
  });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'not found');
});
