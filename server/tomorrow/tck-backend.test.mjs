// TCK 后端（任务 ③⑧⑨⑩）：信息源注册表 / conversation 源 / 卡包存储 / 今日卡应用服务 / 事实核对。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { collectFacts, normalizeFact } from './collect/facts/index.js';
import conversation from './collect/facts/conversation.js';
import { createTckStore } from './tckStore.js';
import { readTckToday, readTckBundle, startTckGeneration, tckEnabled } from './application/tckCards.js';
import { factCheck } from './generate/tckCard.js';
import { businessDayKey } from './businessDay.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tck-'));
const H = (c) => c.repeat(64);

test('信息源注册表：多源合并去重、单源失败不拖垮、sourceRuns 正确、关闭的源不读', async () => {
  let offRead = false;
  const a = { name: 'a', enabled: () => true, collect: async () => [{ id: 'a:1', text: ' 你好 ', occurredAt: '2026-12-05T01:00:00Z' }, { id: 'a:1', text: 'dup' }, { id: '', text: 'x' }] };
  const b = { name: 'b', enabled: () => true, collect: async () => { throw Object.assign(new Error('boom'), { code: 'b.down' }); } };
  const c = { name: 'c', enabled: () => false, collect: async () => { offRead = true; return []; } };
  const d = { name: 'd', enabled: () => true, collect: async () => [{ id: 'd:1', text: '晚的', occurredAt: '2026-12-06T01:00:00Z', kind: 'memory' }] };
  const r = await collectFacts({ actor: 'u', sources: [a, b, c, d] });
  assert.deepEqual(r.facts.map((f) => f.id), ['d:1', 'a:1']);
  assert.equal(r.facts[1].text, '你好');
  assert.equal(r.facts[1].source, 'a');
  assert.equal(offRead, false);
  assert.deepEqual(r.sourceRuns.map((s) => [s.name, s.ok, s.count, s.error || null]), [['a', true, 1, null], ['b', false, 0, 'b.down'], ['d', true, 1, null]]);
  assert.equal(normalizeFact({ id: 'x', text: 'y'.repeat(3000) }, 's').text.length, 2000);
});

test('conversation 源：主对话+活跃旁对话、只取近 14 天、用户原话与助手短摘、可追溯 ref', async () => {
  const now = new Date('2026-12-06T01:00:00Z');
  const msgs = {
    main: [{ id: 'm1', role: 'user', text: '发票抬头写全称吗', ts: '2026-12-03T02:00:00Z' }, { id: 'm2', role: 'assistant', text: '答'.repeat(500), ts: '2026-12-03T02:01:00Z' }, { id: 'old', role: 'user', text: '很久以前', ts: '2026-10-01T00:00:00Z' }],
    side1: [{ id: 's1', role: 'user', text: '又失眠了', ts: '2026-12-05T15:00:00Z' }],
    arch: [{ id: 'z', role: 'user', text: '归档的', ts: '2026-12-05T15:00:00Z' }],
  };
  const messages = { list: ({ conversationId }) => ({ ok: true, items: msgs[conversationId] || [] }) };
  const conversations = { list: () => ({ ok: true, conversations: [{ conversationId: 'side1', status: 'active', updatedAt: '2026-12-05' }, { conversationId: 'arch', status: 'archived' }] }) };
  const out = await conversation.collect({ actor: 'u', now, messages, conversations });
  assert.deepEqual(out.map((f) => f.id), ['conv:main:m1', 'conv:main:m2', 'conv:side1:s1']);
  assert.equal(out[0].text, '用户：发票抬头写全称吗');
  assert.ok(out[1].text.startsWith('助手：') && out[1].text.length < 200);
  assert.deepEqual(out[2].ref, { conversationId: 'side1', messageId: 's1' });
  assert.equal(conversation.enabled({ TCK_SOURCE_CONVERSATION: '0' }), false);
  await assert.rejects(conversation.collect({ actor: 'u', now, messages, conversations: { list: () => ({ ok: false, code: 'conv.storage_error', message: 'bad' }) } }), /bad/);
});

test('卡包存储：同指纹去重、非归属人读不到、每日上限、整体替换、7 天清理连带删包、损坏 fail-closed', () => {
  const dir = tmp(); const s = createTckStore({ dir });
  const zip = Buffer.from('zip-a');
  assert.equal(s.reserveRun({ actor: 'u1', day: '2026-12-06', limit: 2 }).ok, true);
  assert.equal(s.saveRun({ actor: 'u1', day: '2026-12-06', cards: [{ hash: H('a'), zip, title: 't', basis: 'model', taskId: 't9' }, { hash: 'bad', zip }] }).ok, true);
  assert.equal(s.saveRun({ actor: 'u2', day: '2026-12-06', cards: [{ hash: H('a'), zip, title: 't' }] }).ok, true);
  assert.equal(fs.readdirSync(path.join(dir, 'bundles')).length, 1);
  assert.deepEqual(s.bundle({ actor: 'u1', hash: H('a') }).zip, zip);
  assert.equal(s.bundle({ actor: 'u3', hash: H('a') }).code, 'tck.not_found');
  assert.equal(s.bundle({ actor: 'u1', hash: '../index' }).code, 'tck.not_found');
  const t = s.today({ actor: 'u1', day: '2026-12-06' });
  assert.equal(t.cards.length, 1); assert.equal(t.cards[0].taskId, 't9'); assert.equal(t.runs, 1);
  assert.equal(s.reserveRun({ actor: 'u1', day: '2026-12-06', limit: 2 }).ok, true);
  const over = s.reserveRun({ actor: 'u1', day: '2026-12-06', limit: 2 });
  assert.equal(over.code, 'tck.limit_exceeded');
  // 8 天后：u1/u2 旧记录被清，包文件随之删除
  s.saveRun({ actor: 'u1', day: '2026-12-14', cards: [{ hash: H('b'), zip: Buffer.from('zip-b'), title: 'n' }] });
  assert.equal(s.today({ actor: 'u1', day: '2026-12-06' }).cards.length, 0);
  assert.equal(fs.existsSync(path.join(dir, 'bundles', H('a') + '.tckb')), false);
  assert.equal(s.bundle({ actor: 'u2', hash: H('a') }).code, 'tck.not_found');
  fs.writeFileSync(path.join(dir, 'index.json'), '{broken');
  assert.equal(s.today({ actor: 'u1', day: '2026-12-14' }).code, 'tck.storage_error');
  assert.equal(s.reserveRun({ actor: 'u1', day: '2026-12-14', limit: 9 }).code, 'tck.storage_error');
});

test('今日卡应用服务：开关、后台生成落库、读包鉴权、超限 429、生成中不重复启动、失败计次并记错误', async () => {
  assert.equal(tckEnabled({}), false); assert.equal(tckEnabled({ TCK_CARD: '1' }), true);
  const store = createTckStore({ dir: tmp() }); const env = { TCK_DAILY_LIMIT: '2' }; const now = Date.parse('2026-12-06T03:00:00Z');
  let seen;
  const deps = {
    collect: async () => ({ facts: [{ id: 'conv:main:m1', source: 'conversation', kind: 'qa', text: '用户：发票抬头' }], sourceRuns: [] }),
    feed: async () => ({ status: 200, body: { items: [{ id: 't9', title: '季度PPT', decision: 'give_now', brief: { conclusion: '周五前发' } }] } }),
    generate: async (input) => { seen = input; return { topicBasis: 'model', cards: [{ ok: true, hash: H('c'), zip: Buffer.from('z'), basis: 'model', topic: { title: '发票', why: 'w', kind: 'unresolved', taskId: 't9' } }, { ok: false, topic: {} }] }; },
  };
  const first = startTckGeneration('u1', { env, now, store, deps });
  assert.equal(first.status, 202);
  const again = startTckGeneration('u1', { env, now, store, deps });
  assert.equal(again.body.already, true);
  assert.equal(readTckToday('u1', { env, store, now }).body.generating, true);
  assert.equal((await first.done).ok, true);
  assert.ok(seen.facts.some((f) => f.id === 'task:t9' && f.text.includes('周五前发')));
  assert.equal(seen.idFor({}, 0), 'card.' + businessDayKey(now) + '.0');
  assert.equal(typeof seen.dispatchFor, 'function');
  const today = readTckToday('u1', { env, store, now }).body;
  assert.equal(today.generating, false); assert.equal(today.cards.length, 1); assert.equal(today.cards[0].hash, H('c')); assert.equal(today.limit, 2);
  assert.equal(readTckBundle('u1', H('c'), { store }).status, 200);
  assert.equal(readTckBundle('u2', H('c'), { store }).status, 404);
  const fail = startTckGeneration('u1', { env, now, store, deps: { ...deps, generate: async () => { throw new Error('x'); } } });
  await fail.done;
  assert.equal(readTckToday('u1', { env, store, now }).body.lastError, 'tck.generate_failed');
  assert.equal(readTckToday('u1', { env, store, now }).body.cards.length, 1, '失败不覆盖已有卡');
  assert.equal(startTckGeneration('u1', { env, now, store, deps }).status, 429);
});

test('事实核对：素材里没有的数字被拦，日期时间可由素材时间推出，样式与版本号不算', () => {
  const facts = [{ text: '周五之前我得把季度复盘PPT发给老板', occurredAt: '2026-12-04T21:40:00' }, { text: '任务截止 2026-12-11' }];
  assert.deepEqual(factCheck('const P=[["12/4","说还差"],["12/11 21:40","截止"]]; <p>今天周日</p>', { facts, nowText: '2026-12-06 周日' }), []);
  assert.deepEqual(factCheck('<p>预算 3500 元，12/25 前</p>', { facts }).sort(), ['25', '3500']);
  assert.deepEqual(factCheck('<div className="text-[13px] p-4">x</div>; defineManifest({version:"0.1.0"})', { facts }), []);
});
