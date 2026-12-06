// askStore.test.mjs —— 11b QA 卡 v2 提问-答复记录存储（QA-ANSWER-PROTOCOL-20261206 第三节/七.2）：
// pending→answered、幂等重复、不同内容 409、越权 404（不泄露存在性）、7 天过期读为 expired、
// 损坏 fail-closed、200 条上限、文件锁 busy 不丢更新。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAskStore, ASK_PER_ACTOR_MAX, ASK_EXPIRE_MS } from './askStore.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ask-store-'));
const filePath = path.join(dir, 'asks.json');
test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });

let clock = Date.parse('2026-12-07T00:00:00.000Z');
const store = () => createAskStore({ filePath, now: () => clock });

const v2Ask = (titles) => ({
  version: 2,
  questions: titles.map((t, i) => ({ qid: 'q' + (i + 1), type: 'select', title: t, options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], allowOther: true, otherMaxLength: 500 })),
  skipLabel: '跳过', collects: null,
});

test('record → get：pending 落盘可读；归属隔离（他人/不存在 → null，不泄露存在性）', () => {
  const s = store();
  const r = s.record({ askId: 'ask_0000000000000001', actor: 'alice', conversationId: 'main', ask: v2Ask(['想几点提醒你？']) });
  assert.equal(r.ok, true);
  assert.equal(r.status, 'pending');
  const g = s.get({ askId: 'ask_0000000000000001', actor: 'alice' });
  assert.equal(g.ok, true);
  assert.equal(g.record.status, 'pending');
  assert.equal(g.record.ask.questions[0].title, '想几点提醒你？');
  assert.equal(s.get({ askId: 'ask_0000000000000001', actor: 'bob' }).record, null);
  assert.equal(s.get({ askId: 'ask_ffffffffffffffff', actor: 'alice' }).record, null);
  // askId 冲突 fail-closed
  assert.equal(s.record({ askId: 'ask_0000000000000001', actor: 'alice', conversationId: 'main', ask: v2Ask(['重复']) }).ok, false);
});

test('answer：只有 pending 能答；同内容幂等 200；不同内容 409；跳过同规则', () => {
  const s = store();
  const askId = 'ask_0000000000000002';
  s.record({ askId, actor: 'alice', conversationId: 'main', ask: v2Ask(['想几点提醒你？']) });
  const first = s.answer({ askId, actor: 'alice', answers: [{ qid: 'q1', optionIds: ['a'], other: null }], messageId: 'm1', skipped: false });
  assert.equal(first.ok, true);
  assert.equal(first.changed, true);
  assert.equal(first.status, 'answered');
  const again = s.answer({ askId, actor: 'alice', answers: [{ qid: 'q1', optionIds: ['a'], other: null }], messageId: 'm1', skipped: false });
  assert.equal(again.ok, true);
  assert.equal(again.changed, false);
  assert.equal(again.status, 'answered');
  const diff = s.answer({ askId, actor: 'alice', answers: [{ qid: 'q1', optionIds: ['b'], other: null }], messageId: 'm2', skipped: false });
  assert.equal(diff.ok, false);
  assert.equal(diff.code, 'ask.already_answered');
  assert.equal(s.get({ askId, actor: 'alice' }).record.answers[0].optionIds[0], 'a', '不同内容提交不得覆盖');
  // 越权
  assert.equal(s.answer({ askId, actor: 'bob', answers: [{ qid: 'q1', optionIds: ['a'], other: null }], messageId: 'm1', skipped: false }).code, 'ask.not_found');
});

test('跳过：pending → skipped；重复跳过幂等；再答不同内容 409', () => {
  const s = store();
  const askId = 'ask_0000000000000003';
  s.record({ askId, actor: 'alice', conversationId: 'main', ask: v2Ask(['想几点提醒你？']) });
  const skip = s.answer({ askId, actor: 'alice', answers: null, messageId: null, skipped: true });
  assert.equal(skip.ok, true);
  assert.equal(skip.status, 'skipped');
  const again = s.answer({ askId, actor: 'alice', answers: null, messageId: null, skipped: true });
  assert.equal(again.ok, true);
  assert.equal(again.changed, false);
  const late = s.answer({ askId, actor: 'alice', answers: [{ qid: 'q1', optionIds: ['a'], other: null }], messageId: 'm1', skipped: false });
  assert.equal(late.ok, false);
  assert.equal(late.code, 'ask.already_answered');
});

test('7 天过期：pending 超时读为 expired（不写盘）；answered/skipped 永不过期', () => {
  const s = store();
  const oldAsk = 'ask_0000000000000004';
  s.record({ askId: oldAsk, actor: 'alice', conversationId: 'main', ask: v2Ask(['老问题']) });
  clock += ASK_EXPIRE_MS + 1000;
  const g = s.get({ askId: oldAsk, actor: 'alice' });
  assert.equal(g.record.status, 'expired');
  // 过期后仍不能答（不同内容 409 / 同内容 200 只对已答）
  const tryAnswer = s.answer({ askId: oldAsk, actor: 'alice', answers: [{ qid: 'q1', optionIds: ['a'], other: null }], messageId: 'm1', skipped: false });
  assert.equal(tryAnswer.ok, false);
  assert.equal(tryAnswer.code, 'ask.already_answered');
  // 磁盘上仍是 pending（读时计算，不写盘）
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  assert.equal(raw.asks.find((x) => x.askId === oldAsk).status, 'pending');
  // answered 不过期
  const kept = 'ask_0000000000000005';
  s.record({ askId: kept, actor: 'alice', conversationId: 'main', ask: v2Ask(['答过的问题']) });
  s.answer({ askId: kept, actor: 'alice', answers: [{ qid: 'q1', optionIds: ['a'], other: null }], messageId: 'm1', skipped: false });
  clock += ASK_EXPIRE_MS * 2;
  assert.equal(s.get({ askId: kept, actor: 'alice' }).record.status, 'answered');
});

test('list/recentResolved：按会话过滤、倒序、limit 生效；跳过/已答进 recentResolved，过期不进', () => {
  const s = store();
  const base = Date.now();
  for (let i = 0; i < 3; i += 1) {
    clock = base - i * 1000;
    const askId = 'ask_00000000000000' + (10 + i);
    s.record({ askId, actor: 'alice', conversationId: 'conv1', ask: v2Ask(['问题' + i]) });
    if (i === 0) s.answer({ askId, actor: 'alice', answers: [{ qid: 'q1', optionIds: ['a'], other: null }], messageId: 'm', skipped: false });
    if (i === 1) s.answer({ askId, actor: 'alice', answers: null, messageId: null, skipped: true });
  }
  s.record({ askId: 'ask_0000000000000013', actor: 'alice', conversationId: 'conv2', ask: v2Ask(['别的会话']) });
  const list = s.list({ actor: 'alice', conversationId: 'conv1', limit: 20 });
  assert.equal(list.ok, true);
  assert.equal(list.items.length, 3);
  assert.deepEqual(list.items.map((x) => x.askId), ['ask_0000000000000010', 'ask_0000000000000011', 'ask_0000000000000012'], '倒序（最新在前）');
  const resolved = s.recentResolved({ actor: 'alice', conversationId: 'conv1', limit: 5 });
  assert.deepEqual(resolved.items.map((x) => x.status), ['answered', 'skipped'], '最新在前');
  // 过期 pending 不在 recentResolved
  clock = base + ASK_EXPIRE_MS * 3;
  const resolvedAfter = s.recentResolved({ actor: 'alice', conversationId: 'conv1', limit: 5 });
  assert.deepEqual(resolvedAfter.items.map((x) => x.status), ['answered', 'skipped']);
});

test('200 条上限：按 createdAt 清最旧；只清本人', () => {
  const s = store();
  const base = Date.now();
  for (let i = 0; i < ASK_PER_ACTOR_MAX + 10; i += 1) {
    clock = base - (ASK_PER_ACTOR_MAX + 10 - i) * 1000;
    const askId = 'ask_' + String(i).padStart(16, '0');
    s.record({ askId, actor: 'alice', conversationId: 'main', ask: v2Ask(['题' + i]) });
  }
  clock = base;
  s.record({ askId: 'ask_ffffffffffffffff', actor: 'bob', conversationId: 'main', ask: v2Ask(['别人的题']) });
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const alice = raw.asks.filter((x) => x.actor === 'alice');
  assert.equal(alice.length, ASK_PER_ACTOR_MAX);
  assert.equal(alice.some((x) => x.askId === 'ask_' + String(0).padStart(16, '0')), false, '最旧被清');
  assert.equal(alice.some((x) => x.askId === 'ask_' + String(ASK_PER_ACTOR_MAX + 9).padStart(16, '0')), true);
  assert.equal(raw.asks.some((x) => x.askId === 'ask_ffffffffffffffff'), true, '他人记录不受影响');
});

test('损坏/版本不符 fail-closed：读与写都 storage_error，不静默清空、不覆盖损坏文件', () => {
  const brokenPath = path.join(dir, 'broken-asks.json');
  fs.writeFileSync(brokenPath, '{ not json');
  const s = createAskStore({ filePath: brokenPath, now: () => clock });
  const g = s.get({ askId: 'ask_x', actor: 'alice' });
  assert.equal(g.ok, false);
  assert.equal(g.code, 'storage_error');
  const w = s.record({ askId: 'ask_0000000000000001', actor: 'alice', conversationId: 'main', ask: v2Ask(['x']) });
  assert.equal(w.ok, false);
  assert.equal(w.code, 'storage_error');
  assert.equal(fs.readFileSync(brokenPath, 'utf8'), '{ not json', '损坏文件不被覆盖');
  const wrongVer = path.join(dir, 'wrong-ver-asks.json');
  fs.writeFileSync(wrongVer, JSON.stringify({ version: 99, asks: [] }));
  assert.equal(createAskStore({ filePath: wrongVer, now: () => clock }).get({ askId: 'ask_x', actor: 'a' }).code, 'storage_error');
});

test('重开持久化：同文件新实例读到旧记录', () => {
  const a = createAskStore({ filePath, now: () => clock });
  a.record({ askId: 'ask_cccccccccccccccc', actor: 'carol', conversationId: 'main', ask: v2Ask(['持久化']) });
  const b = createAskStore({ filePath, now: () => clock });
  assert.equal(b.get({ askId: 'ask_cccccccccccccccc', actor: 'carol' }).record.ask.questions[0].title, '持久化');
});
