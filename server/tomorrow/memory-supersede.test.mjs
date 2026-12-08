// M1 事实层对账（cc 2026-12-08）：新说法让旧事实不再是现状 → 失效不删除；模型输出只认清单内编号。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'supersede-'));
process.env.STORE_DATA_DIR = dir;
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');

const { replaceableFacts, mightRestate, parseOutdated } = await import('./memory/outdated.js');
const { createMemoryStore } = await import('./memory.js');
const { reconcileStatement } = await import('./chat/admission.js');

test('可被取代的范围：只要本人、生效、全局、非禁忌/否认/推断/助手承诺', () => {
  const now = 1e12;
  const base = { factId: 'a', text: 'x', scope: 'global', certainty: 'stated' };
  const facts = [base, { ...base, factId: 'b', type: 'taboo' }, { ...base, factId: 'c', certainty: 'denied' },
    { ...base, factId: 'd', provenance: 'nightly_inference' }, { ...base, factId: 'e', subject: 'agent' },
    { ...base, factId: 'f', expiresAt: now - 1 }, { ...base, factId: 'g', scope: 'theme' }];
  assert.deepEqual(replaceableFacts(facts, now).map((f) => f.factId), ['a']);
});

test('问句和太短的话不调模型', () => {
  for (const t of ['我出差坐哪家？', '是吗', '嗯', '你记得我住哪吗']) assert.equal(mightRestate(t), false, t);
  assert.equal(mightRestate('公司统一改签东航了'), true);
});

test('解析：只认清单内编号、去重、最多 3 条', () => {
  const facts = [{ factId: 'A' }, { factId: 'B' }];
  assert.deepEqual(parseOutdated({ outdated: [{ id: 'm2', reason: 'r' }, { id: 'm2' }, { id: 'm9' }, { id: 'x1' }, { id: 'fact-A' }] }, facts),
    [{ factId: 'B', reason: 'r' }]);
  assert.deepEqual(parseOutdated(null, facts), []);
});

test('对账：模型说 m1 过时 → 旧事实失效（不删除、留依据），别的不动；关掉开关不调模型', async () => {
  const actor = 'supersede-owner';
  const mem = createMemoryStore();
  const a = mem.save(actor, { text: '我出差都坐国航，攒里程', scope: 'global', certainty: 'stated', source: 'x' }).fact;
  const b = mem.save(actor, { text: '我女儿在学钢琴', scope: 'global', certainty: 'stated', source: 'x' }).fact;
  let calls = 0;
  const off = await reconcileStatement({ actor, text: '公司统一改签东航了', env: { TOMORROW_MEMORY_SUPERSEDE: '0' }, transport: async () => { calls++; } });
  assert.equal(off.superseded.length, 0); assert.equal(calls, 0);
  let seen = '';
  const transport = async ({ messages }) => { seen = messages[1].content; return { ok: true, content: JSON.stringify({ outdated: [{ id: 'm1', reason: '他说改签东航' }] }) }; };
  const r = await reconcileStatement({ actor, text: '公司统一改签东航了，以后出差都坐东航', env: {}, transport });
  assert.deepEqual(r.superseded, [a.factId]);
  assert.match(seen, /m1：我出差都坐国航/);
  const all = JSON.parse(fs.readFileSync(process.env.TOMORROW_MEMORY_PATH, 'utf8')).facts;
  const old = all.find((f) => f.factId === a.factId);
  assert.ok(old, '失效不删除');
  assert.ok(old.expiresAt <= Date.now());
  assert.equal(old.supersededNote.reason, '他说改签东航');
  const live = mem.list({ actor, scope: 'global' }).items.filter((f) => f.expiresAt == null || f.expiresAt > Date.now()).map((f) => f.factId);
  assert.deepEqual(live, [b.factId]);
  // 模型失败：如实返回失败，不动任何事实
  const bad = await reconcileStatement({ actor, text: '女儿改学小提琴了', env: {}, transport: async () => ({ ok: false, code: 'x' }) });
  assert.equal(bad.ok, false);
  assert.equal(mem.list({ actor, scope: 'global' }).items.some((f) => f.factId === b.factId && f.expiresAt == null), true);
});

test('记忆页「已过时」：列出被取代的旧事实与依据；「还是旧的对」撤回后重新生效；只撤 M1 判定的', () => {
  const actor = 'supersede-page';
  const mem = createMemoryStore();
  const a = mem.save(actor, { text: '我常去乐刻健身', scope: 'global', certainty: 'stated', source: 'x' }).fact;
  const c = mem.save(actor, { text: '我住在杭州', scope: 'global', certainty: 'stated', source: 'x' }).fact;
  assert.deepEqual(mem.supersedeByStatement(actor, [{ factId: a.factId, reason: '换了' }], { text: '乐刻关了，我改去超级猩猩', at: Date.now() - 10 }).superseded, [a.factId]);
  const listed = mem.listSuperseded(actor);
  assert.equal(listed.items.length, 1);
  assert.equal(listed.items[0].by.text, '乐刻关了，我改去超级猩猩');
  assert.equal(mem.restoreSuperseded(actor, c.factId).ok, false, '没被 M1 判定失效的不能撤');
  assert.equal(mem.restoreSuperseded('other', a.factId).ok, false, '别人的不能撤');
  assert.equal(mem.restoreSuperseded(actor, a.factId).ok, true);
  assert.equal(mem.listSuperseded(actor).items.length, 0);
  assert.ok(mem.list({ actor, scope: 'global' }).items.some((f) => f.factId === a.factId && f.expiresAt == null));
});
