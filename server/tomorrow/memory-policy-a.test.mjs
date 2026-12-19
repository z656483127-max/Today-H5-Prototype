// 2026-12-19 记忆口径 A（用户拍板）：普通自述自动进长期记忆，用户只负责改/删；
// 敏感/推断/问句/愿望/长期偏好口令仍进待确认。锁住：聊天入口不再对非「记住…」句一刀切 requireReview。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-policy-a-'));
process.env.STORE_DATA_DIR = dir;
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');
process.env.TOMORROW_EXTRACT_PATH = path.join(dir, 'extract-pending.json');

const { partitionTurnFacts } = await import('./chat/admission.js');

const said = (text, evidence, extra = {}) => ({ text, evidence, type: 'fact', subject: 'self', certainty: 'stated', source: '对话抽取（模型 · 待确认）', ...extra });
const texts = (list) => list.map((f) => f.text);

test('普通自述（拿不准的自述轮）逐条直写：「我在上海工作」「我搬到杭州了」进长期记忆，不再整轮压进待确认', () => {
  for (const [line, fact] of [['我在上海工作', '用户在上海工作'], ['我搬到杭州了', '用户住在杭州']]) {
    const { commit, pending } = partitionTurnFacts([said(fact, line)], line);
    assert.deepEqual(texts(commit), [fact], line);
    assert.deepEqual(pending, [], line);
  }
});

test('愿望+偏好混合句：偏好那条（锚点本身是稳定自述）直写，愿望那条待确认', () => {
  const line = '我想换辆车我喜欢法拉利';
  const { commit, pending } = partitionTurnFacts([said('用户想换辆车', '我想换辆车'), said('用户喜欢法拉利', '我喜欢法拉利')], line);
  assert.deepEqual(texts(commit), ['用户喜欢法拉利']);
  assert.deepEqual(texts(pending), ['用户想换辆车']);
  // 没有原话锚点的不猜：待确认
  const noAnchor = partitionTurnFacts([said('用户喜欢法拉利', '')], line);
  assert.deepEqual(texts(noAnchor.pending), ['用户喜欢法拉利']);
});

test('仍进待确认：敏感（健康/钱）、推断、问句里带的自述、长期偏好口令、调用方明确要求复核', () => {
  assert.deepEqual(texts(partitionTurnFacts([said('用户确诊了高血压', '我最近确诊了高血压')], '我最近确诊了高血压').pending), ['用户确诊了高血压']);
  assert.deepEqual(texts(partitionTurnFacts([said('用户是夜猫子', '又熬到两点', { certainty: 'inferred' })], '又熬到两点了').pending), ['用户是夜猫子']);
  assert.deepEqual(partitionTurnFacts([said('用户住在杭州', '我住杭州')], '我住杭州，是不是该搬家？').commit, []);
  assert.deepEqual(partitionTurnFacts([said('用户希望回复简短', '以后回复简短点')], '以后回复简短点').commit, []);
  const forced = partitionTurnFacts([said('用户在上海工作', '我在上海工作')], '我在上海工作', { requireReview: true });
  assert.deepEqual([texts(forced.commit), texts(forced.pending)], [[], ['用户在上海工作']]);
});

test('明说别记：整轮一条都不留（直写和待确认都不进）', () => {
  assert.deepEqual(partitionTurnFacts([said('用户今天面试挂了', '我今天面试挂了')], '别记这个：我今天面试挂了'), { commit: [], pending: [] });
});

test('聊天入口：admitMemory 不再对非「记住…」句传 requireReview（12-16 一刀切已撤）', () => {
  const src = fs.readFileSync(new URL('./application/chat.js', import.meta.url), 'utf8');
  const call = src.match(/storeCompletedTurnMemory\(\{[^}]*\}/u);
  assert.ok(call, '找到聊天入口的记忆写入调用');
  assert.doesNotMatch(call[0], /requireReview/u);
});
