// 记忆整理（cc 2026-12-10）：同一件事记成好几条 → 合并成信息最全的一条（失效不删除、可撤回）；
// 他让助手做的一次性的事（做 PPT / 要个页面 / 调研需求 / 任务做完了）不进记忆
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMemoryStore } from './memory.js';
import { splitForCommit, ONE_OFF_REQUEST } from './memory/autoCommit.js';

const mk = () => { let t = Date.parse('2026-12-10T02:00:00Z'); const s = createMemoryStore({ filePath: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mmerge-')), 'memory.json'), now: () => (t += 1000), fts: false }); return s; };
const live = (s, a) => (s.list({ actor: a, scope: 'global' }).items || []).map((f) => f.text);

test('同一件事的几条合并成信息最全的一条；不相干的不动；别人的不动', () => {
  const s = mk(); const a = 'own-1';
  for (const t of ['用户计划带爸妈去杭州泡温泉', '用户计划冬天带父母去杭州泡温泉', '用户计划2026年12月带爸妈去杭州泡温泉', '我对花生过敏', '用户的老婆叫王丽']) s.save(a, { text: t, scope: 'global', certainty: 'stated' });
  s.save('own-2', { text: '用户计划带爸妈去杭州泡温泉', scope: 'global', certainty: 'stated' });
  const r = s.mergeDuplicates(a);
  assert.ok(r.merged.length >= 1);
  const left = live(s, a);
  assert.ok(left.includes('我对花生过敏') && left.includes('用户的老婆叫王丽'), '不相干的不动');
  assert.ok(left.includes('用户计划2026年12月带爸妈去杭州泡温泉'), '留信息最全的');
  assert.ok(!left.includes('用户计划带爸妈去杭州泡温泉'));
  assert.equal(live(s, 'own-2').length, 1, '别人的不动');
  const sup = s.listSuperseded(a).items;
  assert.ok(sup.length >= 1 && /是同一件事，合并成一条/.test(sup[0].by.reason), '记忆页「已过时」看得到为什么');
  const back = s.restoreSuperseded(a, sup[0].factId);
  assert.equal(back.ok, true, '「还是旧的对」能撤回');
});

test('他亲手改过的条目不会被合并掉', () => {
  const s = mk(); const a = 'own-1';
  const x = s.save(a, { text: '用户计划带爸妈去杭州泡温泉', scope: 'global', certainty: 'stated' }).fact;
  const ed = s.insertIntoMemory({ actor: a, factId: x.factId, text: '，住两晚', version: x.version });
  assert.equal(ed.ok, true, '他改了一笔（version 2）');
  s.save(a, { text: '用户计划带爸妈去杭州泡温泉住两晚的那个酒店还没定下来', scope: 'global', certainty: 'stated' });
  s.mergeDuplicates(a);
  const left = live(s, a);
  assert.ok(left.includes('用户计划带爸妈去杭州泡温泉，住两晚'), '改过的留着（被合并的只能是没改过的那条）');
});

test('一次性的请求/任务进度不进记忆（直写和待确认都不进）；关于他的事实照常', () => {
  for (const t of ['用户需要做一份约5页的季度报告PPT', '用户想要一个对比温泉和滑雪的可视化页面', '用户对杭州亲子游景点有调研需求', '用户已完成报销任务', '用户让我帮他整理会议纪要']) assert.ok(ONE_OFF_REQUEST.test(t), t);
  for (const t of ['用户是产品经理', '用户需要每天吃降压药', '用户想学钢琴', '用户的女儿下个月考钢琴八级']) assert.ok(!ONE_OFF_REQUEST.test(t), t);
  const { commit, pending } = splitForCommit([
    { text: '用户需要做一份约5页的季度报告PPT', certainty: 'stated', type: 'fact', subject: 'self' },
    { text: '用户是产品经理', certainty: 'stated', type: 'fact', subject: 'self' },
  ], '帮我做份 PPT，我是产品经理');
  assert.deepEqual([...commit, ...pending].map((f) => f.text), ['用户是产品经理']);
});

test('接线：自动记忆写完就整理一次（可用 TOMORROW_MEMORY_MERGE=0 关）', () => {
  const src = fs.readFileSync(new URL('./chat/admission.js', import.meta.url), 'utf8');
  assert.match(src, /TOMORROW_MEMORY_MERGE !== '0'\) \{ try \{ createMemoryStore\(\)\.mergeDuplicates\(actor, \{ oneOff: ONE_OFF_REQUEST \}\)/);
});

test('早先误记的一次性请求：整理时一并失效（可撤回），关于他的事实不动', () => {
  const s = mk(); const a = 'own-1';
  for (const t of ['用户需要做一份约5页的季度报告PPT', '用户已完成报销任务', '用户是产品经理']) s.save(a, { text: t, scope: 'global', certainty: 'stated' });
  s.mergeDuplicates(a, { oneOff: ONE_OFF_REQUEST });
  assert.deepEqual(live(s, a), ['用户是产品经理']);
  assert.ok(s.listSuperseded(a).items.some((x) => /一次性的事/.test(x.by.reason)));
});

test('第二层（模型判）：规则挑出「有点像」的几对；判同一件事 → 合并（可撤回）；判不是 → 记下不再问', async () => {
  const { mergeCandidates, parseMerge, MERGE_TASK } = await import('./memory/mergeCandidates.js');
  const { maintenancePrompt, parseMaintenance } = await import('./memory/maintenance.js');
  const s = mk(); const a = 'own-1';
  for (const t of ['用户计划2026年12月带老人去杭州泡温泉', '用户计划冬天带父母去杭州泡温泉', '用户在网易做产品经理', '我对花生过敏']) s.save(a, { text: t, scope: 'global', certainty: 'stated' });
  const facts = () => s.list({ actor: a, scope: 'global' }).items;
  const pairs = mergeCandidates(facts());
  assert.equal(pairs.length, 1, '只有温泉那对像');
  assert.match(pairs[0].a.text + pairs[0].b.text, /带老人[\s\S]*带父母|带父母[\s\S]*带老人/);
  const p = maintenancePrompt({ mergePairs: pairs });
  assert.match(p[0].content, /「合并」/); assert.match(p[1].content, /p1：a「/);
  // 模型判：不是同一件事 → 记 notSameAs，下次不再挑
  s.mergeChosen(a, parseMerge({ merge: [{ id: 'p1', same: false }] }, pairs));
  assert.equal(mergeCandidates(facts()).length, 0, '判过「不是」的不再问');
  // 换一份：判同一件事 → 合并
  const s2 = mk();
  for (const t of ['用户计划2026年12月带老人去杭州泡温泉', '用户计划冬天带父母去杭州泡温泉']) s2.save(a, { text: t, scope: 'global', certainty: 'stated' });
  const pr = mergeCandidates(s2.list({ actor: a, scope: 'global' }).items);
  const dec = parseMaintenance({ merge: [{ id: 'p1', same: true, keep: 'a' }] }, [], { mergePairs: pr }).merge;
  assert.equal(s2.mergeChosen(a, dec).merged.length, 1);
  assert.equal(s2.list({ actor: a, scope: 'global' }).items.length, 1);
  assert.equal(parseMerge({ merge: [{ id: 'p9', same: true, keep: 'a' }, { id: 'p1', same: true, keep: 'c' }] }, pr).length, 0, '不认没给的对、keep 只能 a/b');
  assert.match(MERGE_TASK, /拿不准就 false/);
});
