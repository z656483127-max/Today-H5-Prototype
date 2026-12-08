// P2 记忆「已过时」取代上限（infoflow 呈现反馈 PF-04，agent-163 2026-12-09）：
// 原实现 parseOutdated 硬编码最多取代 3 条（"防模型一次清空"），实测用户说"我不喝美式了，改喝拿铁"时
// 真正生效的美式事实仍在、只取代了 3 条测试事实，回复却像全部翻篇。现改为默认不限、可用环境变量限量：
//   TOMORROW_MEMORY_OUTDATED_MAX  正整数 = 每轮最多取代条数；0/缺省/非法 = 不限。
// 安全性不变：只接受提示词清单里存在的编号、逐条去重；清单本身已限制为 replaceableFacts 的最近 40 条。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'outdated-limit-'));
process.env.STORE_DATA_DIR = dir;
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');
delete process.env.TOMORROW_MEMORY_OUTDATED_MAX;

const { parseOutdated, outdatedMaxOf, replaceableFacts } = await import('./memory/outdated.js');
const { parseMaintenance } = await import('./memory/maintenance.js');
const { reconcileStatement } = await import('./chat/admission.js');
const { createMemoryStore } = await import('./memory.js');

const factsOf = (n) => Array.from({ length: n }, (_, i) => ({ factId: 'F' + (i + 1), text: '旧说法' + (i + 1) }));
const allOutdated = (n) => ({ outdated: Array.from({ length: n }, (_, i) => ({ id: 'm' + (i + 1), reason: '依据' + (i + 1) })) });

test('默认不限：模型列出清单内 6 条，6 条全部接受（不再静默截断到 3）', () => {
  const facts = factsOf(6);
  const parsed = parseOutdated(allOutdated(6), facts);
  assert.equal(parsed.length, 6);
  assert.deepEqual(parsed.map((x) => x.factId), facts.map((x) => x.factId));
  assert.deepEqual(parsed.map((x) => x.reason), facts.map((_, i) => '依据' + (i + 1)));
});

test('可配：outdatedMaxOf 读环境变量；max 选项优先；0/非法=不限', () => {
  assert.equal(outdatedMaxOf({}), 0);
  assert.equal(outdatedMaxOf({ TOMORROW_MEMORY_OUTDATED_MAX: '2' }), 2);
  assert.equal(outdatedMaxOf({ TOMORROW_MEMORY_OUTDATED_MAX: '0' }), 0);
  assert.equal(outdatedMaxOf({ TOMORROW_MEMORY_OUTDATED_MAX: '-3' }), 0);
  assert.equal(outdatedMaxOf({ TOMORROW_MEMORY_OUTDATED_MAX: 'abc' }), 0);
  const facts = factsOf(5);
  assert.equal(parseOutdated(allOutdated(5), facts, { max: 2 }).length, 2);
  assert.equal(parseOutdated(allOutdated(5), facts, { max: 0 }).length, 5);
  assert.equal(parseOutdated(allOutdated(5), facts, { max: 10 }).length, 5);
});

test('安全边界不回退：清单外编号/重复/非字符串 reason 一律拒绝，limit 只截断不放大', () => {
  const facts = factsOf(3);
  const value = { outdated: [{ id: 'm1', reason: 'r1' }, { id: 'm1', reason: 'dup' }, { id: 'm9' }, { id: 'x1' }, { id: 'm3', reason: 42 }] };
  const parsed = parseOutdated(value, facts);
  assert.deepEqual(parsed, [{ factId: 'F1', reason: 'r1' }, { factId: 'F3', reason: '' }]);
  assert.deepEqual(parseOutdated(null, facts), []);
  assert.deepEqual(parseOutdated({ outdated: 'nope' }, facts), []);
});

test('合并维护调用同样使用可配上限（parseMaintenance → parseOutdated）', () => {
  const facts = factsOf(4);
  assert.equal(parseMaintenance(allOutdated(4), facts).outdated.length, 4);
  assert.equal(parseMaintenance(allOutdated(4), facts, { maxOutdated: 1 }).outdated.length, 1);
});

test('对账链：默认全部失效；显式限量时只失效前 N 条（旧事实保留、不删除）', async () => {
  const actorAll = 'outdated-all';
  const memAll = createMemoryStore();
  const savedAll = [1, 2, 3, 4].map((i) => memAll.save(actorAll, { text: '出差都坐国航' + i, scope: 'global', certainty: 'stated', source: 'test' }).fact);
  let calls = 0;
  const transport = async () => { calls++; return { ok: true, content: JSON.stringify(allOutdated(4)) }; };
  const all = await reconcileStatement({ actor: actorAll, text: '公司统一改签东航了，以后都坐东航', env: {}, transport });
  assert.equal(calls, 1);
  assert.equal(all.superseded.length, 4);
  assert.deepEqual(new Set(all.superseded), new Set(savedAll.map((f) => f.factId)));
  const rows = JSON.parse(fs.readFileSync(process.env.TOMORROW_MEMORY_PATH, 'utf8')).facts;
  for (const fact of savedAll) {
    const row = rows.find((f) => f.factId === fact.factId);
    assert.ok(row, '失效不删除');
    assert.ok(row.expiresAt <= Date.now());
  }

  const actorCap = 'outdated-cap';
  const memCap = createMemoryStore();
  const savedCap = [1, 2, 3, 4].map((i) => memCap.save(actorCap, { text: '出差都坐国航' + i, scope: 'global', certainty: 'stated', source: 'test' }).fact);
  const capped = await reconcileStatement({ actor: actorCap, text: '公司统一改签东航了，以后都坐东航', env: { TOMORROW_MEMORY_OUTDATED_MAX: '2' }, transport });
  assert.equal(capped.superseded.length, 2);
  const capIds = new Set(savedCap.map((f) => f.factId));
  for (const id of capped.superseded) assert.ok(capIds.has(id));
});

test('replaceableFacts 仍只挑本人、生效、全局、非禁忌/否认/推断的条目（上限语义未放松准入）', () => {
  const now = 1e12;
  const base = { factId: 'a', text: 'x', scope: 'global', certainty: 'stated' };
  const facts = [base, { ...base, factId: 'b', type: 'taboo' }, { ...base, factId: 'c', certainty: 'denied' },
    { ...base, factId: 'd', provenance: 'nightly_inference' }, { ...base, factId: 'e', subject: 'agent' },
    { ...base, factId: 'f', expiresAt: now - 1 }, { ...base, factId: 'g', scope: 'theme' }];
  assert.deepEqual(replaceableFacts(facts, now).map((f) => f.factId), ['a']);
});
