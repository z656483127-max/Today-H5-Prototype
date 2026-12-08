// card-topics-json-budget.test.mjs —— INF-04 回归（2026-12-08）：AI 选题的模型调用契约。
//
// 根因（live 证据：C:\todaycap\view-data\tck\index.json 的 runs，11 次生成 10 次 topicBasis=rule /
// model=model_bad_json）：部署 DEEPSEEK_THINKING=1，思考模式的 reasoning 与正文共用 completion 的
// max_tokens 预算；题调用 maxTokens=800 被 reasoning 吃满（实测 finish_reason=length、
// completion_tokens_details.reasoning_tokens=800、content=''），parseJson 拿不到 JSON → 退规则。
//
// 修复契约（本测试锁住，防回归）：
//   1) 选题调用显式 thinking:false（结构化抽取不需要长链推理，避免 reasoning 抢 JSON 预算）；
//   2) maxTokens ≥ 1000（实测 3 个题目 JSON 约 260 completion tokens，留足余量）；
//   3) 模型若仍返回空正文/坏 JSON，按原设计退规则兜底（不抛、不假成功）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectCardTopics } from './judge/cardTopics.js';

const facts = [
  { id: 'conv:c1:m1', source: 'conversation', kind: 'qa', text: '用户：我周五前要把报销单交上去', occurredAt: '2026-12-08T02:00:00Z' },
  { id: 'conv:c1:m2', source: 'conversation', kind: 'qa', text: '用户：报销抬头要开公司全称', occurredAt: '2026-12-08T02:05:00Z' },
];
const feedItems = [{ id: 't1', name: '交报销单', decision: 'give_now' }];

const capture = (reply) => {
  const calls = [];
  return {
    calls,
    async complete(args) { calls.push(args); return typeof reply === 'function' ? reply(args) : reply; },
  };
};

test('选题调用契约：显式关思考 + JSON 预算≥1000 + json_object（防 reasoning 吃满 max_tokens）', async () => {
  const llm = capture({ content: JSON.stringify({ topics: [{ title: '报销单周五前交', why: '周五截止', factIds: ['conv:c1:m1'] }] }) });
  const r = await selectCardTopics({ facts, feedItems, llm });
  assert.equal(r.basis, 'model');
  assert.equal(llm.calls.length, 1);
  const sent = llm.calls[0];
  assert.equal(sent.thinking, false, '结构化选题必须显式关思考（否则 reasoning 与 JSON 共用 max_tokens）');
  assert.equal(sent.json, true, '选题走 response_format=json_object');
  assert.ok(Number(sent.maxTokens) >= 1000, 'maxTokens 必须给足 JSON 输出预算，实际=' + sent.maxTokens);
});

test('思考截断现场（content 空 + 只有 reasoning）→ 规则兜底，不抛不假成功', async () => {
  const emptyContent = { ok: true, mocked: false, reasoning: '很长很长的思考'.repeat(300), content: '' };
  const r = await selectCardTopics({ facts, feedItems, llm: capture(emptyContent) });
  assert.equal(r.ok, true);
  assert.equal(r.basis, 'rule', '模型没给出可解析 JSON → 按设计退规则兜底');
  assert.equal(r.model.code, 'model_bad_json');
  assert.ok(r.topics.length > 0, '规则兜底仍应有卡片题目');
  assert.equal(r.topics[0].taskId, 't1');
});

test('坏 JSON / 空数组仍按原契约处理：坏 JSON 退规则、空数组=今天不说', async () => {
  const bad = await selectCardTopics({ facts, feedItems, llm: capture({ content: 'not json at all' }) });
  assert.equal(bad.basis, 'rule');
  assert.equal(bad.model.code, 'model_bad_json');

  const empty = await selectCardTopics({ facts, feedItems, llm: capture({ content: '{"topics":[]}' }) });
  assert.equal(empty.basis, 'model');
  assert.deepEqual(empty.topics, []);
});
