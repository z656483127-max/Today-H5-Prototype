import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRelationStore } from './relationGraph.js';
import { readPushRelationCost } from './readModels/pushInputs.js';
import { judgeSpeakWorth } from './brakePolicy.js';

import test from 'node:test';
import assert from 'node:assert/strict';
import {costTable,relationCostOf} from './application/relationCost.js';
for (const [category,stance] of [['family','say_more'],['business','say_less'],['mood','think_first']]) {
 test(category+' cost scale',()=>assert.equal(costTable(category).stance,stance));
}
for (const [text,expected] of [['提醒妈妈周五接孩子','family'],['周五确认客户合同','business'],['想等她心情好再聊','mood'],['待办一','unknown'],['和家人讨论客户合同','unknown']]) {
 test(text,()=>assert.equal(relationCostOf({text}).category,expected));
}
test('evidenced graph node can disambiguate a short reference, generic nodes cannot',()=>{
 assert.equal(relationCostOf({text:'问问小周',relations:[{name:'小周',category:'family'}]}).category,'family');
 assert.equal(relationCostOf({text:'问问小周',relations:[{name:'小周',category:'core'}]}).category,'unknown');
});

test('真实关系节点按 owner 读取，模糊空期限下三个尺度有不同结果', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-judgment-rel-'));
  const oldPath = process.env.TOMORROW_RELATIONS_PATH;
  process.env.TOMORROW_RELATIONS_PATH = path.join(dir, 'relations.json');
  t.after(() => {
    if (oldPath === undefined) delete process.env.TOMORROW_RELATIONS_PATH;
    else process.env.TOMORROW_RELATIONS_PATH = oldPath;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const graph = createRelationStore();
  const actor = 'relation-owner';
  assert.equal(graph.upsert(actor, { from: '家人', to: '小周', kind: 'fact', depth: 'core' }).ok, true);
  assert.equal(graph.upsert('other-owner', { from: '客户', to: '小周', kind: 'fact', depth: 'core' }).ok, true);
  const task = { id: 'test-task', name: '问问小周', status: 'succeeded', disposition: 'pending', dueAt: null };
  const cost = readPushRelationCost(actor, task, 'home');
  assert.equal(cost.category, 'family');
  assert.equal(cost.basis, 'matched_relation');
  assert.equal(readPushRelationCost('other-owner', task, 'work').category, 'business');
  const now = new Date(2026, 11, 2, 14).getTime();
  const fbS = { getTaskState: () => null, feedbackKindsFor: () => [], listFeedback: () => [] };
  const ctx = { now, fbS, suppressionRules: [] };
  const llm = { run: async () => ({ ok: true, text: '{"speak":true,"confidence":0.88}' }) };
  for (const [category, speak] of [['family', true], ['business', true], ['mood', false]]) {
    const result = await judgeSpeakWorth({ actor, task, ctx: { ...ctx, relationCost: { category, ...costTable(category) } }, llm });
    assert.equal(result.decision?.basis, 'model');
    assert.equal(result.decision?.speak, speak);
  }
  const unavailable = await judgeSpeakWorth({ actor, task, ctx: { ...ctx, relationCost: { category: 'business', ...costTable('business') } } });
  assert.equal(unavailable.code, 'brake.judge_model_unavailable');
});

test('证据明确的样本可分流，模糊信号保留未知', () => {
  const cases = [
    ['你妈这三个月通话少了四成。', 'family'],
    ['孩子最近老躲着自己。', 'family'],
    ['爸妈身体最近都不太好。', 'family'],
    ['这个客户可能要跑。', 'business'],
    ['团队里有人想走。', 'business'],
    ['这个数据有点异常。', 'unknown'],
    ['你最近好像不对劲。', 'unknown'],
    ['你是不是压力太大了？', 'mood'],
    ['感觉你最近变了。', 'unknown'],
  ];
  for (const [text, category] of cases) assert.equal(relationCostOf({ text }).category, category, text);
});

test('场景标签不补证，设备压力不等于心情，多尺度证据保持冲突', () => {
  assert.equal(relationCostOf({ text: '数据有点异常', scene: 'work' }).basis, 'insufficient_evidence');
  assert.equal(relationCostOf({ text: '设备压力太大了' }).category, 'unknown');
  assert.equal(relationCostOf({ text: '我妈说她最近压力太大' }).basis, 'conflicting_evidence');
});
