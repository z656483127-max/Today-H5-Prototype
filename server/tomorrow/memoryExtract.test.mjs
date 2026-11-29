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

test('gateway：默认 llmImplemented:false + 规则基线候选；启用标志未接线 → 显式错误（不静默 mock）', () => {
  const r = extractFacts({ text: '记住供应商按含税价沟通', turn: { requestId: 'turn-1' } });
  assert.equal(r.ok, true);
  assert.equal(r.llmImplemented, false);
  assert.equal(r.rule, EXTRACT_RULE_NOTE);
  assert.equal(r.facts.length, 1);
  assert.equal(r.facts[0].turnId, 'turn-1');
  assert.ok(r.note.includes('不自动落库'));
  const g = extractFacts({ text: '记住x', env: { TOMORROW_EXTRACT_MODEL: '1' } });
  assert.equal(g.ok, false);
  assert.equal(g.code, 'capability_disabled');
  assert.equal(g.llmImplemented, false);
});

test('确认流：抽取绝不自动写记忆——store 保持空，候选待用户确认后走 save', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'extract-'));
  const filePath = path.join(dir, 'memory.json');
  extractFacts({ text: '记住供应商按含税价沟通' });
  const s = createMemoryStore({ filePath });
  assert.deepEqual(s.list({ actor: 'a', scope: 'global' }).items, [], '抽取后 store 仍空');
  // 用户确认：显式 save 才落库
  const saved = s.save('a', { text: '供应商按含税价沟通', scope: 'global' });
  assert.equal(saved.ok, true);
  assert.equal(s.list({ actor: 'a', scope: 'global' }).items.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('确定性：同输入多次输出一致', () => {
  const a = JSON.stringify(extractFacts({ text: '记住供应商按含税价沟通' }));
  const b = JSON.stringify(extractFacts({ text: '记住供应商按含税价沟通' }));
  assert.equal(a, b);
});
