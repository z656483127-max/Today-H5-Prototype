// 12-10 隐私两件（对齐 Today「无痕对话不进记忆」「敏感话题先问再记」）：
// ①「这次聊天不记」：那几句照常显示在对话里，但不进记忆抽取、事件层、日记/情景（userEpisodes）、卡片素材；明说「记住…」照样记。
// ② 健康/钱/信仰类他亲口说的也不直写，进待确认（过敏、忌口照常直写；他主动上传的文件不受影响）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMessageStore } from './messageStore.js';
import { autoCommitEligible, fileCommitEligible, SENSITIVE } from './memory/autoCommit.js';
import { tomorrowPageSource } from '../../scripts/lib/page-source.mjs';

test('messageStore：private 只能标在用户消息上；userEpisodes 不给 private 的那几句；列表照常有（对话里看得到）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nomem-'));
  const s = createMessageStore({ filePath: path.join(dir, 'messages.json') });
  assert.equal(s.append({ actor: 'own-1', id: 'user-a', role: 'user', text: '我最近在看心理医生' , private: true }).ok, true);
  assert.equal(s.append({ actor: 'own-1', id: 'user-b', role: 'user', text: '周五交报告' }).ok, true);
  assert.equal(s.append({ actor: 'own-1', id: 'assistant-a', role: 'assistant', text: '好', private: true }).ok, false, '助手消息不能标 private');
  assert.deepEqual(s.userEpisodes({ actor: 'own-1' }).map((e) => e.text), ['周五交报告']);
  const listed = s.list({ actor: 'own-1', conversationId: 'main', limit: 10 });
  assert.equal(listed.items.length, 2, '对话里照常显示');
  assert.equal(listed.items.find((i) => i.id === 'user-a').private, true, '前端能认出这句是不记的');
  assert.equal(s.append({ actor: 'own-1', id: 'user-a', role: 'user', text: '我最近在看心理医生', private: true }).ok, true, '同轮重试不冲突');
});

test('接线：路由读 noMemory → 用户消息标 private；不记的轮不进事件层、不做抽取/承诺记忆；卡片素材跳过', () => {
  const route = fs.readFileSync(new URL('../../app/api/chat/route.js', import.meta.url), 'utf8');
  assert.match(route, /noMemory: parsed\.body\.noMemory === true/);
  const turn = fs.readFileSync(new URL('./chat/turn.js', import.meta.url), 'utf8');
  assert.match(turn, /\.\.\.\(noMemory === true \? \{ private: true \} : \{\}\)/);
  const chat = fs.readFileSync(new URL('./application/chat.js', import.meta.url), 'utf8');
  assert.match(chat, /if \(!turn\.noMemory\) observeUserTurn\(input, turn\)/);
  assert.match(chat, /async function admitMemory\(turn, signal, emit, assistantText = ''\) \{\r?\n  if \(turn\.noMemory\) return;/);
  assert.match(chat, /promised = turn\.noMemory \? null : rememberCommitment/);
  // R7.1 P0-1：显式记忆带真实 turn 来源字段（同义语义：明说「记住」照样记）。
  assert.match(chat, /remembered = rememberExplicit\(actor, turn\.text, \{ source: \{ conversationId: turn\.conversationId, messageId: turn\.user && turn\.user\.id, turnId: turn\.turnId, sourceKind: 'explicit_remember' \} \}\)/, '明说「记住」照样记');
  const conv = fs.readFileSync(new URL('../tck/sources/conversation.mjs', import.meta.url), 'utf8');
  assert.match(conv, /filter\(\(item\) => item\.private !== true\)/);
  const html = tomorrowPageSource();
  assert.match(html, /noMemory: !voice && window\.__v4NoMem \? window\.__v4NoMem\(convId, userWrap\) : undefined/);
  const v4 = fs.readFileSync(new URL('../../public/tomorrow-v4.js', import.meta.url), 'utf8');
  assert.match(v4, /这次聊天不记/);
});

test('敏感类：健康/钱/信仰他亲口说的也先进待确认；过敏忌口照常直写；上传的文件不受影响', () => {
  const said = (text, origin = text) => autoCommitEligible({ text, certainty: 'stated', type: 'fact', subject: 'self', evidence: origin }, origin);
  assert.equal(said('用户确诊了轻度抑郁'), false);
  assert.equal(said('用户月薪两万'), false);
  assert.equal(said('用户有二十万房贷'), false);
  assert.equal(said('用户的宗教信仰是佛教'), false);
  assert.ok(SENSITIVE.test('他有宗教信仰'));
  assert.equal(said('用户对花生过敏'), true, '安全相关照常记');
  assert.equal(said('用户不吃香菜'), true);
  assert.equal(said('用户在做产品经理'), true);
  assert.equal(fileCommitEligible({ text: '用户有高血压，每天吃药', certainty: 'stated', type: 'fact', subject: 'self' }, '我有高血压，每天吃药'), true, '主动上传的健康记录照常直写');
});

test('C4：年龄统一写「今年（2026 年）八岁」；过了那年给模型看时变「2026 年时」', async () => {
  const { naturalAgeYear } = await import('./memoryExtract.js');
  assert.equal(naturalAgeYear('用户的儿子叫小禾，2026年八岁'), '用户的儿子叫小禾，今年（2026 年）八岁');
  assert.equal(naturalAgeYear('用户的儿子五岁（2026 年），在上幼儿园大班'), '用户的儿子今年（2026 年）五岁，在上幼儿园大班');
  assert.equal(naturalAgeYear('用户的儿子今年（2026 年）五岁'), '用户的儿子今年（2026 年）五岁', '已是新写法不重复');
  assert.equal(naturalAgeYear('用户2026年3月入职'), '用户2026年3月入职', '只动年份+几岁');
  const src = fs.readFileSync(new URL('./memory/inject.js', import.meta.url), 'utf8');
  assert.match(src, /Number\(y\) < now \? y \+ ' 年时' : m/);
});

test('「不记」的那几句：发出时和刷新后都在时间行标「不记」', () => {
  const html = tomorrowPageSource();
  assert.equal((html.match(/if\(it\.private\)\{ (?:w|fresh)\.setAttribute\("data-nomem","1"\); \}/g) || []).length, 2);
  const v4 = fs.readFileSync(new URL('../../public/tomorrow-v4.js', import.meta.url), 'utf8');
  assert.match(v4, /userWrap\.setAttribute\('data-nomem', '1'\)/);
  const css = fs.readFileSync(new URL('../../public/tomorrow-lite.css', import.meta.url), 'utf8');
  assert.match(css, /\.msg\.user\[data-nomem\] \.meta::after\{content:' · 不记'/);
});

test('「不记」开关存服务端：按账号×会话；聊天入口以服务端为准（前端没带也生效）；路由开/关/列表', async () => {
  const os = await import('node:os'); const path = await import('node:path');
  const { setNoMemory, isNoMemory, noMemoryConversations } = await import('./noMemoryStore.js');
  const env = { STORE_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'nomem-')) };
  assert.equal(setNoMemory('own-1', 'main', true, { env }).ok, true);
  assert.equal(isNoMemory('own-1', 'main', { env }), true);
  assert.equal(isNoMemory('own-2', 'main', { env }), false, '别人的不受影响');
  setNoMemory('own-1', 'main', false, { env });
  assert.deepEqual(noMemoryConversations('own-1', { env }), []);
  assert.equal(setNoMemory('own-1', 'bad id!', true, { env }).code, 'invalid_input');
  const { POST, GET } = await import('../../app/api/tomorrow/conversations/nomemory/route.js');
  const sess = () => ({ ok: true, actor: 'own-1', headers: {} });
  const set = []; const res = await POST(new Request('http://x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ conversationId: 'c1', on: true }) }), {}, { ownerWriteSession: sess, set: (a, c, on) => { set.push([a, c, on]); return { ok: true, on, conversationId: c }; } });
  assert.equal(res.status, 200); assert.deepEqual(set, [['own-1', 'c1', true]]);
  const g = await GET(new Request('http://x'), {}, { ownerSession: sess, list: () => ['c1'] });
  assert.deepEqual((await g.json()).items, ['c1']);
  const chat = fs.readFileSync(new URL('./application/chat.js', import.meta.url), 'utf8');
  assert.match(chat, /if \(!input\.noMemory && isNoMemory\(input\.actor, input\.conversationId \|\| 'main'\)\) input = \{ \.\.\.input, noMemory: true \}/);
});
