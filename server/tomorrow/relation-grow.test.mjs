// B3/B4 图谱自动生长 + 1 跳检索（cc 2026-12-08）：抽关系只在记忆维护那一次调用里顺带；检索按名字/关系叫法两头认。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relgrow-'));
process.env.STORE_DATA_DIR = dir;
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');

const { mentionsPerson, parseRelations, relationDepth, relationEdges, personNodesFromEdges } = await import('./memory/relationExtract.js');
const { maintenancePrompt } = await import('./memory/maintenance.js');
const { maintainMemory } = await import('./chat/admission.js');
const { createRelationStore } = await import('./relationGraph.js');
const { retrieveMemory } = await import('./memory/retrieve.js');

test('闸门：提到身边的人才抽；寒暄/无人不抽', () => {
  for (const t of ['我老婆王丽下周生日', '我妈最近腰疼', '小李也去', '跟张总约了周三', '我女儿叫朵朵']) assert.ok(mentionsPerson(t), t);
  for (const t of ['今天好累', '明天下午三点开会', '帮我查下天气', '好的']) assert.ok(!mentionsPerson(t), t);
});

test('解析：去重、去代词、关系同名清空、最多 5 个；层次判定', () => {
  assert.deepEqual(parseRelations({ relations: [{ name: '王丽', relation: '老婆' }, { name: '王丽', relation: 'x' }, { name: '我' }, { name: '妈妈', relation: '妈妈' }, null] }),
    [{ name: '王丽', relation: '老婆' }, { name: '妈妈', relation: '' }]);
  assert.deepEqual(parseRelations({}), []);
  assert.equal(relationDepth('老婆'), 'core'); assert.equal(relationDepth('', '妈妈'), 'core');
  assert.equal(relationDepth('同事'), 'peripheral'); assert.equal(relationDepth('', '小李'), 'stranger');
  assert.deepEqual(relationEdges([{ name: '王丽', relation: '老婆' }])[0], { from: '我', to: '王丽', kind: 'fact', depth: 'core', label: '老婆', origin: 'model' });
  // KG-03：别名桥生效——两条都写「王丽」的边并成一个人；非本人起点的边不参与。
  const merged = personNodesFromEdges([{ from: '我', to: '王丽', label: '老婆' }, { from: '我', to: '王丽', label: '媳妇' }, { from: '小李', to: '青岛' }]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].name, '王丽');
  assert.deepEqual(merged[0].aliases, ['老婆', '媳妇', '妻子', '爱人']);
  assert.ok(Array.isArray(merged[0].edgeIds), '1 跳 trace 需要 edgeIds');
  assert.ok(personNodesFromEdges([{ from: '我', to: '妈妈', label: '' }])[0].aliases.includes('我妈'), '亲属同义叫法');
});

test('KG-06：模型版 name 也过同一实体校验器（英文词/类别词不建边）', () => {
  assert.deepEqual(parseRelations({ relations: [{ name: 'Rust', relation: '朋友' }, { name: '王丽', relation: '老婆' }, { name: '同事' }] }),
    [{ name: '王丽', relation: '老婆' }]);
});

test('提示词：关系任务只在 wantRelations 时出现', () => {
  assert.match(maintenancePrompt({ text: '我老婆王丽', wantRelations: true })[0].content, /任务一「身边的人」[\s\S]*"relations"/);
  assert.doesNotMatch(maintenancePrompt({ text: 'x', wantGloss: true })[0].content, /身边的人/);
});

test('维护调用：开关开 + 提到人 → 一次调用里抽出关系写进图谱；开关关 → 不调', async () => {
  const relations = createRelationStore({ filePath: path.join(dir, 'relations.json') });
  let calls = 0; let prompt = '';
  const transport = async ({ messages }) => { calls++; prompt = messages[0].content; return { ok: true, content: JSON.stringify({ relations: [{ name: '王丽', relation: '老婆' }] }) }; };
  const off = await maintainMemory({ actor: 'rg', text: '我老婆王丽下周生日', env: {}, transport, relations });
  assert.equal(off.calls, 0); assert.equal(calls, 0);
  const on = await maintainMemory({ actor: 'rg', text: '我老婆王丽下周生日', env: { TOMORROW_RELATION_EXTRACT: '1' }, transport, relations });
  assert.equal(on.calls, 1); assert.equal(on.related, 1); assert.match(prompt, /身边的人/);
  const g = relations.grouped('rg');
  assert.equal(g.groups.core[0].to, '王丽'); assert.equal(g.groups.core[0].label, '老婆');
  const none = await maintainMemory({ actor: 'rg', text: '今天好累', env: { TOMORROW_RELATION_EXTRACT: '1' }, transport, relations });
  assert.equal(none.calls, 0, '没提到人不调');
});

test('检索 1 跳：问「我老婆」捞回写着「王丽」的事实；单字叫法不误连', () => {
  const facts = [{ factId: 'f1', text: '王丽喜欢郁金香' }, { factId: 'f2', text: '我喜欢跑步' }, { factId: 'f3', text: '小姨住杭州' }];
  const r = retrieveMemory({ facts, userText: '我老婆喜欢什么花', personNodes: [{ name: '王丽', aliases: ['老婆'] }] });
  assert.deepEqual(r.items.map((x) => x.factId), ['f1']);
  const r2 = retrieveMemory({ facts, userText: '阿姨说的', personNodes: [{ name: '张芳', aliases: ['姨'] }] });
  assert.equal(r2.items.length, 0);
});

test('检索 1 跳：同一个人多条时按与问句贴近度排、最多 3 条', () => {
  const facts = ['妈妈住杭州', '妈妈退休了', '妈妈爱跳广场舞', '妈妈血压偏高', '妈妈喜欢兰花'].map((text, i) => ({ factId: 'm' + i, text }));
  const r = retrieveMemory({ facts, userText: '我妈喜欢什么花', personNodes: personNodesFromEdges([{ from: '我', to: '妈妈', label: '' }]) });
  assert.equal(r.items[0].factId, 'm4'); assert.ok(r.items.length <= 3);
});

test('规则版边（from=actor，如 demo→老婆 / demo→我妈）也当人物节点，亲属同义互认（真链路 E2E 发现两套写入并存）', () => {
  const nodes = personNodesFromEdges([{ from: 'u1', to: '我妈', kind: 'fact' }, { from: 'u1', to: '老婆' }, { from: '我', to: '王丽', label: '老婆' }, { from: '别人', to: '工作' }], 'u1');
  // KG-03 合并生效：规则版「老婆」与模型版「王丽（老婆）」并成一人 → 不再出现单独的「老婆」节点。
  assert.deepEqual(nodes.map((n) => n.name), ['我妈', '王丽']);
  assert.ok(nodes[1].aliases.includes('老婆'), '合并后老婆是王丽的叫法');
  const facts = [{ factId: 'a', text: '妈妈血压偏高' }, { factId: 'b', text: '我喜欢跑步' }, { factId: 'c', text: '王丽喜欢郁金香' }];
  assert.deepEqual(retrieveMemory({ facts, userText: '我母亲最近身体咋样', personNodes: nodes }).items.map((x) => x.factId), ['a']);
  assert.deepEqual(retrieveMemory({ facts, userText: '我老婆喜欢什么花', personNodes: nodes }).items.map((x) => x.factId), ['c'], '合并后「老婆」也能 1 跳');
});

test('单字亲属称谓先补全再校验：模型给「爸」「哥」不丢人（cc 12-09 复测 p8）', () => {
  assert.deepEqual(parseRelations({ relations: [{ name: '爸', relation: '爸' }, { name: '哥', relation: '哥' }] }),
    [{ name: '爸爸', relation: '' }, { name: '哥哥', relation: '' }]);
});
