// 卡片连续（12-10，对齐 Today「大雪半月 第 3 天 → 第 4 天」）：同一主题前几天出过卡 → 今天这张写「第 N 天」；
// 断开超过 3 天重新算；只有今天更早的批不算；store.themeTrail 读口；写卡时作为「卡片连续：」素材；选题沿用主题名
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTckBundleStore } from './store/index.mjs';
import { seriesOf, seriesFact, writeTckCard, generateTckCards, factCheck } from '../tomorrow/generate/tckCard.js';
import { buildTopicPrompt, validateTopics } from '../tomorrow/judge/cardTopics.js';

const NOW = '2026-12-10 10:30 周四（Asia/Shanghai, UTC+08:00）';
const trail = [{ theme: '述职PPT', days: ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10'], lastDay: '2026-12-09', lastTitle: '述职 PPT 过半' }];

test('seriesOf：连续出现算第 N 天；空格标点不同也认；断开 >3 天重新开始；只有今天的不算', () => {
  assert.deepEqual(seriesOf({ theme: '述职 PPT' }, trail, '2026-12-10'), { since: '2026-12-07', day: 4, prevDay: '2026-12-09', prevTitle: '述职 PPT 过半' });
  assert.equal(seriesOf({ theme: '述职PPT' }, [{ theme: '述职PPT', days: ['2026-12-01', '2026-12-02'], lastDay: '2026-12-02', lastTitle: 'x' }], '2026-12-10'), null, '上次是 8 天前：不连');
  assert.equal(seriesOf({ theme: '述职PPT' }, [{ theme: '述职PPT', days: ['2026-12-10'], lastDay: '2026-12-10', lastTitle: 'x' }], '2026-12-10'), null, '同一天早批不算连续');
  assert.equal(seriesOf({ theme: '述职PPT' }, [{ theme: '述职PPT', days: ['2026-12-01', '2026-12-08', '2026-12-09'], lastDay: '2026-12-09', lastTitle: 'x' }], '2026-12-10').since, '2026-12-08', '中间断了 7 天：从 12-08 起算');
  assert.equal(seriesOf({ theme: '别的' }, trail, '2026-12-10'), null);
  assert.equal(seriesOf({}, trail, '2026-12-10'), null);
  // 主题名漂了（季度报告截止 → 交季度报告）但引用同一条素材：照样接上
  const drift = [{ theme: '季度报告截止', days: ['2026-12-09'], factIds: ['mem:f1'], lastDay: '2026-12-09', lastTitle: '王丽生日还有 8 天' }];
  assert.equal(seriesOf({ theme: '交季度报告', factIds: ['mem:f1'] }, drift, '2026-12-10').day, 2);
  assert.equal(seriesOf({ theme: '交季度报告', factIds: ['season:2026-12-10'] }, [{ ...drift[0], factIds: ['season:2026-12-09'] }], '2026-12-10'), null, '公共日历素材不算同一件事');
});

test('「卡片连续：」素材：写明从哪天起、今天第几天、上一张标题；其中的天数过事实核对', () => {
  const f = seriesFact(seriesOf({ theme: '述职PPT' }, trail, '2026-12-10'));
  assert.equal(f.text, '卡片连续：这件事从 12 月 7 日起就在卡片上，今天是第 4 天；上一张（12 月 9 日）标题「述职 PPT 过半」。');
  assert.deepEqual(factCheck('<span>第 4 天 · 述职 PPT</span>', { facts: [f], nowText: NOW }), []);
});

test('写卡：带连续的题目，模型拿到「卡片连续：」素材与第 N 天写法规则', async () => {
  let seen = null;
  const llm = { complete: async ({ messages }) => { seen = messages; return { ok: false, code: 'stub' }; } };
  const topic = { title: '述职 PPT', factIds: ['u1'], theme: '述职PPT', series: seriesOf({ theme: '述职PPT' }, trail, '2026-12-10') };
  await writeTckCard({ topic, facts: [{ id: 'u1', kind: 'conversation', text: '用户：问题部分今天写完了', occurredAt: '2026-12-10T01:00:00Z' }], id: 'c', nowText: NOW, llm, spec: 'v3', build: async () => ({ ok: true, hash: 'h', zip: Buffer.from('') }) });
  assert.match(seen[1].content, /卡片连续：这件事从 12 月 7 日起就在卡片上，今天是第 4 天/);
  assert.match(seen[0].content, /眉题写「第 N 天」/);
});

test('生成：选完题按主题接上前情（topic.series），没前情的不加', async () => {
  const selectTopics = async () => ({ basis: 'model', topics: [{ title: 'a', theme: '述职 PPT', factIds: ['u1'] }, { title: 'b', theme: '新事', factIds: ['u1'] }], gatedFacts: [{ id: 'u1', text: '用户：x' }] });
  const r = await generateTckCards({ facts: [], selectTopics, trail, today: '2026-12-10', nowText: NOW, llm: null, build: undefined });
  assert.equal(r.topics[0].series.day, 4);
  assert.equal(r.topics[1].series, undefined);
});

test('store.themeTrail：按主题列出近几天出现的日子和最近一张标题；隐藏的不算', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tcks-'));
  const now = { t: Date.parse('2026-12-08T01:00:00Z') };
  const s = createTckBundleStore({ dir, now: () => now.t, dailyLimit: null, dayKey: (ms) => new Date(ms + 8 * 3600e3).toISOString().slice(0, 10) });
  s.save({ hash: 'a'.repeat(64), zip: Buffer.from('z'), ownerId: 'own-1', title: 'PPT 第一张', batchId: 'b1', meta: { theme: '述职PPT', slot: 'morning' } });
  now.t = Date.parse('2026-12-09T01:00:00Z');
  s.save({ hash: 'b'.repeat(64), zip: Buffer.from('z'), ownerId: 'own-1', title: 'PPT 第二张', batchId: 'b2', meta: { theme: '述职PPT', slot: 'morning' } });
  s.save({ hash: 'c'.repeat(64), zip: Buffer.from('z'), ownerId: 'own-1', title: '不想看的', batchId: 'b2', meta: { theme: '别的', slot: 'morning' } });
  s.feedback({ ownerId: 'own-1', hash: 'c'.repeat(64), action: 'dismiss' });
  now.t = Date.parse('2026-12-10T01:00:00Z');
  const t = s.themeTrail({ ownerId: 'own-1' });
  assert.deepEqual(t.items, [{ theme: '述职PPT', days: ['2026-12-08', '2026-12-09'], factIds: [], lastDay: '2026-12-09', lastTitle: 'PPT 第二张' }]);
});

test('选题 prompt：最近提醒过的带主题，同一件事要求沿用主题名', () => {
  const p = buildTopicPrompt({ facts: [], feedItems: [], nowText: NOW, recent: [{ title: '述职 PPT 过半', dayKey: '2026-12-09', theme: '述职PPT' }] });
  assert.match(p[0].content, /theme 一字不差沿用那个主题名/);
  assert.match(p[1].content, /述职 PPT 过半（12-09 · 主题：述职PPT）/);
});

test('选题去重只管同一天：昨天出过的同一件事今天可以接着出（第 N 天），今天早上出过的不再出', () => {
  const facts = [{ id: 'mem:f1', kind: 'memory', text: '王丽生日 12 月 18 日' }];
  const raw = { topics: [{ title: '王丽生日还有 8 天', why: '日子近了', kind: 'commitment', factIds: ['mem:f1'], theme: '王丽生日' }] };
  const y = validateTopics(raw, { facts, feedItems: [], recent: [{ title: '王丽生日下周五', dayKey: '2026-12-09', factIds: ['mem:f1'] }], today: '2026-12-10' });
  assert.equal(y.topics?.length ?? y.length, 1, '昨天的不挡');
  const t = validateTopics(raw, { facts, feedItems: [], recent: [{ title: '王丽生日下周五', dayKey: '2026-12-10', factIds: ['mem:f1'] }], today: '2026-12-10' });
  assert.equal(t.topics?.length ?? t.length, 0, '今天更早出过的照旧挡');
});

test('C4：卡上「还空着/还没买」而素材没这么说 → 打回；他自己说过的放行', async () => {
  const { stateGuesses } = await import('../tomorrow/generate/tckCard.js');
  const code = `export default function Card(){ return <div><h3>{'12/18 王丽生日，礼物和当天安排都还空着'}</h3><span>{'没提'}</span></div>; }`;
  assert.deepEqual(stateGuesses(code, { facts: [{ id: 'mem:1', text: '用户：王丽喜欢郁金香' }] }), ['都还空着']);
  const said = `export default function Card(){ return <h3>{'礼物还没买'}</h3>; }`;
  assert.deepEqual(stateGuesses(said, { facts: [{ id: 'conv:1', text: '用户：礼物还没买，你帮我想想' }] }), []);
  assert.deepEqual(stateGuesses(said, { facts: [{ id: 'conv:2', text: '助手：礼物还没买的话可以送花' }] }), ['还没买'], '助手说的不算他的事实');
  assert.deepEqual(stateGuesses(`export default function Card(){ return <h3>{'报销抬头还没定'}</h3>; }`, { facts: [] }), [], '「还没定」不在此列（常是他自己在问）');
  assert.deepEqual(stateGuesses(`export default function Card(){ return <p>{'只记到老师是谁，曲目还没记到'}</p>; }`, { facts: [] }), []);
});

test('连续卡：标题（manifest name）里写「第 N 天」打回；眉题里写不管', async () => {
  const src = fs.readFileSync(new URL('../tomorrow/generate/tckCard.js', import.meta.url), 'utf8');
  const re = /const dayInTitle = (\/.*\/)\.test\(code\);/.exec(src);
  assert.ok(re, '有标题检查');
  const rx = new Function('return ' + re[1])();
  assert.equal(rx.test("defineManifest({ type: 'feed', name: '第 2 天 · 季度报告', slots })"), true);
  assert.equal(rx.test("defineManifest({ name: '报告后天交' }); <span>{'第 2 天 · 季度报告'}</span>"), false);
});

test('反馈学习层第一步：口味画像（按 kind/shape 统计点开·有用·办完 vs 划掉·看了不理），样本够才进选题提示；没数据提示不变', async () => {
  const { tasteText } = await import('../tomorrow/judge/cardTopics.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taste-'));
  const now = { t: Date.parse('2026-12-10T02:00:00Z') };
  const s = createTckBundleStore({ dir, now: () => now.t, dailyLimit: null });
  const H = (c, i) => (c + String(i).padStart(2, '0')).padEnd(64, 'x').slice(0, 64);
  for (let i = 0; i < 4; i++) { s.save({ hash: H('a', i), zip: Buffer.from('z'), ownerId: 'o1', title: '答应' + i, batchId: 'b', meta: { kind: 'commitment', shape: 'magnitude' } }); s.feedback({ ownerId: 'o1', hash: H('a', i), action: i < 3 ? 'useful' : 'opened' }); }
  for (let i = 0; i < 4; i++) { s.save({ hash: H('b', i), zip: Buffer.from('z'), ownerId: 'o1', title: '琢磨' + i, batchId: 'b', meta: { kind: 'thinking', shape: 'framework' } }); s.feedback({ ownerId: 'o1', hash: H('b', i), action: 'dismiss' }); }
  s.save({ hash: H('c', 0), zip: Buffer.from('z'), ownerId: 'o1', title: '只一张', batchId: 'b', meta: { kind: 'changed' } }); s.feedback({ ownerId: 'o1', hash: H('c', 0), action: 'useful' });
  const t = s.tasteProfile({ ownerId: 'o1' });
  assert.deepEqual(t.kinds.map((k) => k.value), ['commitment', 'thinking'], '只 1 张的不下结论');
  const text = tasteText(t);
  assert.match(text, /常点开\/觉得有用的：答应过的事/); assert.match(text, /常划掉或看了不理的：在琢磨的事/);
  assert.match(text, /反应好的版式：数量\/倒计时/);
  const p = buildTopicPrompt({ facts: [], feedItems: [], tastes: t })[1].content;
  assert.match(p, /## 他对卡片的口味/);
  assert.doesNotMatch(buildTopicPrompt({ facts: [], feedItems: [] })[1].content, /口味/, '没数据提示不变');
});
