// P2 聊天/语音原文 → 事件层关联（infoflow 采集判断 P0-1，agent-163 2026-12-09）：
// 审计实测：5 句真实聊天消息后 tomorrow_events 总量 136→136，全历史 chat/voice channel 0 条；
// 代码里 recordEvent 早已支持 chat/voice（含情绪/身体状态投影），但没有任何生产生产者。
// 本测试锁定新增的生产者与接线：
//   recordUtteranceEvent({channel:'chat'|'voice', text, messageId}) → tomorrow_events 一行（幂等：同 messageId 只一行）
//   聊天轮 openChatTurn 落用户消息时自动记录（inputChannel='voice' 时 channel=voice）
//   语音笔记确认保存时自动记录 voice 事件（同 note id 幂等）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-voice-events-'));
Object.assign(process.env, {
  STORE_DATA_DIR: dir,
  STORE_BACKEND: 'sqlite',
  TOMORROW_MESSAGES_PATH: path.join(dir, 'messages.json'),
  TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
  TOMORROW_STATE_PATH: path.join(dir, 'tomorrow-state.json'),
  TOMORROW_VOICE_NOTES_PATH: path.join(dir, 'voice-notes.json'),
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
});
delete process.env.TOMORROW_AUTHN_ENABLED;
delete process.env.TOMORROW_CHAT_EVENTS;

const { ensureSqlite } = await import('../store/sqlite.js');
const { recordUtteranceEvent } = await import('./events/record.js');
const { openChatTurn } = await import('./chat/turn.js');
const { saveVoiceNote } = await import('./application/voiceNotes.js');

const db = () => ensureSqlite();
const rowOf = (eventId) => db().prepare('SELECT actor, channel, text, identity_key FROM tomorrow_events WHERE event_id=?').get(eventId);
const countOf = (actor, channel) => db().prepare('SELECT COUNT(*) AS n FROM tomorrow_events WHERE actor=? AND channel=?').get(actor, channel).n;

test('聊天原文 → chat 事件：一行、owner 正确、原文/身份键带消息号', () => {
  const actor = 'owner-chat-events';
  const r = recordUtteranceEvent({ actor, channel: 'chat', text: '我上周末搬到上海了，现在住在徐汇', messageId: 'user-turn-1', conversationId: 'conv-1', occurredAt: Date.parse('2026-12-08T10:00:00Z') });
  assert.equal(r.ok, true);
  assert.equal(r.channel, 'chat');
  const row = rowOf(r.eventId);
  assert.equal(row.actor, actor);
  assert.equal(row.channel, 'chat');
  assert.equal(row.text, '我上周末搬到上海了，现在住在徐汇');
  assert.ok(row.identity_key.includes('user-turn-1'), row.identity_key);
  assert.ok(row.identity_key.includes('conv-1'), row.identity_key);
});

test('幂等：同 messageId 重放不产生第二行（重试/重复轮次不膨胀）', () => {
  const actor = 'owner-chat-dedupe';
  const first = recordUtteranceEvent({ actor, channel: 'chat', text: '同一句话', messageId: 'user-turn-same', conversationId: 'conv-2' });
  const again = recordUtteranceEvent({ actor, channel: 'chat', text: '同一句话', messageId: 'user-turn-same', conversationId: 'conv-2' });
  assert.equal(first.ok, true);
  assert.equal(again.ok, true);
  assert.equal(again.eventId, first.eventId);
  assert.equal(countOf(actor, 'chat'), 1);
});

test('语音 channel 独立记录；不同消息号各自一行；空文本/缺参数显式拒绝', () => {
  const actor = 'owner-voice-events';
  const v = recordUtteranceEvent({ actor, channel: 'voice', text: '记录会议内容', messageId: 'voice-note-1' });
  assert.equal(v.ok, true);
  assert.equal(v.channel, 'voice');
  assert.equal(rowOf(v.eventId).channel, 'voice');
  recordUtteranceEvent({ actor, channel: 'voice', text: '第二段语音', messageId: 'voice-note-2' });
  assert.equal(countOf(actor, 'voice'), 2);
  assert.equal(countOf(actor, 'chat'), 0);
  assert.equal(recordUtteranceEvent({ actor, channel: 'chat', text: '   ', messageId: 'empty' }).ok, false);
  assert.equal(recordUtteranceEvent({ actor: '', channel: 'chat', text: 'x', messageId: 'm' }).ok, false);
  assert.equal(recordUtteranceEvent({ actor, channel: 'chat', text: 'x' }).ok, false);
});

test('owner 隔离：A 的聊天事件不进入 B 的事件键集合', () => {
  const a = 'owner-iso-a';
  const b = 'owner-iso-b';
  recordUtteranceEvent({ actor: a, channel: 'chat', text: 'A 的私事', messageId: 'a-1' });
  assert.equal(countOf(a, 'chat'), 1);
  assert.equal(countOf(b, 'chat'), 0);
  const foreign = db().prepare('SELECT COUNT(*) AS n FROM tomorrow_events WHERE text=? AND actor=?').get('A 的私事', b).n;
  assert.equal(foreign, 0);
});

test('聊天轮接线：openChatTurn 落用户消息后自动写 chat 事件（inputChannel=voice → voice 事件）', () => {
  const actor = 'owner-turn-events';
  const signal = new AbortController().signal;
  const chatTurn = openChatTurn({ actor, conversationId: 'turn-conv', turnId: 'turn1', text: '今天中午吃了牛肉面', signal });
  assert.equal(chatTurn.ok, true);
  try {
    const rows = db().prepare("SELECT channel, text, identity_key FROM tomorrow_events WHERE actor=? AND channel IN ('chat','voice') ORDER BY rowid").all(actor);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].channel, 'chat');
    assert.equal(rows[0].text, '今天中午吃了牛肉面');
    assert.ok(rows[0].identity_key.includes('user-turn1'), rows[0].identity_key);
  } finally { chatTurn.release(); }

  const voiceTurn = openChatTurn({ actor, conversationId: 'turn-conv', turnId: 'turn2', text: '这句是语音转写', signal, inputChannel: 'voice' });
  assert.equal(voiceTurn.ok, true);
  try {
    const rows = db().prepare("SELECT channel, text FROM tomorrow_events WHERE actor=? AND channel IN ('chat','voice') ORDER BY rowid").all(actor);
    assert.equal(rows.length, 2);
    assert.equal(rows[1].channel, 'voice');
    assert.equal(rows[1].text, '这句是语音转写');
  } finally { voiceTurn.release(); }
});

test('语音笔记确认保存 → voice 事件；同 operationId 重放不重复', () => {
  const actor = 'owner-voice-note';
  const saved = saveVoiceNote({ actor, text: '明天下午三点给客户回电话', operationId: 'op-voice-1', now: Date.parse('2026-12-08T11:00:00Z') });
  assert.equal(saved.ok, true);
  assert.equal(saved.created, true);
  const rows = db().prepare("SELECT channel, text, identity_key FROM tomorrow_events WHERE actor=? AND channel='voice'").all(actor);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].text, '明天下午三点给客户回电话');
  assert.ok(rows[0].identity_key.includes(saved.note.id), rows[0].identity_key);
  const replay = saveVoiceNote({ actor, text: '明天下午三点给客户回电话', operationId: 'op-voice-1' });
  assert.equal(replay.ok, true);
  assert.equal(replay.created, false);
  assert.equal(db().prepare("SELECT COUNT(*) AS n FROM tomorrow_events WHERE actor=? AND channel='voice'").get(actor).n, 1);
});

test.after(() => { try { db().close(); } catch { /* closed */ } });
