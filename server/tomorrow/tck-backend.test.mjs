// TCK 今日卡生成主流程（任务 ⑩）：分类刀 / 应用服务（接 DSH 的三源与卡包存储）/ 事实核对。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classifyFacts, generateTodayTckCards } from './application/tckCards.js';
import { factCheck } from './generate/tckCard.js';
import { createTckBundleStore } from '../tck/store/index.mjs';

const H = (c) => c.repeat(64);
const NOW = Date.parse('2026-12-06T03:00:00Z');
const store = () => createTckBundleStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'tck-app-')), dailyLimit: 5, now: () => NOW });
const cardsOf = (...hs) => async (input) => ({ topicBasis: 'model', topics: hs.map((h) => ({ title: h })), input,
  cards: hs.map((h) => ({ ok: true, hash: H(h), zip: Buffer.from('zip-' + h), basis: 'model', manifest: { id: 'card.' + h, name: '卡' + h }, topic: { title: '卡' + h, why: '原因' + h, kind: 'unresolved', taskId: h === 'a' ? 't9' : undefined } })) });
const collect = (facts) => async () => ({ facts, sourceRuns: [{ name: 'conversation', ok: true, count: facts.length, ms: 1 }] });
const fact = (id, kind, text, at, meta = {}) => ({ id, source: kind === 'task' ? 'task' : kind === 'memory' ? 'memory' : 'conversation', kind, text, occurredAt: at, meta });

test('分类刀：对话加角色前缀、助手短摘、去 14 天前、去已完成任务、新→旧排序', () => {
  const out = classifyFacts([
    fact('conv:main:1', 'qa', '发票抬头写全称吗', '2026-12-03T02:00:00Z', { role: 'user' }),
    fact('conv:main:2', 'qa', '答'.repeat(500), '2026-12-03T02:01:00Z', { role: 'assistant' }),
    fact('conv:main:0', 'qa', '很久以前', '2026-10-01T00:00:00Z', { role: 'user' }),
    fact('task:1', 'task', '季度PPT', '2026-09-01T00:00:00Z', { status: 'open' }),
    fact('task:2', 'task', '已完成的事', '2026-12-05T00:00:00Z', { status: 'done' }),
    fact('mem:1', 'memory', '喜欢早上开会', '2026-12-05T00:00:00Z'),
    { id: 'bad', text: '' },
  ], { now: NOW });
  assert.deepEqual(out.map((f) => f.id), ['mem:1', 'conv:main:2', 'conv:main:1', 'task:1']);
  assert.equal(out.find((f) => f.id === 'conv:main:1').text, '用户：发票抬头写全称吗');
  const reply = out.find((f) => f.id === 'conv:main:2');
  assert.equal(reply.kind, 'qa_reply'); assert.ok(reply.text.startsWith('助手：') && reply.text.length < 200);
  assert.equal(out.find((f) => f.id === 'task:1').text, '任务：季度PPT', '任务不按时间淘汰');
});

test('应用服务：生成多张同批次入库；今天页只看最新一批；归属人隔离；无素材/无题 422；超限 429 且不调模型', async () => {
  const s = store();
  const facts = [fact('conv:main:1', 'qa', '发票抬头', '2026-12-05T02:00:00Z', { role: 'user' })];
  let seenInput;
  const first = await generateTodayTckCards('u1', { store: s, collectFacts: collect(facts), ports: {}, now: NOW,
    generateCards: async (input) => { seenInput = input; return cardsOf('a', 'b')(input); } });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.items.length, 2);
  assert.equal(first.body.items[0].meta.taskId, 't9');
  assert.equal(seenInput.facts[0].text, '用户：发票抬头');
  assert.equal(typeof seenInput.dispatchFor, 'function');
  assert.match(seenInput.idFor({}, 0), /^card\.tck\.2026-12-06\.0$/);
  const second = await generateTodayTckCards('u1', { store: s, collectFacts: collect(facts), ports: {}, now: NOW, generateCards: cardsOf('c') });
  assert.equal(second.status, 200);
  assert.deepEqual(s.list({ ownerId: 'u1' }).items.map((i) => i.hash), [H('c')], '今天页只展示最新一批');
  assert.equal(s.list({ ownerId: 'u1' }).items[0].meta.why, '原因c');
  assert.equal(s.get({ hash: H('a'), ownerId: 'u2' }).status, 403);
  assert.equal((await generateTodayTckCards('u1', { store: s, collectFacts: collect([]), ports: {}, now: NOW, generateCards: cardsOf('x'), buildStarter: async () => ({ ok: false, stage: 'build', errors: ['x'] }) })).body.code, 'tck.no_facts');
  const noTopic = await generateTodayTckCards('u1', { store: s, collectFacts: collect(facts), ports: {}, now: NOW, generateCards: async () => ({ topicBasis: 'model', topics: [], cards: [] }) });
  assert.equal(noTopic.status, 422); assert.equal(noTopic.body.code, 'tck.no_topic');
  // 已用 3 张；上限 5：再生成 2 张到 5，之后 429 且不调模型
  assert.equal((await generateTodayTckCards('u1', { store: s, collectFacts: collect(facts), ports: {}, now: NOW, generateCards: cardsOf('d', 'e') })).status, 200);
  const over = await generateTodayTckCards('u1', { store: s, collectFacts: collect(facts), ports: {}, now: NOW, generateCards: async () => { throw new Error('超限不应调模型'); } });
  assert.equal(over.status, 429); assert.equal(over.body.code, 'tck.daily_limit');
});

test('应用服务：同一人并发生成 → 第二个 409；结束后可再生成', async () => {
  const s = store(); let release;
  const gate = new Promise((r) => { release = r; });
  const facts = [fact('conv:main:1', 'qa', '发票', '2026-12-05T02:00:00Z', { role: 'user' })];
  const p1 = generateTodayTckCards('u1', { store: s, collectFacts: collect(facts), ports: {}, now: NOW, generateCards: async (i) => { await gate; return cardsOf('a')(i); } });
  const p2 = await generateTodayTckCards('u1', { store: s, collectFacts: collect(facts), ports: {}, now: NOW, generateCards: cardsOf('b') });
  assert.equal(p2.status, 409);
  release(); assert.equal((await p1).status, 200);
  assert.equal((await generateTodayTckCards('u1', { store: s, collectFacts: collect(facts), ports: {}, now: NOW, generateCards: cardsOf('b') })).status, 200);
});

test('事实核对：素材里没有的数字被拦，日期时间可由素材时间推出，样式与版本号不算', () => {
  const facts = [{ text: '周五之前我得把季度复盘PPT发给老板', occurredAt: '2026-12-04T21:40:00' }, { text: '任务截止 2026-12-11' }];
  assert.deepEqual(factCheck('const P=[["12/4","说还差"],["12/11 21:40","截止"]]; <p>今天周日</p>', { facts, nowText: '2026-12-06 周日' }), []);
  assert.deepEqual(factCheck('<p>预算 3500 元，12/25 前</p>', { facts }).sort(), ['25', '3500']);
  assert.deepEqual(factCheck('<div className="text-[13px] p-4">x</div>; defineManifest({version:"0.1.0"})', { facts }), []);
});

test('判断硬闸：禁忌 / 判断层屏蔽 / 卡片反馈回避的素材不进选题，也不进写卡（含规则兜底路径）', async () => {
  const { gateInputs, selectCardTopics } = await import('./judge/cardTopics.js');
  const { generateTckCards } = await import('./generate/tckCard.js');
  const facts = [
    fact('conv:main:1', 'qa', '用户：体检报告出来了血糖偏高', '2026-12-05T01:00:00Z'),
    fact('conv:main:2', 'qa', '用户：发票抬头写全称吗', '2026-12-05T02:00:00Z'),
    fact('conv:main:3', 'qa', '用户：周五交季度PPT', '2026-12-05T03:00:00Z'),
    { ...fact('task:t1', 'task', '任务：给老王回电话', '2026-12-05T03:00:00Z'), ref: { taskId: 't1' } },
  ];
  const feedItems = [{ id: 't1', title: '给老王回电话', decision: 'give_now', suppressed: true }];
  const g = gateInputs({ facts, feedItems, taboos: ['体检'], avoid: [{ title: '发票', action: 'done', factIds: ['conv:main:2'] }] });
  assert.deepEqual(g.facts.map((f) => f.id), ['conv:main:3']);
  assert.equal(g.feedItems.length, 0);
  // 模型被禁用 → 规则兜底；写卡只能拿到过闸素材
  const sel = await selectCardTopics({ facts, feedItems: [{ id: 't9', title: '季度PPT', decision: 'give_now' }], taboos: ['体检'], avoid: [{ factIds: ['conv:main:2'] }], llm: { complete: async () => ({ ok: false, code: 'x' }) } });
  assert.equal(sel.basis, 'rule');
  assert.deepEqual(sel.gatedFacts.map((f) => f.id), ['conv:main:3', 'task:t1']);
  let written;
  await generateTckCards({ facts, feedItems: [], taboos: ['体检'], avoid: [{ factIds: ['conv:main:2'] }],
    selectTopics: async (i) => ({ ...(await selectCardTopics({ ...i, llm: { complete: async () => ({ content: JSON.stringify({ topics: [{ title: '季度PPT周五交', factIds: ['conv:main:3'] }] }) }) } })) }),
    llm: { complete: async (a) => { written = JSON.stringify(a.messages); return { ok: false, code: 'stop' }; } } });
  assert.ok(written.includes('conv:main:3') && !written.includes('血糖') && !written.includes('conv:main:2') && !written.includes('conv:main:1'), '写卡 prompt 不含被挡素材（示例卡里的"发票"不算）');
});

test('应用服务：把今日 feed、禁忌、反馈回避交给判断层，并写运行留痕（不含素材原文）', async () => {
  const s = store();
  s.save({ hash: H('z'), zip: Buffer.from('z'), ownerId: 'u1', title: '旧卡', batchId: 'old', meta: { factIds: ['conv:main:9'] } });
  s.feedback({ hash: H('z'), ownerId: 'u1', action: 'dismiss' });
  let seen;
  const r = await generateTodayTckCards('u1', { store: s, ports: {}, now: NOW,
    collectFacts: collect([fact('conv:main:1', 'qa', '发票', '2026-12-05T02:00:00Z', { role: 'user' })]),
    feed: async () => ({ status: 200, body: { items: [{ id: 't1', title: 'x', decision: 'skip' }] } }),
    taboos: async () => [{ text: '体检' }],
    generateCards: async (input) => { seen = input; return cardsOf('a')(input); } });
  assert.equal(r.status, 200);
  assert.deepEqual(seen.taboos, ['体检']);
  assert.equal(seen.feedItems[0].id, 't1');
  assert.deepEqual(seen.avoid.map((a) => [a.title, a.action]), [['旧卡', 'dismiss']]);
  const runs = s.runs({ ownerId: 'u1' }).items;
  assert.equal(runs.length, 1);
  assert.equal(runs[0].topicBasis, 'model'); assert.deepEqual(runs[0].gate, { feedItems: 1, taboos: 1, avoid: 1, pins: 0 });
  assert.ok(!JSON.stringify(runs).includes('发票'), '留痕不含素材原文');
});

test('删除我的数据：清本人卡片记录/反馈/留痕与无人引用的包，保留他人共享包', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tck-purge-'));
  const s = createTckBundleStore({ dir, now: () => NOW });
  s.save({ hash: H('p'), zip: Buffer.from('p'), ownerId: 'u1' });
  s.save({ hash: H('q'), zip: Buffer.from('q'), ownerId: 'u1' });
  s.save({ hash: H('q'), zip: Buffer.from('q'), ownerId: 'u2' });
  s.logRun({ ownerId: 'u1', run: { jobId: 'x' } });
  const { purgeAdditionalDomains } = await import('./application/ownerPurge.js');
  const result = purgeAdditionalDomains('u1', { STORE_DATA_DIR: path.dirname(dir) + '/' + path.basename(dir) + '-root' });
  assert.ok(result.some((d) => d.name === 'tck'), 'purge 清单包含 tck 域');
  assert.equal(s.purgeOwner({ ownerId: 'u1' }).removed, 2);
  assert.equal(fs.existsSync(path.join(dir, 'bundles', H('p') + '.tckb')), false);
  assert.equal(fs.existsSync(path.join(dir, 'bundles', H('q') + '.tckb')), true, '他人仍引用的包保留');
  assert.equal(s.runs({ ownerId: 'u1' }).items.length, 0);
  assert.equal(s.get({ hash: H('q'), ownerId: 'u2' }).ok, true);
});

test('禁忌也交给模型做语义回避，且模型换说法命中禁忌字面的题目被复核丢弃', async () => {
  const { selectCardTopics, buildTopicPrompt } = await import('./judge/cardTopics.js');
  const facts = [fact('conv:main:1', 'qa', '用户：最近总是睡不好', '2026-12-05T01:00:00Z'), fact('conv:main:2', 'qa', '用户：周五交PPT', '2026-12-05T02:00:00Z')];
  const prompt = JSON.stringify(buildTopicPrompt({ facts, feedItems: [], taboos: ['失眠'] }));
  assert.match(prompt, /不想被提起的话题[\s\S]*失眠/);
  let sent;
  const r = await selectCardTopics({ facts, taboos: ['失眠'], llm: { complete: async (a) => { sent = a; return { content: JSON.stringify({ topics: [
    { title: '失眠反复出现', factIds: ['conv:main:1'] }, { title: 'PPT周五交', factIds: ['conv:main:2'] }] }) }; } } });
  assert.match(JSON.stringify(sent.messages), /失眠/);
  assert.deepEqual(r.topics.map((t) => t.title), ['PPT周五交']);
  assert.ok(r.dropped.some((d) => d.reason === 'taboo'));
});

// ---- 对照 Today 补齐（2026-12-06）：找回 / 曝光与简报暂停 / 早晚两批 / 冷启动 / 常驻主题 / 点击隐式反馈 ----
import { slotOf } from './application/tckCards.js';
import { buildTopicPrompt } from './judge/cardTopics.js';

test('store：已隐藏可找回（restore）；opened 不覆盖显式反馈；list 返回 hidden/updatedAt/slot', () => {
  const s = store();
  s.save({ hash: H('a'), zip: Buffer.from('a'), ownerId: 'u1', title: 'A', batchId: 'b1', meta: { slot: 'morning' } });
  s.save({ hash: H('b'), zip: Buffer.from('b'), ownerId: 'u1', title: 'B', batchId: 'b1', meta: { slot: 'morning' } });
  s.feedback({ hash: H('a'), ownerId: 'u1', action: 'dismiss' });
  let l = s.list({ ownerId: 'u1' });
  assert.deepEqual(l.items.map((i) => i.title), ['B']);
  assert.deepEqual(l.hidden.map((i) => [i.title, i.action]), [['A', 'dismiss']]);
  assert.equal(l.slot, 'morning'); assert.ok(l.updatedAt);
  assert.equal(s.recentFeedback({ ownerId: 'u1' }).items.length, 1);
  assert.equal(s.feedback({ hash: H('a'), ownerId: 'u1', action: 'restore' }).ok, true);
  l = s.list({ ownerId: 'u1' });
  assert.equal(l.items.length, 2); assert.equal(l.hidden.length, 0);
  assert.equal(s.recentFeedback({ ownerId: 'u1' }).items.length, 0, '找回后选题不再回避');
  s.feedback({ hash: H('b'), ownerId: 'u1', action: 'done' });
  s.feedback({ hash: H('b'), ownerId: 'u1', action: 'opened' });
  assert.equal(s.list({ ownerId: 'u1' }).hidden[0].action, 'done', 'opened 不覆盖显式反馈');
  assert.equal(s.feedback({ hash: H('a'), ownerId: 'u2', action: 'restore' }).status, 403);
});

test('store：曝光上报 + 简报暂停（只对已上报过曝光的人生效；连续 3 个有卡日无任何互动 → paused）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tck-pause-'));
  let t = Date.parse('2026-12-01T03:00:00Z');
  const s = createTckBundleStore({ dir, now: () => t });
  const day = (d, c) => { t = Date.parse(`2026-12-0${d}T03:00:00Z`); s.save({ hash: H(c), zip: Buffer.from(c), ownerId: 'u1', title: c, batchId: 'b' + d }); };
  day(1, 'a'); day(2, 'b'); day(3, 'c'); day(4, 'd');
  t = Date.parse('2026-12-05T03:00:00Z');
  assert.equal(s.engagement({ ownerId: 'u1' }).paused, false, '前端未上报曝光：不误判暂停');
  t = Date.parse('2026-12-01T04:00:00Z');
  assert.equal(s.markSeen({ ownerId: 'u1', hashes: [H('a'), 'bad', H('z')] }).marked, 1);
  assert.equal(s.markSeen({ ownerId: 'u2', hashes: [H('a')] }).marked, 0, '他人不能标记');
  t = Date.parse('2026-12-05T03:00:00Z');
  const e = s.engagement({ ownerId: 'u1' });
  assert.equal(e.tracked, true); assert.equal(e.idleDays, 3); assert.equal(e.paused, true);
  t = Date.parse('2026-12-04T05:00:00Z'); s.feedback({ hash: H('d'), ownerId: 'u1', action: 'opened' });
  t = Date.parse('2026-12-05T03:00:00Z');
  assert.equal(s.engagement({ ownerId: 'u1' }).paused, false, '有点击即恢复');
});

test('应用服务：auto 生成遇暂停 → 423 不调模型不计次；手动生成不受限', async () => {
  const s = store();
  const paused = { ...s, engagement: () => ({ ok: true, paused: true, idleDays: 3 }) };
  const r = await generateTodayTckCards('u1', { store: paused, auto: true, ports: {}, now: NOW, collectFacts: async () => { throw new Error('暂停不应采集'); } });
  assert.equal(r.status, 423); assert.equal(r.body.code, 'tck.paused');
  const m = await generateTodayTckCards('u1', { store: paused, ports: {}, now: NOW,
    collectFacts: collect([fact('conv:main:1', 'qa', '发票', '2026-12-05T02:00:00Z', { role: 'user' })]), generateCards: cardsOf('a') });
  assert.equal(m.status, 200);
});

test('应用服务：冷启动无素材 → 固定"先认识一下"卡（不调模型、不含素材），批次与 slot 入库', async () => {
  const s = store();
  const r = await generateTodayTckCards('u1', { store: s, ports: {}, now: NOW, collectFacts: collect([]),
    generateCards: async () => { throw new Error('冷启动不应调模型'); },
    buildStarter: async ({ id }) => ({ ok: true, hash: H('s'), zip: Buffer.from('s'), manifest: { id } }) });
  assert.equal(r.status, 200);
  assert.equal(r.body.topicBasis, 'starter');
  assert.equal(r.body.items[0].title, '先认识一下');
  assert.equal(r.body.items[0].meta.kind, 'starter');
  assert.equal(s.list({ ownerId: 'u1' }).items.length, 1);
});

test('早晚两批：业务时区 17 点切 evening；slot 写入卡片 meta 并交给判断层；晚间提示进选题 prompt', async () => {
  assert.equal(slotOf(Date.parse('2026-12-06T08:59:00Z'), 'Asia/Shanghai'), 'morning');
  assert.equal(slotOf(Date.parse('2026-12-06T09:00:00Z'), 'Asia/Shanghai'), 'evening');
  const s = store(); let seen;
  const r = await generateTodayTckCards('u1', { store: s, ports: {}, now: NOW,
    collectFacts: collect([fact('conv:main:1', 'qa', '发票', '2026-12-05T02:00:00Z', { role: 'user' })]),
    generateCards: async (input) => { seen = input; return cardsOf('a')(input); } });
  assert.equal(r.body.slot, seen.slot);
  assert.equal(r.body.items[0].meta.slot, seen.slot);
  const p = buildTopicPrompt({ facts: [], feedItems: [], nowText: 'n', slot: 'evening' })[1].content;
  assert.match(p, /晚间这一批/);
});

test('常驻主题：pin 上限 3、同题去重、他人 403；进入判断层 prompt；命中禁忌的常驻主题不进 prompt；purge 清除', async () => {
  const s = store();
  for (const c of ['a', 'b', 'c', 'd']) s.save({ hash: H(c), zip: Buffer.from(c), ownerId: 'u1', title: '题' + c, meta: { why: '因为' + c } });
  assert.equal(s.pin({ ownerId: 'u1', hash: H('a') }).ok, true);
  assert.equal(s.pin({ ownerId: 'u1', hash: H('a') }).pins.length, 1, '同题去重');
  s.pin({ ownerId: 'u1', hash: H('b') }); s.pin({ ownerId: 'u1', hash: H('c') });
  assert.equal(s.pin({ ownerId: 'u1', hash: H('d') }).code, 'tck.pin_limit');
  assert.equal(s.pin({ ownerId: 'u2', hash: H('a') }).status, 403);
  let seen;
  await generateTodayTckCards('u1', { store: s, ports: {}, now: NOW, taboos: async () => [],
    collectFacts: collect([fact('conv:main:1', 'qa', '发票', '2026-12-05T02:00:00Z', { role: 'user' })]),
    generateCards: async (input) => { seen = input; return cardsOf('x')(input); } });
  assert.deepEqual(seen.pins.map((p) => p.title), ['题a', '题b', '题c']);
  const p = buildTopicPrompt({ facts: [], feedItems: [], pins: [{ title: '体检报告' }, { title: '学吉他' }], taboos: ['体检'] })[1].content;
  assert.match(p, /学吉他/); assert.doesNotMatch(p, /体检报告/);
  const id = s.pins({ ownerId: 'u1' }).items[0].id;
  assert.equal(s.unpin({ ownerId: 'u1', id }).pins.length, 2);
  s.purgeOwner({ ownerId: 'u1' });
  assert.equal(s.pins({ ownerId: 'u1' }).items.length, 0);
});

test('冷启动卡真打包：过闸门、固定文案、不含任何素材', async () => {
  const { starterCard } = await import('./generate/tckCard.js');
  const r = await starterCard({ id: 'card.tck.2026-12-06.starter' });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.manifest.name, '先认识一下');
  assert.equal(r.hash.length, 64);
});

test('找回旧批次的卡：并入当天最新一批，今天页可见', () => {
  let t = Date.parse('2026-12-06T01:00:00Z');
  const s = createTckBundleStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'tck-restore-')), now: () => t });
  s.save({ hash: H('a'), zip: Buffer.from('a'), ownerId: 'u1', title: 'A', batchId: 'm' });
  s.feedback({ hash: H('a'), ownerId: 'u1', action: 'dismiss' });
  t += 3600e3; s.save({ hash: H('b'), zip: Buffer.from('b'), ownerId: 'u1', title: 'B', batchId: 'e' });
  assert.deepEqual(s.list({ ownerId: 'u1' }).hidden.map((h) => h.title), ['A']);
  s.feedback({ hash: H('a'), ownerId: 'u1', action: 'restore' });
  assert.deepEqual(s.list({ ownerId: 'u1' }).items.map((i) => i.title).sort(), ['A', 'B']);
});

test('定时预生成：开关/窗口/只照顾近 3 天活跃者/同批幂等（失败也不重试）/每 tick 人数上限/auto 透传', async () => {
  const { runTckPregenTick, pregenWindow } = await import('./application/tckPregen.js');
  const env = { TCK_CARD: '1', TCK_PREGEN: '1', TOMORROW_BUSINESS_TZ: 'Asia/Shanghai' };
  const M = Date.parse('2026-12-06T23:30:00Z'); // 上海 12-07 07:30 早窗口
  const E = Date.parse('2026-12-07T09:10:00Z'); // 上海 17:10 晚窗口
  assert.equal(pregenWindow(M, env), 'morning'); assert.equal(pregenWindow(E, env), 'evening');
  assert.equal(pregenWindow(Date.parse('2026-12-07T03:00:00Z'), env), null);
  assert.equal((await runTckPregenTick({ env: { TCK_CARD: '1' }, now: M })).skipped, 'disabled');
  let t = Date.parse('2026-12-05T03:00:00Z');
  const s = createTckBundleStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'tck-pregen-')), now: () => t });
  s.logRun({ ownerId: 'active1', run: { slot: 'morning' } }); s.logRun({ ownerId: 'active2', run: { slot: 'morning' } });
  t = Date.parse('2026-11-20T03:00:00Z'); s.logRun({ ownerId: 'stale', run: { slot: 'morning' } });
  t = M;
  const calls = [];
  const generate = async (owner, d) => { calls.push([owner, d.auto]); if (owner === 'active1') s.logRun({ ownerId: owner, run: { slot: 'morning' } }); return owner === 'active1' ? { status: 200, body: {} } : { status: 423, body: { code: 'tck.paused' } }; };
  const r1 = await runTckPregenTick({ env, now: M, store: s, generate, collectFacts: async () => ({ facts: [] }) });
  assert.equal(r1.slot, 'morning');
  assert.deepEqual(calls.map((c) => c[0]).sort(), ['active1', 'active2'], '不照顾 3 天前的人');
  assert.ok(calls.every((c) => c[1] === true), 'auto=true 尊重暂停');
  calls.length = 0;
  await runTckPregenTick({ env, now: M + 60e3, store: s, generate });
  assert.equal(calls.length, 0, '同批已跑过（含 423）不重试');
  t = E; await runTckPregenTick({ env, now: E, store: s, generate, maxPerTick: 1 });
  assert.equal(calls.length, 1, '晚批重新跑，每 tick 人数受限');
});
