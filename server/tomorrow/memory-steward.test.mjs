// P0 角色登记表 + P1 记忆管家（cc 2026-12-08，AGENT-ROLES-V1）：按角色选模型、供应商接口只留口；
// 敏感度由模型标（标签优先、规则兜底），规则槽位判失效后由模型复核、判错的恢复；都并进同一次后台维护调用。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'steward-'));
process.env.STORE_DATA_DIR = dir;
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');

const { roleConfig, roleComplete, roleTable, ROLES } = await import('./judge/roleModel.js');
const { maintainMemory } = await import('./chat/admission.js');
const { isSensitiveMemory, summarySources } = await import('./memory/summaryService.js');
const { createMemoryStore } = await import('./memory.js');
const { maintenancePrompt } = await import('./memory/maintenance.js');

test('角色登记表：默认值、JSON 覆盖（只认合法项）、未接入的供应商明确失败、不静默回落', async () => {
  assert.equal(roleConfig('memory_steward', {}).thinking, true);
  const o = { TOMORROW_ROLE_MODELS: JSON.stringify({ memory_steward: { model: 'deepseek-flash', thinking: false, effort: 'bogus', timeoutMs: 5 } }) };
  const c = roleConfig('memory_steward', o);
  assert.equal(c.model, 'deepseek-flash'); assert.equal(c.thinking, false);
  assert.equal(c.effort, ROLES.memory_steward.effort, '非法档位不采用'); assert.equal(c.timeoutMs, ROLES.memory_steward.timeoutMs, '非法超时不采用');
  assert.equal(roleConfig('chat', { TOMORROW_ROLE_MODELS: '{坏的' }).provider, 'deepseek', '坏 JSON 当没配');
  assert.throws(() => roleConfig('nope', {}));
  const r = await roleComplete('memory_steward', { TOMORROW_ROLE_MODELS: JSON.stringify({ memory_steward: { provider: 'openai_compatible' } }) })({ messages: [] });
  assert.equal(r.ok, false); assert.equal(r.code, 'provider_not_configured');
  assert.ok(roleTable({}).every((x) => x.label && x.usage), '每个角色都有计量类别');
});

test('角色收敛为 4 个：旧名作别名 = 角色的任务；任务默认覆盖角色默认；任务级覆盖 > 角色级覆盖；未知任务报错', () => {
  assert.deepEqual(Object.keys(ROLES), ['chat', 'memory_steward', 'task_agent', 'verifier']);
  const p = roleConfig('profile_writer', {});
  assert.equal(p.role, 'memory_steward'); assert.equal(p.task, 'profile'); assert.equal(p.timeoutMs, 120000); assert.equal(p.thinking, true);
  assert.deepEqual(roleConfig('memory_steward.profile', {}), p);
  assert.equal(roleConfig('proactive_judge', {}).role, 'chat'); assert.equal(roleConfig('proactive_judge', {}).usage, 'system_reminder');
  assert.equal(roleConfig('proactive_judge', {}).stage, 'observing'); // A2 已实现+测评过关，观察期只记录
  const ex = roleConfig('memory_steward', {}, { task: 'extract' });
  assert.equal(ex.usage, 'memory_updates'); assert.equal(ex.timeoutMs, 20000);
  // 角色级覆盖不连带改任务的专门默认；任务级（新键或旧别名）总生效
  const roleWide = { TOMORROW_ROLE_MODELS: JSON.stringify({ memory_steward: { model: 'deepseek-v4-pro', timeoutMs: 5000 } }) };
  assert.equal(roleConfig('memory_steward', roleWide, { task: 'maintain' }).model, 'deepseek-v4-pro');
  assert.equal(roleConfig('memory_steward', roleWide, { task: 'profile' }).timeoutMs, 120000, '画像有专门超时，不被角色级覆盖');
  assert.equal(roleConfig('memory_steward', { TOMORROW_ROLE_MODELS: JSON.stringify({ 'memory_steward.extract': { thinking: true } }) }, { task: 'extract' }).thinking, true);
  assert.equal(roleConfig('memory_steward', { TOMORROW_ROLE_MODELS: JSON.stringify({ memory_extract: { timeoutMs: 9000 } }) }, { task: 'extract' }).timeoutMs, 9000, '旧别名的配置照样生效');
  assert.throws(() => roleConfig('memory_steward', {}, { task: 'nope' }));
  assert.ok(roleTable({}).some((x) => x.role === 'memory_steward' && x.task === 'extract'));
});

test('敏感度：模型标签优先（规则漏判的「膝盖不好」能拦、规则误判的能放），正文改了标签作废退回规则', () => {
  const knee = { factId: 'a', text: '我膝盖不好，不能跑步了' };
  assert.equal(isSensitiveMemory(knee), false, '规则漏判（这正是要改模型判的原因）');
  assert.equal(isSensitiveMemory({ ...knee, sensitivity: 'health', sensitivityText: knee.text }), true);
  const coffee = { factId: 'b', text: '我喜欢研究基金会的公益项目' };
  assert.equal(isSensitiveMemory(coffee), true, '规则因「基金」误判');
  assert.equal(isSensitiveMemory({ ...coffee, sensitivity: 'normal', sensitivityText: coffee.text }), false);
  assert.equal(isSensitiveMemory({ ...coffee, text: '我在买基金', sensitivity: 'normal', sensitivityText: coffee.text }), true, '正文变了 → 标签不算数');
  assert.deepEqual(summarySources([{ factId: 'k', text: knee.text, sensitivity: 'health', sensitivityText: knee.text }, { factId: 'n', text: '我住杭州' }], Date.now()).map((f) => f.factId), ['n']);
});

test('后台维护：标敏感度 + 复核规则槽位（判错的恢复）并进同一次调用；关掉开关不做', async () => {
  const actor = 'steward-1';
  const store = createMemoryStore();
  const city = store.save(actor, { text: '我在杭州工作', scope: 'global', certainty: 'stated', source: 'x' }).fact;
  const job = store.save(actor, { text: '我在阿里做产品', scope: 'global', certainty: 'stated', source: 'x' });
  assert.ok(job.slotUpdates?.some((u) => u.factId === city.factId && u.op === 'supersede'), '规则把「阿里」当城市，判旧城市失效（要被复核纠正的误判）');
  store.save(actor, { text: '我膝盖不好，不能跑步了', scope: 'global', certainty: 'stated', source: 'x' });
  const sent = [];
  const transport = async ({ messages }) => {
    sent.push(messages);
    const user = messages[1].content;
    const labels = [...user.matchAll(/s(\d+)：(.+)/g)].map(([, n, t]) => ({ id: 's' + n, level: /膝盖/.test(t) ? 'health' : 'normal' }));
    const review = [...user.matchAll(/r(\d+)：/g)].map(([, n]) => ({ id: 'r' + n, valid: false, reason: '一个是工作城市、一个是公司' }));
    return { ok: true, content: JSON.stringify({ labels, review }) };
  };
  const r = await maintainMemory({ actor, text: '嗯', conversationId: 'c', transport, store, env: {} });
  assert.equal(r.calls, 1, '一次调用'); assert.equal(r.labeled, 2); assert.deepEqual(r.restored, [city.factId]);
  assert.match(sent[0][0].content, /「敏感度」[\s\S]*「规则复核」/);
  const live = store.list({ actor, scope: 'global' }).items;
  assert.ok(live.some((f) => f.text === '我在杭州工作'), '被规则误判的旧城市已恢复');
  assert.ok(live.find((f) => /膝盖/.test(f.text)).sensitivity === 'health' || isSensitiveMemory(store.profileSnapshot(actor).state.facts.find((f) => /膝盖/.test(f.text))));
  const again = await maintainMemory({ actor, text: '嗯', conversationId: 'c', transport, store, env: {} });
  assert.equal(again.labeled, 1, '恢复回来的旧城市下一次补标');
  const third = await maintainMemory({ actor, text: '嗯', conversationId: 'c', transport, store, env: {} });
  assert.equal(third.calls, 0, '都标过、复核过 → 不再调用');
  const actor2 = 'steward-2';
  store.save(actor2, { text: '我对虾过敏', scope: 'global', certainty: 'stated', source: 'x' });
  const off = await maintainMemory({ actor: actor2, text: '嗯', conversationId: 'c', transport, store, env: { TOMORROW_MEMORY_STEWARD: '0' } });
  assert.equal(off.calls, 0);
});

test('复核判「对」：只记已复核，不恢复；提示词只带需要的任务', async () => {
  const actor = 'steward-3';
  const store = createMemoryStore();
  const old = store.save(actor, { text: '我住在杭州西湖区', scope: 'global', certainty: 'stated', source: 'x' }).fact;
  store.save(actor, { text: '我搬到上海了', scope: 'global', certainty: 'stated', source: 'x' });
  const transport = async ({ messages }) => ({ ok: true, content: JSON.stringify({
    labels: [...messages[1].content.matchAll(/s(\d+)：/g)].map(([, n]) => ({ id: 's' + n, level: 'normal' })),
    review: [...messages[1].content.matchAll(/r(\d+)：/g)].map(([, n]) => ({ id: 'r' + n, valid: true })) }) });
  const r = await maintainMemory({ actor, text: '嗯', conversationId: 'c', transport, store, env: {} });
  assert.deepEqual(r.restored, []);
  assert.ok(!store.list({ actor, scope: 'global' }).items.some((f) => f.factId === old.factId));
  assert.equal(store.slotSupersedesToReview(actor).length, 0, '已复核');
  const only = maintenancePrompt({ labelFacts: [{ factId: 'x', text: 't' }] })[0].content;
  assert.match(only, /任务一「敏感度」/); assert.doesNotMatch(only, /过时|检索注|规则复核/);
});
