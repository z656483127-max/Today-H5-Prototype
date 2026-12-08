// B3 #45 记忆抽取测试：模板抽取、确认流（候选不自动落库）、gateway 禁用、确定性。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractFacts, extractTemplateFacts, EXTRACT_RULE_NOTE } from './memoryExtract.js';
import { createMemoryStore } from './memory.js';

test('模板抽取：记住/提醒我/以后 → fact；别再提/不要再提 → taboo 候选', () => {
  const r = extractTemplateFacts('记住供应商按含税价沟通。提醒我明天回访王总。以后简报都给我简洁形态。别再提旧项目。不要再提那次失误。');
  assert.equal(r.length, 5);
  assert.equal(r[0].text, '供应商按含税价沟通');
  assert.equal(r[0].type, 'fact');
  assert.equal(r[1].text, '明天回访王总');
  assert.equal(r[3].type, 'taboo');
  assert.equal(r[3].text, '旧项目');
  assert.equal(r[4].text, '那次失误');
  r.forEach((f) => assert.equal(f.confirmed, false, '候选全部待确认'));
});

test('模板抽取：无模板句 → 空；空文本/超长 body 安全', () => {
  assert.deepEqual(extractTemplateFacts('今天天气不错，出去走走'), []);
  assert.deepEqual(extractTemplateFacts(''), []);
  assert.deepEqual(extractTemplateFacts('记住' + 'x'.repeat(1001)), []);
});

test('gateway：默认规则基线（llmImplemented:false）；启用模型后走模型路径，失败显式回落模板（不静默 mock）', async () => {
  const r = await extractFacts({ text: '记住供应商按含税价沟通', turn: { requestId: 'turn-1' } });
  assert.equal(r.ok, true);
  assert.equal(r.llmImplemented, false);
  assert.equal(r.mode, 'rule');
  assert.equal(r.rule, EXTRACT_RULE_NOTE);
  assert.equal(r.facts.length, 1);
  assert.equal(r.facts[0].turnId, 'turn-1');
  assert.ok(r.note.includes('不自动落库'));
  // 启用标志：已接线——结果要么是模型候选（mode=model），要么显式回落模板（mode=rule-fallback 并带原因），
  // 绝不再返回旧的 capability_disabled 错误，也不静默伪装成功。
  const g = await extractFacts({ text: '记住x', env: { TOMORROW_EXTRACT_MODEL: '1' } });
  assert.equal(g.ok, true);
  assert.ok(['model', 'rule-fallback'].includes(g.mode), 'mode 必须是 model 或 rule-fallback，实际=' + g.mode);
  if (g.mode === 'rule-fallback') assert.ok(String(g.fallbackReason || '').length > 0, '回落必须带原因');
});

test('确认流：抽取绝不自动写记忆——store 保持空，候选待用户确认后走 save', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'extract-'));
  const filePath = path.join(dir, 'memory.json');
  await extractFacts({ text: '记住供应商按含税价沟通' });
  const s = createMemoryStore({ filePath });
  assert.deepEqual(s.list({ actor: 'a', scope: 'global' }).items, [], '抽取后 store 仍空');
  // 用户确认：显式 save 才落库
  const saved = s.save('a', { text: '供应商按含税价沟通', scope: 'global' });
  assert.equal(saved.ok, true);
  assert.equal(s.list({ actor: 'a', scope: 'global' }).items.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('确定性：同输入多次输出一致', async () => {
  const a = JSON.stringify(await extractFacts({ text: '记住供应商按含税价沟通' }));
  const b = JSON.stringify(await extractFacts({ text: '记住供应商按含税价沟通' }));
  assert.equal(a, b);
});

test('gateway 自动路径（actor）：judge 不可用 → 显式回落规则模板基线 + fallbackCode 标注（不静默、不伪装成功）', async () => {
  // 普通语句（无模板句）+ 模型关闭：判定模型不可用 → 显式 ok:false + 冻结 code，
  // 同时带规则基线候选（此处为空）与 fallbackCode/mode/rule/note 来源标注。
  const a = await extractFacts({ actor: 'a', text: '我最近在学钢琴', env: { TOMORROW_EXTRACT_MODEL: '0' } });
  assert.equal(a.ok, false, '判定模型不可用必须显式失败（冻结口径），不得伪装成功');
  assert.equal(a.code, 'memory.judge_model_unavailable');
  assert.equal(a.mode, 'rule-fallback');
  assert.equal(a.fallbackCode, 'model_not_enabled');
  assert.equal(a.llmImplemented, false);
  assert.deepEqual(a.facts, []);
  assert.equal(a.rule, EXTRACT_RULE_NOTE);
  assert.ok(String(a.note || '').length > 0, '回落必须带说明');
  assert.ok(String(a.fallbackReason || '').includes('model_not_enabled'), 'fallbackReason 必须标注来源');
  // 带模板句 + actor：显式模板直通规则基线（judge 不被调用），候选待确认。
  const b = await extractFacts({ actor: 'a', text: '记住我最近在学钢琴', env: { TOMORROW_EXTRACT_MODEL: '0' } });
  assert.equal(b.ok, true);
  assert.equal(b.mode, 'rule');
  assert.equal(b.facts.length, 1);
  assert.equal(b.facts[0].text, '我最近在学钢琴');
  assert.equal(b.facts[0].confirmed, false);
});

test('gateway 自动路径（actor，先判定链路 TOMORROW_EXTRACT_JUDGE=1）：模型开启但判定请求失败 → 回落规则基线并透传真实失败码', async () => {
  const failing = async () => ({ ok: false, code: 'provider_down', message: '上游 500' });
  const r = await extractFacts({ actor: 'a', text: '我最近在学钢琴', env: { TOMORROW_EXTRACT_MODEL: '1', TOMORROW_EXTRACT_JUDGE: '1' } }, failing);
  assert.equal(r.ok, false);
  assert.equal(r.code, 'memory.judge_model_unavailable');
  assert.equal(r.mode, 'rule-fallback');
  assert.equal(r.fallbackCode, 'provider_down');
  assert.equal(r.llmImplemented, true);
  assert.deepEqual(r.facts, []);
});

test('gateway 自动路径（actor，先判定链路）：判定成功走模型抽取；抽取失败同样回落并标注', async () => {
  const mixed = async ({ messages } = {}) => {
    const system = String(messages?.[0]?.content || '');
    if (system.includes('值得未来保留')) return { ok: true, value: { worth: true, confidence: 0.8, reason: 'explicit' } };
    return { ok: false, code: 'extract_down', message: '抽取服务不可用' };
  };
  const r = await extractFacts({ actor: 'a', text: '我最近在学钢琴', env: { TOMORROW_EXTRACT_MODEL: '1', TOMORROW_EXTRACT_JUDGE: '1' } }, mixed);
  assert.equal(r.ok, true);
  assert.equal(r.mode, 'rule-fallback');
  assert.equal(r.fallbackCode, 'extract_down');
  assert.equal(r.judgment.decision.basis, 'model');
  assert.equal(r.facts.length, 0);
});
