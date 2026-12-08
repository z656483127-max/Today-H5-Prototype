// judgment-fix-extract-fallback.test.mjs —— P0 修复验证：记忆抽取自动路径与手动路径对齐
// 修复内容（server/tomorrow/memoryExtract.js）：judge 不可用（TOMORROW_EXTRACT_MODEL≠1 或模型请求失败）时，
// extractFacts（自动路径，chat admission 使用）不再只返回裸失败，而是显式回落规则模板基线并标注
// fallbackCode 来源（mode='rule-fallback' + rule + note），与手动端点 extractUnchecked 的回落口径对齐。
// 冻结口径保留：ok:false + code='memory.judge_model_unavailable'（ds-wire-d1-chat 反例仍绿）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractFacts, extractTemplateFacts, EXTRACT_RULE_NOTE } from './memoryExtract.js';

const MODEL_OFF = { TOMORROW_EXTRACT_MODEL: '0' };
// 先判定再抽取的两次调用链路（TOMORROW_EXTRACT_JUDGE=1 保留）；默认单次抽取见文末用例
const MODEL_ON = { TOMORROW_EXTRACT_MODEL: '1', TOMORROW_EXTRACT_JUDGE: '1' };
const SINGLE = { TOMORROW_EXTRACT_MODEL: '1' };

test('修复验收：自动路径（actor）与手动路径（无 actor）对同一普通语句的回落基线一致', async () => {
  const text = '我最近在学钢琴';
  // 手动路径：模型关闭 → 规则模板基线，ok:true（现状，不得回退）
  const manual = await extractFacts({ text, env: MODEL_OFF });
  assert.equal(manual.ok, true, '手动路径模型关闭必须 ok:true（现状口径）');
  assert.equal(manual.mode, 'rule');
  // 自动路径：judge 不可用 → 同样落到规则模板基线（同一批 facts），并显式标注来源
  const auto = await extractFacts({ actor: 'a', text, env: MODEL_OFF });
  assert.equal(auto.ok, false, '自动路径冻结口径：judge 不可用必须显式失败');
  assert.equal(auto.code, 'memory.judge_model_unavailable');
  assert.equal(auto.mode, 'rule-fallback');
  assert.deepEqual(auto.facts, manual.facts, '自动路径回落候选必须与手动路径规则基线一致');
  assert.equal(auto.rule, EXTRACT_RULE_NOTE, '回落必须带规则基线标注');
  assert.equal(auto.fallbackCode, 'model_not_enabled', 'fallbackCode 必须标注真实来源');
  assert.ok(String(auto.note || '').length > 0, '回落必须带说明（不静默）');
});

test('修复验收：带模板句在 judge 不可用时仍产出规则候选（显式模板直通，不经过 judge）', async () => {
  const r = await extractFacts({ actor: 'a', text: '记住我最近在学钢琴。提醒我周五交报告', env: MODEL_OFF });
  assert.equal(r.ok, true);
  assert.equal(r.mode, 'rule');
  assert.equal(r.facts.length, 2);
  assert.equal(r.facts[0].text, '我最近在学钢琴');
  assert.equal(r.facts[1].text, '周五交报告');
  r.facts.forEach(f => assert.equal(f.confirmed, false, '候选全部待确认，不自动落库'));
});

test('修复验收：普通语句无模型时显式标注 unavailable 且不静默（附规则基线与来源码）', async () => {
  const r = await extractFacts({ actor: 'a', text: '今天天气不错，出去走走', env: MODEL_OFF });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'memory.judge_model_unavailable');
  assert.equal(r.mode, 'rule-fallback');
  assert.equal(r.fallbackCode, 'model_not_enabled');
  assert.deepEqual(r.facts, extractTemplateFacts('今天天气不错，出去走走'), '回落基线必须真实执行规则模板');
  assert.equal(typeof r.note, 'string');
  assert.ok(r.note.length > 0);
});

test('修复验收：判定成功 + 抽取成功 → 模型候选（自动路径模型分支不受回落影响）', async () => {
  const ok = async ({ messages } = {}) => {
    const system = String(messages?.[0]?.content || '');
    if (system.includes('值得未来保留')) return { ok: true, value: { worth: true, confidence: 0.9, reason: 'explicit' } };
    return { ok: true, value: { memories: [] } };
  };
  const r = await extractFacts({ actor: 'a', text: '我最近在学钢琴', env: MODEL_ON }, ok);
  assert.equal(r.ok, true);
  assert.equal(r.mode, 'model');
  assert.equal(r.llmImplemented, true);
  assert.equal(r.judgment.decision.basis, 'model');
  assert.deepEqual(r.facts, []);
});

test('修复验收：判定模型失败透传真实失败码（模型开启但上游失败）', async () => {
  const failing = async () => ({ ok: false, code: 'upstream_500', message: '上游不可用' });
  const r = await extractFacts({ actor: 'a', text: '我最近在学钢琴', env: MODEL_ON }, failing);
  assert.equal(r.ok, false);
  assert.equal(r.code, 'memory.judge_model_unavailable');
  assert.equal(r.mode, 'rule-fallback');
  assert.equal(r.fallbackCode, 'upstream_500');
  assert.ok(String(r.fallbackReason || '').includes('upstream_500'));
  assert.equal(r.llmImplemented, true);
});

test('修复验收：judge 非「不可用」类失效码（invalid_input）原样透传，不伪装成回落', async () => {
  // 空白 text 使 judgeMemoryWorth 直接返回 invalid_input（输入校验，非模型不可用）→ 必须原样透传，
  // 不得包装成 rule-fallback（不得掩盖调用方错误）。
  const r = await extractFacts({ actor: 'a', text: '   ', env: MODEL_OFF });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'invalid_input');
  assert.equal(r.mode, undefined, '非 unavailable 失效码不得包装 rule-fallback');
  assert.equal(r.fallbackCode, undefined);
});

test('单次抽取（默认，AGENT-ROLES §8）：规则筛不出结论 → 只调一次抽取、不调判定；抽取失败显式回落并透传失败码', async () => {
  const seen = [];
  const ok = async ({ messages } = {}) => { seen.push(String(messages?.[0]?.content || '')); return { ok: true, value: { memories: [] } }; };
  const r = await extractFacts({ actor: 'a', text: '我最近在学钢琴', env: SINGLE }, ok);
  assert.equal(r.ok, true); assert.equal(r.mode, 'model'); assert.deepEqual(r.facts, []);
  assert.equal(seen.length, 1, '一次调用'); assert.ok(!seen[0].includes('值得未来保留'), '不调判定'); assert.ok(seen[0].includes('"memories"'));
  assert.equal(r.judgment.decision.basis, 'extract');
  const failing = async () => ({ ok: false, code: 'upstream_500', message: '上游不可用' });
  const f = await extractFacts({ actor: 'a', text: '我最近在学钢琴', env: SINGLE }, failing);
  assert.equal(f.ok, true); assert.equal(f.mode, 'rule-fallback'); assert.equal(f.fallbackCode, 'upstream_500'); assert.deepEqual(f.facts, []);
  // 规则筛有结论的照旧不调模型（「我对花生过敏」记、「别记…」不记）
  const none = async () => { throw new Error('不该调模型'); };
  assert.equal((await extractFacts({ actor: 'a', text: '我对花生过敏', env: SINGLE }, none)).mode, 'rule');
  assert.deepEqual((await extractFacts({ actor: 'a', text: '别记这个：我今天面试挂了', env: SINGLE }, none)).facts, []);
});
