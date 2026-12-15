// 记忆架构补强（2026-12-11）：#1 抽取即写主题（theme/topic）+ 按主题分组展示；#2 type=goal（反复回来的目标）。
// 覆盖：提示词契约 → 模型输出解析 → 候选入库携带 → 存储/合并/分组 → 注入/画像/卡片选题 → 页面静态契约。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { memoryExtractionPrompt } from '../../lib/prompts.js';
import { MEMORY_THEMES, normalizeMemoryTheme } from '../../lib/memory-themes.js';
import { extractFactsWithModel } from './memoryExtract.js';
import { judgeGoal, refineGoal, goalFactType, sameGoalText } from './memory/goal.js';
import { createMemoryStore, currentAffirmedFacts, isFactType, isGoalFact, renderMemoryMarkdown } from './memory.js';
import { autoCommitEligible } from './memory/autoCommit.js';
import { parseTopics, untopicedFacts, groupByTopic } from './memory/topics.js';
import { buildInjection, buildIndexSection } from './memory/inject.js';
import { memoryTopicsFor } from './application/memoryTopics.js';
import { buildProfiles } from './memory/profile.js';
import memorySource from '../tck/sources/memory.mjs';
import { buildTopicPrompt } from './judge/cardTopics.js';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
function tmpStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memtheme-'));
  return { dir, store: createMemoryStore({ filePath: path.join(dir, 'memory.json'), fts: false }) };
}
const add = (store, text, extra = {}) => {
  const r = store.save('u1', { text, scope: 'global', certainty: 'stated', ...extra });
  assert.ok(r.ok, JSON.stringify(r));
  return r.fact;
};

test('#1 抽取提示词：带 11 个主题词表 + theme 字段 + goal 判定三路依据 + goalReason', () => {
  const p = memoryExtractionPrompt({ requireEvidence: true });
  for (const t of MEMORY_THEMES) assert.ok(p.includes(t), '提示词含主题：' + t);
  assert.match(p, /"theme"/);
  assert.match(p, /"goal"/);
  assert.match(p, /"goalReason"/);
  assert.match(p, /反复回来的目标/);
  assert.match(p, /反复提及/);
  assert.match(p, /有长期期限/);
  assert.match(p, /目标词/);
  assert.match(p, /一次性的安排/);
});

test('#1/#2 模型输出解析：theme 归一 + goal=true → type=goal + goalReason；普通事实仍是 fact', async () => {
  const text = '我今年要减到60公斤，已经坚持跑步两周了。我下周五去杭州出差。';
  const request = async () => ({
    ok: true,
    value: { memories: [
      { content: '用户今年要减到60公斤，已坚持跑步两周', evidence: '我今年要减到60公斤', domain: 'health', type: 'goal', theme: '健康', goal: true, goalReason: '有期限', subject: 'self', basis: 'said' },
      { content: '用户下周五去杭州出差', evidence: '我下周五去杭州出差', domain: 'work', type: 'fact', theme: '旅行', goal: false, subject: 'self', basis: 'said' },
    ] },
  });
  const r = await extractFactsWithModel({ text }, request);
  assert.equal(r.ok, true);
  assert.equal(r.facts.length, 2);
  const goal = r.facts.find((f) => f.type === 'goal');
  assert.ok(goal, '目标候选 type=goal');
  assert.equal(goal.topic, '健康运动', '主题别名归一到词表（健康→健康运动）');
  assert.equal(goal.goal, true);
  assert.match(goal.goalReason, /有期限|目标词/);
  const fact = r.facts.find((f) => f.type === 'fact');
  assert.equal(fact.topic, '出行旅行', '旅行→出行旅行');
  assert.equal(fact.goal, undefined, '一次性安排不标目标');
});

test('#1 词表外的主题不硬塞：留空等下次归类（不猜）', async () => {
  const text = '我女儿叫小满，今年5岁';
  const request = async () => ({ ok: true, value: { memories: [
    { content: '用户女儿叫小满，今年5岁', evidence: '我女儿叫小满', theme: '亲戚圈', goal: false, subject: 'self', basis: 'said' },
  ] } });
  const r = await extractFactsWithModel({ text }, request);
  assert.equal(r.ok, true);
  assert.equal(r.facts[0].topic, undefined);
  assert.equal(normalizeMemoryTheme('亲戚圈'), null);
});

test('#2 目标判定：强目标词 / 计划词+长期期限 / 反复提及；一次性安排不算', () => {
  assert.equal(judgeGoal('我在减肥，目标是减到60公斤').goal, true);
  assert.match(judgeGoal('我在减肥，目标是减到60公斤').reasons.join('·'), /目标词/);
  assert.equal(judgeGoal('我打算今年年底前把房贷还清').goal, true);
  assert.deepEqual(judgeGoal('我打算今年年底前把房贷还清').signals.deadline, true);
  assert.equal(judgeGoal('想学一门乐器', { priorTexts: ['用户想学一门乐器，在挑吉他'] }).goal, true, '反复提及算目标');
  assert.equal(judgeGoal('想学一门乐器').goal, false, '只说一次、无期限：先不当目标');
  assert.equal(judgeGoal('下周五去杭州出差').goal, false, '一次性安排不算目标');
  assert.equal(judgeGoal('我已经办完杭州那件事了').goal, false, '已完成不算目标');
  assert.equal(refineGoal(true, '随便一句').goal, true, '模型判 true 为准');
  assert.match(refineGoal(true, '随便一句').reasons.join('·'), /模型判定/);
  assert.equal(goalFactType('fact', false), 'fact');
  assert.equal(goalFactType('fact', true), 'goal');
  assert.equal(goalFactType('taboo', true), 'taboo');
  assert.equal(sameGoalText('带爸妈去杭州泡温泉', '计划12月带爸妈去杭州泡温泉'), true);
  assert.equal(sameGoalText('带爸妈去杭州泡温泉', '爸妈住在杭州'), false);
});

test('#2 存储：type=goal 合法、可列出、算事实类；taboo 不受影响', () => {
  const { dir, store } = tmpStore();
  const g = add(store, '今年要减到60公斤', { type: 'goal', topic: '健康运动', goal: true, goalReason: '有期限·目标词' });
  assert.equal(g.type, 'goal');
  assert.equal(g.topic, '健康运动');
  assert.equal(g.goal, true);
  assert.equal(isFactType('goal'), true);
  assert.equal(isGoalFact(g), true);
  const items = store.list({ actor: 'u1', scope: 'global' }).items;
  assert.equal(items.length, 1);
  assert.deepEqual(currentAffirmedFacts(items).map((f) => f.factId), [g.factId], '目标算当前有效事实');
  const bad = store.save('u1', { text: 'x', scope: 'global', type: 'wish' });
  assert.equal(bad.code, 'invalid_input');
  const badTopic = store.save('u1', { text: 'y', scope: 'global', topic: '瞎写的主题' });
  assert.equal(badTopic.code, 'invalid_input');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('#1 合并时归类：被合并条目的主题/目标带到保留条目；同主题合一', () => {
  const { dir, store } = tmpStore();
  const keep = add(store, '计划12月带爸妈去杭州泡温泉');
  const drop = add(store, '带爸妈去杭州泡温泉，订酒店', { type: 'goal', topic: '出行旅行', goal: true, goalReason: '反复提及' });
  const r = store.mergeChosen('u1', [{ same: true, keep: keep.factId, drop: drop.factId }]);
  assert.equal(r.ok, true);
  assert.equal(r.merged.length, 1);
  const after = store.list({ actor: 'u1', scope: 'global' }).items.find((f) => f.factId === keep.factId);
  assert.equal(after.topic, '出行旅行', '主题从被合并条目带过来');
  assert.equal(after.type, 'goal');
  assert.equal(after.goal, true);
  assert.equal(after.goalReason, '反复提及');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('#1 归类落库：labelTopics 收主题并把目标升为 type=goal；goal=false 不把目标打回事实', () => {
  const { dir, store } = tmpStore();
  const a = add(store, '在减肥，目标60公斤');
  const b = add(store, '女儿叫小满');
  const r = store.labelTopics('u1', [
    { factId: a.factId, topic: '健康', goal: true, reason: '目标词' },
    { factId: b.factId, topic: '家人朋友', goal: false },
  ]);
  assert.equal(r.labeled.length, 2);
  const facts = store.list({ actor: 'u1', scope: 'global' }).items;
  assert.equal(facts.find((f) => f.factId === a.factId).topic, '健康运动');
  assert.equal(facts.find((f) => f.factId === a.factId).type, 'goal');
  assert.equal(facts.find((f) => f.factId === a.factId).goalReason, '目标词');
  // 再归一次、模型判 false：目标不降级
  store.labelTopics('u1', [{ factId: a.factId, topic: '健康运动', goal: false }]);
  assert.equal(store.list({ actor: 'u1', scope: 'global' }).items.find((f) => f.factId === a.factId).type, 'goal');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('#1 分组：目标单列 + 词表序分组；未归类最后；未归类也能归', () => {
  const items = [
    { factId: 'f1', text: '减肥', topic: '健康运动', topicText: '减肥', goal: true },
    { factId: 'f2', text: '女儿', topic: '家人朋友', topicText: '女儿', goal: false },
    { factId: 'f3', text: '没归类' },
    { factId: 'f4', text: '目标2', type: 'goal', topic: '工作', topicText: '目标2', goal: true },
  ];
  const g = groupByTopic(items);
  assert.deepEqual(g.goals.map((x) => x.factId), ['f1', 'f4']);
  assert.deepEqual(g.groups.map((x) => x.topic), ['家人朋友', '工作', '健康运动', '未归类']);
  const todo = untopicedFacts(items.map((x) => ({ ...x, scope: 'global' })));
  assert.deepEqual(todo.map((x) => x.factId), ['f3'], 'type=goal 已归类的不再归');
  // maintenance 解析只认词表（含同义词归一），乱编号丢弃
  const parsed = parseTopics({ topics: [
    { id: 't1', topic: '健康', goal: true },
    { id: 't2', topic: '胡写', goal: false },
    { id: 't9', topic: '工作', goal: true },
  ] }, [{ factId: 'a', text: 'a' }, { factId: 'b', text: 'b' }]);
  assert.deepEqual(parsed, [{ factId: 'a', topic: '健康运动', goal: true, reason: '模型判定' }]); // 12-11 维护补归类也走 refineGoal，带依据
});

test('#1 候选入库携带：候选保留 topic/goal，确认时写进记忆（不再只带 domain）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memtheme-ex-'));
  process.env.TOMORROW_EXTRACT_PATH = path.join(dir, 'extract-pending.json');
  const { addPending } = await import('./extractStore.js');
  const { saveSubmittedFact } = await import('../store/memoryFacts.js');
  const { candidateLabels } = await import('./memory/extractConfirmation.js');
  const actor = 'u-carry';
  const r = addPending(actor, [{ text: '今年减到60公斤', scope: 'global', subject: 'self', type: 'goal', topic: '健康运动', goal: true, goalReason: '目标词', certainty: 'stated' }], { originText: '我今年要减到60公斤' });
  assert.equal(r.added, 1);
  const input = { text: '今年减到60公斤', scope: 'global', subject: 'self', source: '对话抽取 · 你确认的', certainty: 'confirmed' };
  assert.deepEqual(candidateLabels(actor, input), { topic: '健康运动', goal: true, goalReason: '目标词' });
  const store = createMemoryStore({ filePath: path.join(dir, 'memory.json'), fts: false });
  const saved = saveSubmittedFact(store, actor, input, { id: null, project: false });
  assert.equal(saved.ok, true);
  assert.equal(saved.fact.type, 'goal');
  assert.equal(saved.fact.topic, '健康运动');
  assert.equal(saved.fact.goalReason, '目标词');
  fs.rmSync(dir, { recursive: true, force: true });
  delete process.env.TOMORROW_EXTRACT_PATH;
});

test('#1 注入分组：目标置顶「你一直在追的」，其余按主题小节；旧的无主题数据逐字不变', () => {
  const rows = [
    { factId: 'g1', type: 'goal', goal: true, topic: '健康运动', text: '今年要减到60公斤', subject: 'self', certainty: 'stated' },
    { factId: 'n1', type: 'fact', topic: '家人朋友', text: '女儿叫小满', subject: 'self', certainty: 'stated' },
    { factId: 'n2', type: 'fact', topic: '健康运动', text: '每天跑步三公里', subject: 'self', certainty: 'stated' },
  ];
  const out = buildInjection({ residents: rows, nowText: 't', userName: '你', agentName: 'Tomorrow' });
  assert.match(out.head, /【关于你】/);
  assert.match(out.head, /你一直在追的：\n- 今年要减到60公斤/);
  assert.match(out.head, /· 家人朋友\n- 女儿叫小满/);
  assert.match(out.head, /· 健康运动\n- 每天跑步三公里/);
  assert.ok(out.head.indexOf('你一直在追的') < out.head.indexOf('· 家人朋友'), '目标在主题前');
  // 无主题旧数据：保持原平铺（不出现分组标题）
  const flat = buildInjection({ residents: [{ factId: 'a', text: '喜欢咖啡', subject: 'self', certainty: 'stated' }], nowText: 't' });
  assert.match(flat.head, /【关于你】\n- 喜欢咖啡/);
  assert.doesNotMatch(flat.head, /你一直在追的|· /);
});

test('#1 索引段按主题折叠：同主题 >3 条折一行；目标排在前面', () => {
  const facts = [];
  for (let i = 0; i < 4; i++) facts.push({ factId: 'h' + i, text: '跑' + i + '公里', topic: '健康运动', type: 'fact', certainty: 'stated' });
  facts.push({ factId: 'goal1', text: '今年减到60公斤', type: 'goal', goal: true, topic: '健康运动', certainty: 'stated' });
  const idx = buildIndexSection(facts, { residents: [] });
  assert.match(idx.text, /\[健康运动\] 共 5 条/);
  assert.match(idx.text, /今年减到60公斤/);
});

test('#1/#2 记忆页数据：目标单列 + 主题计数只算事实（目标不重复计入）+ byFact 带目标标记（接口契约不变）', () => {
  const { dir, store } = tmpStore();
  const a = add(store, '今年减到60公斤', { type: 'goal', topic: '健康运动', goal: true, goalReason: '目标词' });
  const b = add(store, '女儿叫小满', { topic: '家人朋友' });
  add(store, '住在徐汇');
  const out = memoryTopicsFor('u1', { store });
  assert.deepEqual(out.goals.map((g) => [g.factId, g.reason]), [[a.factId, '目标词']]);
  assert.deepEqual(out.byFact[a.factId], { topic: '健康运动', goal: true });
  assert.deepEqual(out.byFact[b.factId], { topic: '家人朋友', goal: false });
  assert.deepEqual(out.groups, [{ topic: '家人朋友', count: 1 }, { topic: '未归类', count: 1 }], '目标单列不重复计入主题 count');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('#2 画像可用：userFacts 带 goals（含主题/依据），目标事实照常进 facts', () => {
  const { dir, store } = tmpStore();
  const a = add(store, '今年减到60公斤', { type: 'goal', topic: '健康运动', goal: true, goalReason: '有期限' });
  const state = store.profileSnapshot('u1').state;
  const p = buildProfiles({ actor: 'u1', state, nowMs: Date.now() }).userFacts;
  assert.equal(p.goals.length, 1);
  assert.equal(p.goals[0].basis[0], a.factId);
  assert.equal(p.goals[0].topic, '健康运动');
  assert.ok(p.facts.some((f) => f.basis?.[0] === a.factId && f.goal === true), '目标事实进画像 facts');
  const saved = store.saveProfile('u1', { ...p, version: 0 });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('#2 卡片选题可用：记忆源标 kind=goal；选题提示词把目标标出来并允许按长期目标选', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memtheme-tck-'));
  const file = path.join(dir, 'memory.json');
  fs.writeFileSync(file, JSON.stringify({ version: 1, facts: [
    { factId: 'fact-g', actor: 'u1', text: '今年减到60公斤', scope: 'global', type: 'goal', goal: true, topic: '健康运动', certainy: 'stated', certainty: 'stated', version: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), expiresAt: null },
  ] }));
  return memorySource.collect({ actor: 'u1', now: Date.now(), env: { TOMORROW_MEMORY_PATH: file } }).then((collected) => {
    assert.equal(collected.length, 1);
    assert.equal(collected[0].kind, 'goal');
    assert.equal(collected[0].meta.goal, true);
    const msgs = buildTopicPrompt({ facts: collected, feedItems: [], nowText: '2026-12-11 10:00' });
    assert.match(msgs[1].content, /\(目标/);
    assert.match(msgs[0].content, /标「目标」的是用户长期在追的事/);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

test('#2 目标算事实类：直写准入 / 规则合并 / 任务联动 / 导出标记都按事实走', () => {
  const { dir, store } = tmpStore();
  const a = add(store, '带爸妈去杭州泡温泉', { type: 'goal', topic: '出行旅行', goal: true });
  const b = add(store, '带爸妈去杭州泡温泉，订酒店', { type: 'goal', goal: true });
  const merged = store.mergeDuplicates('u1');
  assert.equal(merged.merged.length, 1, '同一件事的两条目标合并');
  const kept = store.list({ actor: 'u1', scope: 'global' }).items.filter((f) => f.expiresAt == null);
  assert.equal(kept.length, 1);
  assert.ok(kept[0].topic === '出行旅行' || kept[0].topic === undefined);
  // 任务联动：目标/计划类记忆也随任务完成失效（可撤回）
  const plan = add(store, '计划12月带爸妈去杭州泡温泉', { type: 'goal', goal: true });
  const settled = store.settleByTask('u1', { taskId: 'task-1', title: '带爸妈去杭州泡温泉', matches: (t) => t.includes('杭州') });
  assert.ok(settled.settled.includes(plan.factId), '目标记忆随任务完成失效');
  assert.equal(store.listSuperseded('u1').items.some((x) => x.factId === plan.factId), true);
  fs.rmSync(dir, { recursive: true, force: true });
  // 直写准入：目标类可以直写，禁忌仍不行
  assert.equal(autoCommitEligible({ text: '今年减到60公斤', type: 'goal', certainty: 'stated', subject: 'self' }), true);
  assert.equal(autoCommitEligible({ text: '别再提旧项目', type: 'taboo', certainty: 'stated', subject: 'self' }), false);
  // 导出：类型标记出现 #目标
  const md = renderMemoryMarkdown([{ factId: 'f-goal', text: '今年减到60公斤', type: 'goal', scope: 'global', certainty: 'stated' }]);
  assert.match(md, /类别：#目标 #全局 #本人所述/);
});

test('#1 直写链路也带主题/目标：commitStated 不把抽取时的归类丢掉', async () => {
  const { dir, store } = tmpStore();
  const { commitStated } = await import('./chat/admission.js');
  const out = commitStated('u1', [{ text: '今年减到60公斤', type: 'goal', topic: '健康运动', goal: true, goalReason: '目标词', subject: 'self' }], { store });
  assert.equal(out.length, 1);
  const fact = store.list({ actor: 'u1', scope: 'global' }).items.find((f) => f.factId === out[0].factId);
  assert.equal(fact.type, 'goal');
  assert.equal(fact.topic, '健康运动');
  assert.equal(fact.goal, true);
  assert.equal(fact.goalReason, '目标词');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('#1 页面/样式静态契约：分组标题、目标原因、主题 chip 都在', () => {
  const js = fs.readFileSync(path.join(ROOT, 'public/tomorrow-v4.js'), 'utf8');
  assert.match(js, /v4-mt-group/);
  assert.match(js, /groupOf/);
  assert.match(js, /v4-mt-why/);
  assert.match(js, /你一直在追的/);
  const css = fs.readFileSync(path.join(ROOT, 'public/tomorrow-lite.css'), 'utf8');
  assert.match(css, /\.v4-mt-group\{/);
  assert.match(css, /\.v4-mt-why\{/);
});
