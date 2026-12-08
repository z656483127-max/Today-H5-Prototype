// 记忆删除（cc 2026-12-08，用户拍板：默认保留聊天记录，另给「同时删除原话」选项）+ S4 删除分因。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forget-raw-'));
process.env.STORE_DATA_DIR = dir;
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');

const { createMessageStore, REDACTED_TEXT } = await import('./messageStore.js');
const { createMemoryStore } = await import('./memory.js');
const { ownerMemory } = await import('./application/memory.js');
const { openChatTurn } = await import('./chat/turn.js');

const ts = (d) => '2026-12-0' + d + 'T10:00:00+08:00';
function seed(actor) {
  const ms = createMessageStore();
  ms.append({ actor, conversationId: 'a', id: 'u1', role: 'user', text: '记住：我家门禁密码是4821', ts: ts(1) });
  ms.append({ actor, conversationId: 'a', id: 'a1', role: 'assistant', text: '记住了，门禁密码4821。', ts: ts(1), mode: 'real' });
  ms.append({ actor, conversationId: 'a', id: 'u2', role: 'user', text: '今天天气不错', ts: ts(2) });
  ms.append({ actor, conversationId: 'b', id: 'u3', role: 'user', text: '对了门禁密码是4821别忘了', ts: ts(3) });
  const saved = createMemoryStore().save(actor, { text: '我家门禁密码是4821', scope: 'global', certainty: 'stated', source: '对话 · 你说的' });
  assert.equal(saved.ok, true);
  return saved.fact.factId;
}

test('默认删除：记忆没了，聊天记录原样保留，情景记忆靠删除指纹不再捞回', () => {
  const actor = 'forget-default';
  const id = seed(actor);
  const r = ownerMemory(actor).clear(id);
  assert.equal(r.ok, true);
  assert.equal(r.raw, undefined);
  const items = createMessageStore().list({ actor, conversationId: 'a', limit: 20 }).items;
  assert.ok(items.some((m) => m.text.includes('4821')), '聊天记录保留');
  assert.ok(createMemoryStore().erasures(actor).length >= 1, '留下删除指纹');
});

test('勾「同时删除原话」：命中的原话和紧跟的回复变墓碑，序号不变；无关的不动；情景记忆和模型副本都不再有', () => {
  const actor = 'forget-raw';
  const id = seed(actor);
  const ms = createMessageStore();
  const before = ms.list({ actor, conversationId: 'a', limit: 20 });
  const r = ownerMemory(actor).clear(id, { withRaw: true });
  assert.equal(r.ok, true);
  assert.equal(r.raw.redacted, 3, '两句原话 + 一条复述回复');
  assert.deepEqual(r.raw.texts.sort(), ['对了门禁密码是4821别忘了', '记住：我家门禁密码是4821'].sort());
  const after = ms.list({ actor, conversationId: 'a', limit: 20 });
  assert.equal(after.highWatermark, before.highWatermark, '序号/水位不变（客户端增量同步不乱）');
  const byId = Object.fromEntries(after.items.map((m) => [m.id, m]));
  assert.equal(byId.u1.text, REDACTED_TEXT); assert.equal(byId.u1.redacted, true);
  assert.equal(byId.a1.text, REDACTED_TEXT);
  assert.equal(byId.u2.text, '今天天气不错');
  const disk = JSON.parse(fs.readFileSync(process.env.TOMORROW_MESSAGES_PATH, 'utf8')).conversations.filter((c) => c.actor === actor);
  assert.equal(JSON.stringify(disk).includes('4821'), false, '落盘里也没有原文');
  assert.equal(ms.userEpisodes({ actor }).some((e) => e.text === REDACTED_TEXT), false, '墓碑不进情景记忆');
  const turn = openChatTurn({ actor, conversationId: 'a', turnId: 't9', text: '我家门禁密码多少', signal: new AbortController().signal });
  assert.equal(turn.ok, true);
  const sent = JSON.stringify(turn.history || []);
  assert.equal(sent.includes(REDACTED_TEXT), false, '墓碑不进模型历史副本');
  // 幂等：再删一次相同内容什么都不动
  assert.deepEqual(ms.redactUserUtterances({ actor, matches: () => true }).texts.sort(), ['今天天气不错', '我家门禁密码多少'].sort(), '已是墓碑的不再命中');
});

test('S4 删除分因：系统撤下推断不留删除指纹（不会顺带挡掉相关原话）；用户删才留', () => {
  const actor = 'forget-reason';
  const mem = createMemoryStore();
  const a = mem.save(actor, { text: '他好像每周三晚上去游泳', scope: 'global', certainty: 'stated', source: 'x' });
  assert.equal(mem.remove(actor, a.fact.factId, a.fact.version, undefined, { reason: 'system_withdraw' }).ok, true);
  assert.equal(mem.erasures(actor).length, 0);
  const b = mem.save(actor, { text: '我前任叫王小雨', scope: 'global', certainty: 'stated', source: 'x' });
  assert.equal(mem.remove(actor, b.fact.factId, b.fact.version).ok, true);
  assert.equal(mem.erasures(actor).length, 1);
});

test('聊天里「删除这条」：没成事实的原话也能删——所有会话同句墓碑、留删除指纹、情景记忆不再有；空文本拒绝', async () => {
  const actor = 'forget-utterance';
  const { forgetUtterance } = await import('./application/messages.js');
  const ms = createMessageStore();
  ms.append({ actor, conversationId: 'x', id: 'u1', role: 'user', text: '我最近在吃舍曲林，医生说要吃半年。', ts: ts(1) });
  ms.append({ actor, conversationId: 'x', id: 'a1', role: 'assistant', text: '舍曲林要按医嘱吃。', ts: ts(1), mode: 'real' });
  ms.append({ actor, conversationId: 'y', id: 'u2', role: 'user', text: '今天加班', ts: ts(2) });
  assert.equal(forgetUtterance(actor, '  ').ok, false);
  const r = forgetUtterance(actor, '我最近在吃舍曲林，医生说要吃半年。');
  assert.equal(r.ok, true);
  assert.equal(r.redacted, 2);
  assert.equal(ms.userEpisodes({ actor }).map((e) => e.text).join('|'), '今天加班');
  assert.equal(createMemoryStore().erasures(actor).length, 1);
});
