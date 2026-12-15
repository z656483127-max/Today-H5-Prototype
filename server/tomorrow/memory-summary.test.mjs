// M3 画像「我对你的了解」（cc 2026-12-08）：只依据清单内事实、每段要有依据；依据被删/改 → 整份不展示；新增事实 → 照常展示但标 behind。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'summary-'));
process.env.STORE_DATA_DIR = dir;
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');

const { summarySources, summaryPrompt, parseSummary, summaryText, stripSummaryCitations } = await import('./memory/summary.js');
const { createMemoryStore } = await import('./memory.js');
const { readSummary, refreshSummary, ensureSummary, summaryJob } = await import('./memory/summaryService.js');

test('进画像的范围：本人、生效、已说明/已确认的普通事实', () => {
  const now = 1e12;
  const b = { factId: 'a', text: 'x', certainty: 'stated' };
  const got = summarySources([b, { ...b, factId: 'b', type: 'taboo' }, { ...b, factId: 'c', certainty: 'denied' }, { ...b, factId: 'd', provenance: 'nightly_inference' },
    { ...b, factId: 'e', subject: 'agent' }, { ...b, factId: 'f', expiresAt: now - 1 }, { ...b, factId: 'g', certainty: 'confirmed' }], now);
  assert.deepEqual(got.map((f) => f.factId), ['a', 'g']);
});

test('解析：没依据/依据不在清单的段落丢掉；编号换成事实 id；最多 6 段', () => {
  const facts = [{ factId: 'A' }, { factId: 'B' }];
  assert.deepEqual(parseSummary({ sections: [
    { title: '饮食', text: '你对虾过敏。', basis: ['m1', 'm1', 'm9'] },
    { title: '编的', text: '你性格内向。', basis: [] },
    { title: '外来', text: '你喜欢猫。', basis: ['m7'] },
    { text: '你住杭州。', basis: ['m2'] },
  ] }, facts), [{ title: '饮食', text: '你对虾过敏。', basis: ['A'] }, { title: '', text: '你住杭州。', basis: ['B'] }]);
  assert.deepEqual(parseSummary(null, facts), []);
  assert.equal(parseSummary({ sections: Array.from({ length: 9 }, () => ({ text: 't', basis: ['m1'] })) }, facts).length, 6);
  assert.match(summaryPrompt([{ text: '我对虾过敏' }])[1].content, /m1：我对虾过敏/);
});

test('写画像 → 新的；再加事实 → 照常展示、behind=1；删掉一条依据 → 整份不展示（stale）；模型失败如实返回、不写', async () => {
  const actor = 'summary-owner';
  const mem = createMemoryStore();
  assert.equal(readSummary(actor).state, 'empty');
  const a = mem.save(actor, { text: '我对虾过敏', scope: 'global', certainty: 'stated', source: 'x' }).fact;
  const b = mem.save(actor, { text: '我住在杭州西湖区', scope: 'global', certainty: 'stated', source: 'x' }).fact;
  assert.equal(readSummary(actor).state, 'none');
  const transport = async () => ({ ok: true, content: JSON.stringify({ sections: [
    { title: '饮食', text: '你对虾过敏。', basis: ['m1'] }, { title: '生活', text: '你住在杭州西湖区。', basis: ['m2'] }] }) });
  const w = await refreshSummary(actor, { transport });
  assert.equal(w.ok, true);
  const r = readSummary(actor);
  assert.equal(r.state, 'fresh'); assert.equal(r.behind, 0);
  assert.match(r.text, /虾过敏/); assert.equal(r.sections.length, 2);
  mem.save(actor, { text: '我女儿在学钢琴', scope: 'global', certainty: 'stated', source: 'x' });
  assert.equal(readSummary(actor).behind, 1, '新事实：画像仍有效，只是落后一条');
  assert.equal(mem.remove(actor, a.factId, a.version).ok, true);
  const s = readSummary(actor);
  assert.equal(s.state, 'stale'); assert.equal(s.text, undefined, '删掉的事不能还挂在画像里');
  const bad = await refreshSummary(actor, { transport: async () => ({ ok: true, content: JSON.stringify({ sections: [{ text: '你性格内向', basis: [] }] }) }) });
  assert.equal(bad.ok, false); assert.equal(bad.code, 'empty_summary');
  assert.equal(readSummary(actor).state, 'stale');
  void b;
});

test('记忆页读：过期就后台重写一次（同一人只跑一个），重写后变新的；关开关不调模型', async () => {
  const actor = 'summary-page';
  const mem = createMemoryStore();
  mem.save(actor, { text: '我每天早上跑步五公里', scope: 'global', certainty: 'stated', source: 'x' });
  let calls = 0;
  const off = ensureSummary(actor, { env: { TOMORROW_MEMORY_SUMMARY: '0' }, transport: async () => { calls++; } });
  assert.equal(off.updating, undefined); assert.equal(calls, 0);
  const transport = async () => { calls++; return { ok: true, content: JSON.stringify({ sections: [{ title: '习惯', text: '你每天早上跑五公里。', basis: ['m1'] }] }) }; };
  const first = ensureSummary(actor, { env: {}, transport });
  const again = ensureSummary(actor, { env: {}, transport });
  assert.equal(first.updating, true); assert.equal(again.updating, true);
  await summaryJob(actor);
  assert.equal(calls, 1, '同一人同时只重写一次');
  const r = ensureSummary(actor, { env: {}, transport });
  assert.equal(r.state, 'fresh'); assert.equal(r.updating, undefined);
  assert.match(r.text, /跑五公里/);
});

test('重写失败后 10 分钟内不再试、也不标 updating（页面不会一直显示「正在重写」）', async () => {
  const actor = 'summary-backoff';
  createMemoryStore().save(actor, { text: '我在学日语', scope: 'global', certainty: 'stated', source: 'x' });
  let calls = 0;
  const transport = async () => { calls++; return { ok: false, code: 'down' }; };
  assert.equal(ensureSummary(actor, { env: {}, transport }).updating, true);
  await summaryJob(actor);
  const r = ensureSummary(actor, { env: {}, transport });
  assert.equal(r.updating, undefined); assert.equal(r.state, 'none'); assert.equal(calls, 1);
});

test('R7.2 QA：画像正文不得泄露内部记忆编号（单个/多个 m 引用都要剔除；basis 仍保留）', () => {
  const facts = [{ factId: 'fa' }, { factId: 'fb' }, { factId: 'fc' }];
  const sections = parseSummary({ sections: [
    { title: '生活', text: '你叫周远，做产品经理（m16）。你养了豆包和豆丁（m1、m3，m2）。', basis: ['m16', 'm1'] },
  ] }, facts);
  assert.equal(sections[0].text, '你叫周远，做产品经理。你养了豆包和豆丁。');
  assert.deepEqual(sections[0].basis, ['fa']);
  assert.ok(!/（m\d|\(m\d/.test(summaryText(sections)));
  // 历史已存摘要里的旧编号也可能被读出：summaryText 在出口再兜底一次。
  assert.equal(summaryText([{ title: '工作', text: '你在准备评审（m14、m15）。' }]), '工作：你在准备评审。');
  // 正常的括号内容不误删
  assert.equal(stripSummaryCitations('你说周五（12月18日）要交。'), '你说周五（12月18日）要交。');
});
