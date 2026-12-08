import '../../scripts/test-isolated-store.mjs';
// TCK 今日卡生成主流程（任务 ⑩）：分类刀 / 应用服务（接 DSH 的三源与卡包存储）/ 事实核对。
import { businessDayKey } from './businessDay.js';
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
    fact('task:1', 'task', '季度PPT', '2026-09-01T00:00:00Z', { status: 'open', updatedAt: '2026-12-04T00:00:00Z' }), // 建得早、最近动过（显著度按「多久没动静」算）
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
  assert.equal(runs[0].topicBasis, 'model'); assert.deepEqual(runs[0].gate, { feedItems: 1, taboos: 1, avoid: 1, pins: 0, recent: 0, fatigued: 0, taskSignals: 0 });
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

test('注销清理覆盖问答卡记录 asks.json：只删本人、他人保留、文件仍可被 askStore 读', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-asks-'));
  const { createAskStore } = await import('./askStore.js');
  const store = createAskStore({ filePath: path.join(root, 'asks.json') });
  const ask = { version: 2, questions: [{ qid: 'q1', type: 'select', title: '预算？', options: [{ id: 'a', label: 'a' }] }] };
  assert.equal(store.record({ askId: 'ask_00000000000000a1', actor: 'u1', conversationId: 'main', ask }).ok, true);
  assert.equal(store.record({ askId: 'ask_00000000000000a2', actor: 'u2', conversationId: 'main', ask }).ok, true);
  const { purgeAdditionalDomains } = await import('./application/ownerPurge.js');
  const result = purgeAdditionalDomains('u1', { STORE_DATA_DIR: root });
  assert.deepEqual(result.find((d) => d.name === 'asks'), { name: 'asks', removed: 1 });
  assert.equal(store.list({ actor: 'u1', conversationId: 'main' }).items.length, 0);
  assert.equal(store.list({ actor: 'u2', conversationId: 'main' }).items.length, 1);
  fs.rmSync(root, { recursive: true, force: true });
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
  assert.doesNotMatch(JSON.stringify(sent.messages), /睡不好/, '同义说法的素材在硬闸就被挡下，不送模型');
  assert.deepEqual(r.topics.map((t) => t.title), ['PPT周五交']);
  assert.ok(r.dropped.length >= 1);
  // 素材本身不含禁忌、模型换说法写出禁忌字面 → 复核丢弃（reason taboo）
  const r2 = await selectCardTopics({ facts: [facts[1]], taboos: ['失眠'], llm: { complete: async () => ({ content: JSON.stringify({ topics: [
    { title: '周五交PPT别熬到失眠', factIds: ['conv:main:2'] }] }) }) } });
  assert.ok(r2.dropped.some((d) => d.reason === 'taboo'));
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

// ---- 链路机制补强（2026-12-06 第二轮）：分类保底 / 提醒疲劳 / 已提醒过 / 整体截止 / 保留期 ----
import { fatiguedFactIds, FACTS_CAP } from './application/tckCards.js';
import { gateInputs } from './judge/cardTopics.js';
import { writeTckCard } from './generate/tckCard.js';

test('分类保底：超过 60 条时非对话源各保 10 条（旧但未完成的任务/记忆不被新对话挤出），结果仍按时间新→旧', () => {
  const at = (m) => new Date(NOW - m * 60e3).toISOString();
  const facts = [
    ...Array.from({ length: 80 }, (_, i) => fact('conv:main:' + i, 'qa', '对话' + i, at(i), { role: 'user' })),
    ...Array.from({ length: 15 }, (_, i) => fact('task:' + i, 'task', '任务' + i, at(5000 + i), { status: 'queued' })),
    ...Array.from({ length: 15 }, (_, i) => fact('mem:' + i, 'memory', '记忆' + i, at(6000 + i))),
  ];
  const out = classifyFacts(facts, { now: NOW });
  assert.equal(out.length, FACTS_CAP);
  const count = (k) => out.filter((f) => f.source === k).length;
  assert.equal(count('task'), 10); assert.equal(count('memory'), 10); assert.equal(count('conversation'), 40);
  assert.ok(out.every((f, i) => i === 0 || Date.parse(out[i - 1].occurredAt) >= Date.parse(f.occurredAt)), '仍按时间新→旧');
  assert.equal(classifyFacts(facts.slice(0, 30), { now: NOW }).length, 30, '不足 60 条原样返回');
});

test('提醒疲劳：同素材 ≥2 个不同日子进卡且无正反馈 → 疲劳；点过/有用、任务、常驻主题豁免；只出现 1 天不算', () => {
  const shown = [
    { title: 'A', dayKey: '2026-12-05', factIds: ['conv:main:1', 'conv:main:2', 'task:9', 'mem:1'] },
    { title: 'A2', dayKey: '2026-12-06', factIds: ['conv:main:1', 'conv:main:2', 'task:9', 'mem:1'] },
    { title: 'B', dayKey: '2026-12-06', factIds: ['conv:main:3'] },
    { title: 'C', dayKey: '2026-12-05', factIds: ['conv:main:2'], positive: true },
  ];
  assert.deepEqual(fatiguedFactIds(shown, { pinnedFactIds: ['mem:1'] }), ['conv:main:1']);
  const g = gateInputs({ facts: [fact('conv:main:1', 'qa', 'x', '2026-12-06T01:00:00Z'), fact('conv:main:4', 'qa', '新进展', '2026-12-06T02:00:00Z')],
    avoid: [{ action: 'fatigue', factIds: ['conv:main:1'] }] });
  assert.deepEqual(g.facts.map((f) => f.id), ['conv:main:4'], '疲劳素材走硬闸；新消息是新编号，照常可选');
});

test('recentShown：只含近 3 日、不含已隐藏；有曝光上报后只算真正看到的卡；正反馈标记', () => {
  let t = Date.parse('2026-12-03T03:00:00Z');
  const s = createTckBundleStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'tck-shown-')), now: () => t });
  const put = (d, c, meta) => { t = Date.parse(`2026-12-0${d}T03:00:00Z`); s.save({ hash: H(c), zip: Buffer.from(c), ownerId: 'u1', title: c, batchId: 'b' + d + c, meta }); };
  put(3, 'o', { factIds: ['x'] }); put(4, 'a', { factIds: ['conv:main:1'] }); put(5, 'b', { factIds: ['conv:main:1'] }); put(5, 'h', { factIds: ['y'] });
  s.feedback({ hash: H('h'), ownerId: 'u1', action: 'dismiss' });
  s.feedback({ hash: H('b'), ownerId: 'u1', action: 'opened' });
  t = Date.parse('2026-12-06T03:00:00Z');
  let r = s.recentShown({ ownerId: 'u1', days: 3 }).items;
  assert.deepEqual(r.map((x) => [x.title, x.positive]), [['b', true], ['a', false]], '不含 3 天前、不含已隐藏；opened 为正反馈');
  s.markSeen({ ownerId: 'u1', hashes: [H('a')] });
  r = s.recentShown({ ownerId: 'u1', days: 3 }).items;
  assert.deepEqual(r.map((x) => x.title), ['a'], '有曝光上报后只算看到的卡');
});

test('应用服务：前两天都提过且没回应的素材被硬闸剔除；"已提醒过"标题交给判断层；常驻主题素材豁免', async () => {
  let t = Date.parse('2026-12-04T03:00:00Z');
  const s = createTckBundleStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'tck-fatigue-')), now: () => t });
  s.save({ hash: H('a'), zip: Buffer.from('a'), ownerId: 'u1', title: '报销抬头', batchId: 'd4', meta: { factIds: ['conv:main:1', 'conv:main:7'] } });
  t = Date.parse('2026-12-05T03:00:00Z');
  s.save({ hash: H('b'), zip: Buffer.from('b'), ownerId: 'u1', title: '报销抬头没定', batchId: 'd5', meta: { factIds: ['conv:main:1', 'conv:main:7'] } });
  s.pin({ ownerId: 'u1', hash: H('b') });
  s.unpin({ ownerId: 'u1', id: s.pins({ ownerId: 'u1' }).items[0].id });
  t = NOW;
  let seen;
  await generateTodayTckCards('u1', { store: s, ports: {}, now: NOW, taboos: async () => [], feed: async () => ({ status: 200, body: { items: [] } }),
    collectFacts: collect([fact('conv:main:1', 'qa', '报销抬头', '2026-12-04T02:00:00Z', { role: 'user' }), fact('conv:main:9', 'qa', '财务说抬头用全称', '2026-12-06T02:00:00Z', { role: 'user' })]),
    generateCards: async (input) => { seen = input; return cardsOf('n')(input); } });
  const fat = seen.avoid.find((a) => a.action === 'fatigue');
  assert.deepEqual(fat.factIds.sort(), ['conv:main:1', 'conv:main:7']);
  assert.deepEqual(gateInputs({ facts: seen.facts, avoid: seen.avoid }).facts.map((f) => f.id), ['conv:main:9'], '只剩新进展');
  assert.deepEqual(seen.recent.map((r) => r.title), ['报销抬头没定', '报销抬头']);
  const p = buildTopicPrompt({ facts: [], feedItems: [], recent: seen.recent, avoid: seen.avoid })[1].content;
  assert.match(p, /最近已经提醒过的事/); assert.match(p, /报销抬头没定/);
  assert.doesNotMatch(p, /用户已处理或不想再看的事/, '疲劳只走硬闸，不冒充用户反馈');
  // 常驻主题豁免
  s.pin({ ownerId: 'u1', hash: H('b') });
  await generateTodayTckCards('u1', { store: s, ports: {}, now: NOW, taboos: async () => [], feed: async () => ({ status: 200, body: { items: [] } }),
    collectFacts: collect([fact('conv:main:1', 'qa', '报销抬头', '2026-12-04T02:00:00Z', { role: 'user' })]),
    generateCards: async (input) => { seen = input; return cardsOf('m')(input); } });
  assert.ok(!seen.avoid.some((a) => a.action === 'fatigue'), '常驻主题的素材不算疲劳');
});

test('软截止：过点不再发起新的模型调用（不中止在途调用，计费派发正常结算）；选题落规则、写卡落模板', async () => {
  let got = null;
  const r = await generateTodayTckCards('u1', { store: store(), ports: {}, now: NOW, deadlineMs: 5000,
    collectFacts: collect([fact('conv:main:1', 'qa', '发票', '2026-12-05T02:00:00Z', { role: 'user' })]),
    generateCards: async (input) => { got = input; return cardsOf('a')(input); } });
  assert.equal(r.status, 200);
  assert.ok(got.deadlineAt > Date.now() && got.deadlineAt <= Date.now() + 5000, 'deadlineAt 传到生成');
  assert.equal(got.signal, undefined, '不再用中止信号打断在途调用');
  let calls = 0;
  const llm = { complete: async () => { calls++; return { ok: true, content: '' }; } };
  const built = await writeTckCard({ topic: { title: '报销', factIds: [] }, facts: [], id: 'card.x', llm, deadlineAt: Date.now() - 1,
    build: async () => ({ ok: true, hash: H('t'), zip: Buffer.from('t'), manifest: { id: 'card.x' } }) });
  assert.equal(calls, 0); assert.equal(built.basis, 'template');
  const { selectCardTopics } = await import('./judge/cardTopics.js');
  const sel = await selectCardTopics({ facts: [fact('conv:main:1', 'qa', '用户：发票', '2026-12-05T02:00:00Z')], llm, deadlineAt: Date.now() - 1 });
  assert.equal(calls, 0); assert.equal(sel.model.code, 'deadline');
});

test('保留期：超 30 天的记录（全体）在保存时出索引，无人引用的包文件删除；他人仍在期内引用的共享包保留', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tck-retain-'));
  let t = Date.parse('2026-11-01T03:00:00Z');
  const s = createTckBundleStore({ dir, now: () => t });
  s.save({ hash: H('o'), zip: Buffer.from('o'), ownerId: 'u1', title: '旧' });
  s.save({ hash: H('s'), zip: Buffer.from('s'), ownerId: 'u1', title: '共享旧' });
  s.save({ hash: H('x'), zip: Buffer.from('x'), ownerId: 'u3', title: '不再回来的人' });
  t = Date.parse('2026-11-20T03:00:00Z');
  s.save({ hash: H('s'), zip: Buffer.from('s'), ownerId: 'u2', title: '他人' });
  t = Date.parse('2026-12-06T03:00:00Z');
  s.save({ hash: H('n'), zip: Buffer.from('n'), ownerId: 'u1', title: '新' });
  const idx = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
  assert.deepEqual(idx.records.map((r) => r.ownerId + ':' + r.title).sort(), ['u1:新', 'u2:他人']);
  assert.equal(fs.existsSync(path.join(dir, 'bundles', H('o') + '.tckb')), false);
  assert.equal(fs.existsSync(path.join(dir, 'bundles', H('s') + '.tckb')), true);
  assert.equal(fs.existsSync(path.join(dir, 'bundles', H('x') + '.tckb')), false, '不再回来的人旧卡也按期清');
  // 没人生成时：预生成 tick 调 sweepExpired 全局清扫
  t = Date.parse('2026-12-25T03:00:00Z');
  assert.deepEqual(s.sweepExpired(), { ok: true, removed: 1 });
  assert.equal(fs.existsSync(path.join(dir, 'bundles', H('s') + '.tckb')), false);
  assert.deepEqual(s.sweepExpired(), { ok: true, removed: 0 });
});

// ---- 交叉复核修复（2026-12-06 第三轮，独立复核 13 条）----
test('复核1：定时预生成的留痕不算活跃；打开今天页（每日最多写一次）与页面触发生成才算', () => {
  let t = Date.parse('2026-12-01T03:00:00Z');
  const s = createTckBundleStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'tck-active-')), now: () => t });
  s.logRun({ ownerId: 'pg', run: { trigger: 'pregen', slot: 'morning' } });
  s.logRun({ ownerId: 'pg2', run: { pregen: true, slot: 'morning' } });
  s.logRun({ ownerId: 'page', run: { trigger: 'auto', slot: 'morning' } });
  assert.deepEqual(s.activeOwners({ days: 3 }).items, ['page']);
  assert.equal(s.touchVisit({ ownerId: 'v' }).written, true);
  assert.equal(s.touchVisit({ ownerId: 'v' }).written, false, '同日不重复写盘');
  assert.deepEqual(s.activeOwners({ days: 3 }).items.sort(), ['page', 'v']);
  s.save({ hash: H('v'), zip: Buffer.from('v'), ownerId: 'v', title: 'v' });
  s.purgeOwner({ ownerId: 'v' });
  assert.deepEqual(s.activeOwners({ days: 3 }).items, ['page'], '删除我的数据连打开记录一起清');
  t = Date.parse('2026-12-05T03:00:00Z');
  assert.deepEqual(s.activeOwners({ days: 3 }).items, [], '3 天没打开、只有预生成 → 不再预生成');
});

test('账号软删除 → 标停用，不再进预生成名单；之后若再活跃（恢复）重新算', () => {
  let t = Date.parse('2026-12-01T03:00:00Z');
  const s = createTckBundleStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'tck-dormant-')), now: () => t });
  s.logRun({ ownerId: 'gone', run: { trigger: 'auto', slot: 'morning' } });
  s.touchVisit({ ownerId: 'gone' });
  s.touchVisit({ ownerId: 'stay' });
  t += 60_000;
  assert.equal(s.markDormant({ ownerId: 'gone' }).ok, true);
  assert.deepEqual(s.activeOwners({ days: 3 }).items, ['stay']);
  assert.equal(s.runs({ ownerId: 'gone' }).items.length, 1, '留痕不删（真删走 purgeOwner）');
  t += 60_000;
  s.logRun({ ownerId: 'gone', run: { trigger: 'auto', slot: 'morning' } });
  assert.deepEqual(s.activeOwners({ days: 3 }).items.sort(), ['gone', 'stay']);
});

test('复核2：没曝光上报时，定时预生成（没人打开过）的卡不算"已提醒过"，回来时真事不被疲劳挡掉', () => {
  let t = Date.parse('2026-12-04T03:00:00Z');
  const s = createTckBundleStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'tck-unseen-')), now: () => t });
  s.save({ hash: H('a'), zip: Buffer.from('a'), ownerId: 'u1', title: '报销', batchId: 'p4', meta: { factIds: ['conv:c1:m1'], trigger: 'pregen', slot: 'morning' } });
  t = Date.parse('2026-12-05T03:00:00Z');
  s.save({ hash: H('b'), zip: Buffer.from('b'), ownerId: 'u1', title: '报销', batchId: 'p5', meta: { factIds: ['conv:c1:m1'], trigger: 'pregen', slot: 'morning' } });
  s.save({ hash: H('c'), zip: Buffer.from('c'), ownerId: 'u1', title: '页面卡', batchId: 'm5', meta: { factIds: ['conv:c1:m2'], trigger: 'auto', slot: 'evening' } });
  t = Date.parse('2026-12-06T03:00:00Z');
  const shown = s.recentShown({ ownerId: 'u1' }).items;
  assert.deepEqual(shown.map((x) => [x.title, x.slot]), [['页面卡', 'evening']]);
  assert.deepEqual(fatiguedFactIds(shown), []);
});

test('复核3：冷启动卡只给从没有过卡的人；老用户近期无素材 → 422 不新开批次；信息源全挂 → 503 不入库', async () => {
  const s = store();
  s.save({ hash: H('r'), zip: Buffer.from('r'), ownerId: 'u1', title: '真卡', batchId: 'b1' });
  const starter = async ({ id }) => ({ ok: true, hash: H('s'), zip: Buffer.from('s'), manifest: { id } });
  const old = await generateTodayTckCards('u1', { store: s, ports: {}, now: NOW, collectFacts: collect([]), buildStarter: starter });
  assert.equal(old.status, 422); assert.equal(old.body.code, 'tck.no_facts');
  const dead = await generateTodayTckCards('u1', { store: s, ports: {}, now: NOW, buildStarter: starter,
    collectFacts: async () => ({ facts: [], sourceRuns: [{ name: 'conversation', ok: false, error: 'EIO' }, { name: 'memory', ok: false, error: 'EIO' }, { name: 'ask', ok: true, skipped: true }] }) });
  assert.equal(dead.status, 503); assert.equal(dead.body.code, 'tck.sources_failed');
  const threw = await generateTodayTckCards('u2', { store: s, ports: {}, now: NOW, buildStarter: starter, collectFacts: async () => { throw new Error('boom'); } });
  assert.equal(threw.status, 503, '采集抛错不当成新用户出冷启动卡');
  assert.deepEqual(s.list({ ownerId: 'u1' }).items.map((i) => i.title), ['真卡'], '今天已有的卡不被顶掉');
  const fresh = await generateTodayTckCards('u3', { store: s, ports: {}, now: NOW, collectFacts: collect([]), buildStarter: starter });
  assert.equal(fresh.status, 200); assert.equal(fresh.body.topicBasis, 'starter');
});

test('复核4：并发互斥挂在 globalThis（路由打包实例与部署入口原生 import 实例共用一把锁）', async () => {
  globalThis.__tckGenerating.add('u-lock');
  try {
    const r = await generateTodayTckCards('u-lock', { store: store(), ports: {}, now: NOW, collectFacts: async () => { throw new Error('不应采集'); } });
    assert.equal(r.status, 409);
  } finally { globalThis.__tckGenerating.delete('u-lock'); }
});

test('复核6：留痕写盘失败时，预生成在同一窗口不重复调模型（进程内兜底）', async () => {
  const { runTckPregenTick } = await import('./application/tckPregen.js');
  const env = { TCK_CARD: '1', TCK_PREGEN: '1', TOMORROW_BUSINESS_TZ: 'Asia/Shanghai' };
  const M = Date.parse('2026-12-07T23:30:00Z');
  const broken = { activeOwners: () => ({ ok: true, items: ['w1'] }), runs: () => ({ ok: true, items: [] }), logRun: () => ({ ok: false, status: 503 }) };
  let calls = 0;
  const generate = async () => { calls++; return { status: 200, body: {} }; };
  for (let i = 0; i < 5; i++) await runTckPregenTick({ env, now: M + i * 60e3, store: broken, generate });
  assert.equal(calls, 1);
});

test('复核7：被标为常驻主题的卡所用素材（含 pin 之后的新素材）不算疲劳', () => {
  const shown = [
    { title: 'P', dayKey: '2026-12-05', factIds: ['mem:5'], pinned: true },
    { title: 'P', dayKey: '2026-12-06', factIds: ['mem:5'], pinned: true },
    { title: 'Q', dayKey: '2026-12-05', factIds: ['conv:main:8'] },
    { title: 'Q', dayKey: '2026-12-06', factIds: ['conv:main:8'] },
  ];
  assert.deepEqual(fatiguedFactIds(shown, { pinnedFactIds: [] }), ['conv:main:8']);
});

test('复核8/11：多来源时保底总量不超上限且对话有份；qa_answer 标注用户回答；无 source 的 qa* 归对话；回避素材先剔除再截断', () => {
  const at = (m) => new Date(NOW - m * 60e3).toISOString();
  const facts = [...Array.from({ length: 30 }, (_, i) => ({ id: 'conv:main:' + i, kind: 'qa', text: '对话' + i, occurredAt: at(i), meta: { role: 'user' } }))];
  for (const src of ['s1', 's2', 's3', 's4', 's5', 's6']) for (let i = 0; i < 12; i++) facts.push({ id: src + ':' + i, source: src, kind: 'memory', text: src + i, occurredAt: at(1000 + i) });
  const out = classifyFacts(facts, { now: NOW });
  assert.equal(out.length, FACTS_CAP);
  assert.ok(out.filter((f) => f.id.startsWith('conv:')).length >= 8, '对话至少保一份');
  const qa = classifyFacts([{ id: 'ask:1', source: 'ask', kind: 'qa_answer', text: '想几点提醒你？早上', occurredAt: at(1) }], { now: NOW });
  assert.match(qa[0].text, /^用户回答了提问：/);
  const many = [...Array.from({ length: 70 }, (_, i) => fact('conv:main:' + i, 'qa', 'x' + i, at(i), { role: 'user' }))];
  const ex = classifyFacts(many, { now: NOW, exclude: new Set(Array.from({ length: 10 }, (_, i) => 'conv:main:' + i)) });
  assert.equal(ex.length, 60); assert.ok(!ex.some((f) => f.id === 'conv:main:0')); assert.ok(ex.some((f) => f.id === 'conv:main:69'), '剔除后更旧但合格的素材补进来');
});

test('复核10：进 prompt 的"已提醒过/已处理"标题同样过禁忌', () => {
  const p = buildTopicPrompt({ facts: [], feedItems: [], taboos: ['失眠'], recent: [{ title: '失眠还没好转', dayKey: '2026-12-05' }, { title: '报销', dayKey: '2026-12-05' }],
    avoid: [{ title: '失眠记录', action: 'dismiss', factIds: [] }] })[1].content;
  assert.doesNotMatch(p, /失眠还没好转|失眠记录/); assert.match(p, /报销/);
});

test('复核12：restore 不删"有用"反馈；无批次旧记录找回后并入当天最新一批', () => {
  let t = Date.parse('2026-12-06T01:00:00Z');
  const s = createTckBundleStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'tck-restore2-')), now: () => t });
  s.save({ hash: H('u'), zip: Buffer.from('u'), ownerId: 'u1', title: 'U' });
  s.save({ hash: H('n'), zip: Buffer.from('n'), ownerId: 'u1', title: 'N' });
  s.feedback({ hash: H('u'), ownerId: 'u1', action: 'useful' });
  s.feedback({ hash: H('u'), ownerId: 'u1', action: 'restore' });
  assert.equal(s.recentFeedback({ ownerId: 'u1' }).items[0].action, 'useful');
  s.feedback({ hash: H('n'), ownerId: 'u1', action: 'dismiss' });
  t += 3600e3; s.save({ hash: H('b'), zip: Buffer.from('b'), ownerId: 'u1', title: 'B', batchId: 'e' });
  s.feedback({ hash: H('n'), ownerId: 'u1', action: 'restore' });
  assert.deepEqual(s.list({ ownerId: 'u1' }).items.map((i) => i.title).sort(), ['B', 'N']);
});

test('同日同批重生成是重新排序：不进"已提醒过"、不计疲劳；常驻主题名优先存选题给的 theme', async () => {
  const s = store();
  s.save({ hash: H('a'), zip: Buffer.from('a'), ownerId: 'u1', title: '西湖酒店今晚得订掉', batchId: 'b1', meta: { factIds: ['conv:main:1'], slot: 'morning', theme: '杭州出行订酒店' } });
  let seen;
  await generateTodayTckCards('u1', { store: s, ports: {}, now: NOW, taboos: async () => [], feed: async () => ({ status: 200, body: { items: [] } }),
    collectFacts: collect([fact('conv:main:1', 'qa', '订酒店', '2026-12-05T02:00:00Z', { role: 'user' })]),
    generateCards: async (input) => { seen = input; return cardsOf('x')(input); } });
  assert.equal(seen.slot, 'morning');
  assert.deepEqual(seen.recent, [], '同日同批不算已提醒过');
  assert.equal(s.pin({ ownerId: 'u1', hash: H('a') }).pins[0].title, '杭州出行订酒店');
});

test('选题理由（meta.why，随清单返回前端）命中禁忌同义词就不存', async () => {
  const s = store();
  const r = await generateTodayTckCards('u1', { store: s, ports: {}, now: NOW, taboos: async () => [{ text: '体检' }], feed: async () => ({ status: 200, body: { items: [] } }),
    collectFacts: collect([fact('conv:main:1', 'qa', '请假', '2026-12-05T02:00:00Z', { role: 'user' })]),
    generateCards: async () => ({ topicBasis: 'model', topics: [{}], cards: [{ ok: true, hash: H('w'), zip: Buffer.from('w'), basis: 'model', manifest: { id: 'c', name: '周二请假' }, topic: { title: '周二请假', why: '周二要空腹抽血' } }] }) });
  assert.equal(r.body.items[0].meta.why, '');
});

test('早批已提醒的事，晚批仍算"已提醒过"（只排除同日同批的重新排序，不排除同日别的批）', async () => {
  let clock = NOW; // 上海 11:00 早批
  const s = createTckBundleStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'tck-app-')), dailyLimit: 5, now: () => clock, dayKey: (ms) => businessDayKey(ms) });
  s.save({ hash: H('m'), zip: Buffer.from('m'), ownerId: 'u1', title: '西湖酒店待订', batchId: 'b1', meta: { factIds: ['conv:main:1'], slot: 'morning' } });
  clock = NOW + 9 * 3600_000; // 上海 20:00 晚批
  let seen;
  await generateTodayTckCards('u1', { store: s, ports: {}, now: clock, taboos: async () => [], feed: async () => ({ status: 200, body: { items: [] } }),
    collectFacts: collect([fact('conv:main:1', 'qa', '订酒店', '2026-12-05T02:00:00Z', { role: 'user' })]),
    generateCards: async (input) => { seen = input; return cardsOf('y')(input); } });
  assert.equal(seen.slot, 'evening');
  assert.deepEqual(seen.recent.map((r) => r.title), ['西湖酒店待订'], '早批的卡进晚批的"已提醒过"，避免晚上原样再出一遍');
});

test('分类刀：classifyFacts 给素材挂四轴标签（规则 / 源自带优先）；选题 prompt 带领域/紧急度简写；模型标签口默认关、开后只补 unknown 轴', async () => {
  const facts = classifyFacts([
    fact('task:1', 'task', '交周报', '2026-12-05T02:00:00Z', { status: 'open' }),
    { ...fact('conv:main:1', 'qa', '订酒店', '2026-12-05T02:00:00Z', { role: 'user' }), labels: { domain: 'life', urgency: 'week', by: 'model' } },
    fact('conv:main:2', 'qa', '随便聊', '2026-12-05T02:00:00Z', { role: 'user' }),
  ], { now: NOW });
  const by = Object.fromEntries(facts.map((f) => [f.id, f.labels]));
  assert.equal(by['task:1'].kind, 'task'); assert.equal(by['task:1'].by, 'rule');
  assert.equal(by['conv:main:1'].domain, 'life'); assert.equal(by['conv:main:1'].by, 'model');
  assert.equal(by['conv:main:2'], undefined, '无依据不挂空标签');
  const { buildTopicPrompt } = await import('./judge/cardTopics.js');
  assert.match(JSON.stringify(buildTopicPrompt({ facts, feedItems: [], nowText: 'x' })), /conv:main:1\] \(qa · [^)]*生活\/本周\)/);

  let asked = null;
  const run = (env, labelFacts) => generateTodayTckCards('u1', { store: store(), ports: {}, now: NOW, env, taboos: async () => [], feed: async () => ({ status: 200, body: { items: [] } }),
    collectFacts: collect([fact('task:9', 'task', '交周报', '2026-12-05T02:00:00Z', { status: 'open' })]), labelFacts,
    generateCards: async (input) => { asked = input.facts; return cardsOf('l')(input); } });
  const lf = async (need) => Object.fromEntries(need.map((f) => [f.id, { domain: 'work', kind: 'news', intent: 'inform', urgency: 'today' }]));
  await run({}, lf);
  assert.equal(asked[0].labels.by, 'rule', '开关关：不调模型');
  await run({ LABEL_PRODUCER_ENABLED: '1' }, lf);
  assert.deepEqual(asked[0].labels, { domain: 'work', kind: 'task', intent: 'act', urgency: 'today', by: 'model' }, '只补 unknown 轴，规则轴不被覆盖');
  await run({ LABEL_PRODUCER_ENABLED: '1' }, async () => { throw new Error('down'); });
  assert.equal(asked[0].labels.by, 'rule', '模型失败不影响生成');
});

test('任务素材：带截止时间进选题与规则标签；后台作业跑完不算待办，plan 类 succeeded 仍是待办', () => {
  const now = Date.parse('2026-12-06T10:00:00Z');
  const mk = (id, status, taskType, extra = {}) => ({ id, source: 'task', kind: 'task', text: id, occurredAt: '2026-12-06T09:00:00Z', meta: { status, taskType, ...extra } });
  const out = classifyFacts([
    mk('买牛奶', 'succeeded', 'plan', { dueAt: '2026-12-07T15:59:00Z' }),
    mk('后台调研', 'succeeded', 'background'),
    mk('已完成', 'succeeded', 'plan', { completedAt: '2026-12-06T09:30:00Z' }),
  ], { now });
  assert.deepEqual(out.map((f) => f.id), ['买牛奶']);
  assert.match(out[0].text, /截止 /);
  assert.equal(out[0].labels.urgency, 'week');
});
