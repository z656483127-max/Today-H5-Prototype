// cc 2026-12-06 记忆对齐 Today（M2 构建任务化 / M4 生命周期三类 / M6 官方记忆测试四步）。
// Today 依据：docs/research/today-original-20261205/orig-13.md §272-276（记忆五条权威定义）、
//   forensic-rest.md §1099（记忆测试：告偏好 → 关 24h → 新对话不提 → 问相关问题 + 查看/编辑/删除）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-parity-'));
process.env.STORE_DATA_DIR = dir;
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_NIGHTLY_RUNS_PATH = path.join(dir, 'nightly-runs.json');
process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');

const { createMemoryStore, renderMemoryMarkdown } = await import('./memory.js');
const { tierOf, lifecycleOf } = await import('./memory/tier.js');
const { runNightlyReflection } = await import('./nightlyRunner.js');
const { openChatTurn } = await import('./chat/turn.js');
const { prepareOwnerReply } = await import('./chat/context.js');

const NOW = new Date(2026, 11, 1, 23).getTime();

test('M4 生命周期三类：禁忌恒长期；带期限 / 挂任务 = 有时效；过期 = expired', () => {
  assert.equal(lifecycleOf({ text: '我对花生过敏' }, NOW), 'long');
  assert.equal(lifecycleOf({ type: 'taboo', theme: '前任', expiresAt: NOW - 1 }, NOW), 'long');
  assert.equal(lifecycleOf({ text: '这周住西湖边', expiresAt: NOW + 86400000 }, NOW), 'timed');
  assert.equal(lifecycleOf({ text: '这周住西湖边', expiresAt: new Date(NOW + 86400000).toISOString() }, NOW), 'timed');
  assert.equal(lifecycleOf({ text: '方案要三页', scope: 'task', taskId: 't1' }, NOW), 'timed');
  assert.equal(lifecycleOf({ text: '上周住西湖边', expiresAt: NOW - 1 }, NOW), 'expired');
});

test('M4 只有长期的占常驻位；有时效的进索引（不删、可检索）', () => {
  assert.equal(tierOf({ text: '我对花生过敏', certainty: 'stated' }, NOW), 'resident');
  assert.equal(tierOf({ text: '这周住西湖边', certainty: 'stated', expiresAt: NOW + 86400000 }, NOW), 'index');
  assert.equal(tierOf({ type: 'taboo', theme: '前任' }, NOW), 'resident');
});

test('M2 build_up_memory：夜间构建回执带任务类型、处理量、记忆快照 sha256（可复算），重跑幂等', () => {
  const actor = 'nightly-parity';
  const store = createMemoryStore({ now: () => NOW });
  for (const t of ['喜欢跑步', '喜欢游泳', '喜欢骑车', '喜欢爬山', '喜欢瑜伽']) {
    assert.ok(store.save(actor, { text: t, scope: 'theme', theme: '运动' }).ok);
  }
  const r = runNightlyReflection({ actor, now: NOW, window: 'night' });
  assert.equal(r.ok, true, JSON.stringify(r));
  const b = r.run.build;
  assert.equal(b.taskType, 'build_up_memory');
  assert.equal(b.factsSeen, 5);
  assert.equal(b.compressed, 2, '同主题超过 3 条的并入首条');
  assert.equal(b.truncated, false);
  const facts = JSON.parse(fs.readFileSync(process.env.TOMORROW_MEMORY_PATH, 'utf8')).facts.filter((f) => f.actor === actor);
  const sha = createHash('sha256').update(renderMemoryMarkdown(facts, { actor, exportedAt: new Date(NOW).toISOString() })).digest('hex');
  assert.equal(b.memorySha256, sha, '快照 sha 可由落盘事实复算');
  const again = runNightlyReflection({ actor, now: NOW, window: 'night' });
  assert.equal(again.ok, true);
  assert.equal(again.duplicate, true, '同一窗口重跑不重复执行');
  assert.equal(again.run.build.memorySha256, sha);
});

test('M6 Today 官方记忆测试四步：告偏好 → 新对话不提 → 问相关 → 编辑 / 删除后立即生效', () => {
  const actor = 'memtest-owner';
  const store = createMemoryStore();
  // ① 告诉它偏好（确认入库）
  const saved = store.save(actor, { text: '我对花生过敏', scope: 'global', certainty: 'confirmed' });
  assert.ok(saved.ok);
  // ② 换一个全新对话、不提这件事 ③ 问相关问题：system 里必须带着它
  const ask = (conversationId, turnId) => {
    const turn = openChatTurn({ actor, conversationId, turnId, text: '下午茶推荐点零食吧', signal: new AbortController().signal });
    assert.equal(turn.ok, true, JSON.stringify(turn));
    const reply = prepareOwnerReply({ ...turn, noTools: true });
    assert.equal(reply.ok, true);
    return reply.messages[0].content;
  };
  assert.match(ask('fresh-conv-1', 'turn-a'), /花生过敏/);
  // ④ 查看 → 编辑 → 新对话里是新说法
  const fact = store.get(actor, saved.fact.factId);
  assert.ok(fact.ok !== false);
  const edited = store.save(actor, { factId: saved.fact.factId, version: saved.fact.version, text: '我对花生和芒果过敏', scope: 'global', certainty: 'confirmed' });
  assert.ok(edited.ok, JSON.stringify(edited));
  assert.match(ask('fresh-conv-2', 'turn-b'), /花生和芒果过敏/);
  // ④ 删除 → 新对话里再也没有
  assert.ok(store.remove(actor, saved.fact.factId, edited.fact.version).ok);
  assert.doesNotMatch(ask('fresh-conv-3', 'turn-c'), /过敏/);
});

// cc 2026-12-06 按 Today 原版机制改：混合确定度的同主题组原样跳过（标 truncated），其余照常，不再整夜停摆。
test('夜间：同主题混入不同确定度 → 该组跳过不合并，其余（刷新/推断）照常，回执诚实标 truncated', () => {
  const actor = 'mixed-owner';
  const store = createMemoryStore({ now: () => NOW });
  store.save(actor, { text: '每周三打羽毛球', scope: 'theme', theme: '运动', certainty: 'confirmed' });
  for (const t of ['喜欢跑步', '喜欢游泳', '喜欢爬山']) store.save(actor, { text: t, scope: 'theme', theme: '运动' });
  const r = runNightlyReflection({ actor, now: NOW + 2, window: 'night' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.run.build.truncated, true);
  assert.equal(r.run.build.compressed, 0);
  assert.deepEqual(r.run.build.skipped.map((x) => x.reason), ['incompatible_group']);
  const left = JSON.parse(fs.readFileSync(process.env.TOMORROW_MEMORY_PATH, 'utf8')).facts.filter((f) => f.actor === actor);
  assert.equal(left.length, 4, '一条都不删');
});

test('夜间：一组不安全不拖累别组——干净的组照常压缩', () => {
  const actor = 'mixed-two';
  const store = createMemoryStore({ now: () => NOW });
  store.save(actor, { text: '每周三打羽毛球', scope: 'theme', theme: '运动', certainty: 'confirmed' });
  for (const t of ['喜欢跑步', '喜欢游泳', '喜欢爬山']) store.save(actor, { text: t, scope: 'theme', theme: '运动' });
  for (const t of ['爱吃辣', '爱吃面', '爱喝茶', '爱吃鱼', '爱吃饺子']) store.save(actor, { text: t, scope: 'theme', theme: '饮食' });
  const r = runNightlyReflection({ actor, now: NOW + 3, window: 'night' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.run.build.compressed, 2, '饮食组照常并入');
  assert.equal(r.run.build.skipped.length, 1, '只跳过运动组');
});

test('分类→存储：确认抽取候选时 domain 随事实入库；全局事实能按分类整理，混确定度的组跳过不拖累', async () => {
  const actor = 'domain-owner';
  const { addPending } = await import('./extractStore.js');
  const { saveSubmittedFact } = await import('../store/memoryFacts.js');
  const store = createMemoryStore({ now: () => NOW });
  assert.ok(addPending(actor, [{ text: '每周三晚上打羽毛球', scope: 'global', subject: 'self', domain: '运动' }], { originText: 'x' }).ok);
  const r = saveSubmittedFact(store, actor, { text: '每周三晚上打羽毛球', scope: 'global', subject: 'self',
    certainty: 'confirmed', source: '对话抽取 · 你确认的' }, { id: undefined, project: false });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.fact.domain, '运动', '候选的分类没丢');
  for (const t of ['喜欢跑步', '喜欢游泳', '喜欢爬山']) assert.ok(store.save(actor, { text: t, scope: 'global', domain: '运动' }).ok);
  for (const t of ['爱吃辣', '爱吃面', '爱喝茶', '爱吃鱼']) assert.ok(store.save(actor, { text: t, scope: 'global', domain: '饮食' }).ok);
  const run = runNightlyReflection({ actor, now: NOW + 4, window: 'night' });
  assert.equal(run.ok, true, JSON.stringify(run));
  assert.equal(run.run.build.compressed, 1, '饮食（全局 + 分类）照常整理');
  assert.equal(run.run.build.skipped.length, 1, '运动组确认/随口混在一起 → 跳过不合并');
  // 编辑时不传 domain 不会把分类抹掉
  const edited = store.save(actor, { factId: r.fact.factId, version: r.fact.version, text: '每周三晚上打羽毛球（新球馆）', scope: 'global' });
  assert.equal(edited.fact.domain, '运动');
});

test('M5 记忆 300 条：注入有硬闸不爆、省略如实上报；埋在常驻外的那条问到时能检索回来（Today 检索式注入）', () => {
  const actor = 'bulk-owner';
  const store = createMemoryStore();
  const hobbies = ['做饭', '看展', '骑行', '钓鱼', '养花', '下棋', '拼图', '摄影', '写字', '烘焙'];
  for (let i = 0; i < 300; i++) assert.ok(store.save(actor, { text: '第' + i + '个小偏好：喜欢' + hobbies[i % 10] + '的第' + i + '种玩法', scope: 'global' }).ok);
  assert.ok(store.save(actor, { text: '我的车是一辆白色的二手卡罗拉，去年买的', scope: 'global' }).ok);
  const turn = openChatTurn({ actor, conversationId: 'bulk', turnId: 'bulk-1', text: '卡罗拉该保养了，一般多少钱', signal: new AbortController().signal });
  const reply = prepareOwnerReply({ ...turn, noTools: true });
  assert.equal(reply.ok, true);
  const sys = reply.messages[0].content;
  assert.ok(sys.length < 12000, 'system 长度有界：' + sys.length);
  assert.ok(reply.memories.indexOmitted > 200, '省略条数上报');
  assert.match(sys, /白色的二手卡罗拉/, '常驻外的那条被内容检索捞回');
  assert.ok(reply.memories.retrievedCount >= 1);
  // 反例：无关的话不硬拽记忆（只有词面真重合才收）
  const t2 = openChatTurn({ actor, conversationId: 'bulk-2', turnId: 'bulk-2', text: '外面天气怎么样', signal: new AbortController().signal });
  const r2 = prepareOwnerReply({ ...t2, noTools: true });
  assert.equal(r2.memories.retrievedCount, 0);
});
