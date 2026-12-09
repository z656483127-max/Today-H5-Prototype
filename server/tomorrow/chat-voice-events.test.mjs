// P0-1 事件层：聊天/语音原文进事件层（recheck-回归 R-01/R-02/R-07 修复后冻结，2026-12-09）
//
// 背景（C:/todaycap/recheck-回归.md §2.1）：
//   R-01 合并后两套事件写入器同时上主链——chat/turn.js:69 recordUtteranceEvent（sourceKey=utterance:chat:…）
//        + application/chat.js:26-27 recordChatTurn/Voice（sourceKey=chat|<conv>|<turnId>|user）→ /api/chat 每轮写 2 条，
//        线上 136 轮 = 272 条（chat| 136 + utterance: 136）。
//   R-02 删除原话墓碑只删 158 两键（chat|/voice|），163 的 utterance: 行不删 → 事件层仍留完整原文。
//   R-07 events/ingest.js:52-60 重复导出 recordChatTurn/recordVoiceTurn（生产实际走 store/eventCommands.js）= 死代码。
//
// 修复后的契约（本文件逐条冻结）：
//   ① 唯一主链 = application/chat.js beginChat → store/eventCommands.recordChatTurn/recordVoiceTurn
//      → judge/eventSource 判型 → events/record.recordEvent（T1-T9 标签 + anchor 锚点 + 行为/日状态投影）。
//   ② chat/turn.js::openChatTurn 不再写任何事件（第二套写入器已删除）；events/ingest.js 不再导出重复定义。
//   ③ /api/chat 每轮恰好 1 条 chat|voice 事件；同轮重放不重复；语音轮（body.inputChannel=voice）写 voice 不写 chat。
//   ④ 删除原话（forgetUtterance / 删除记忆勾「同时删除原话」）→ 两代事件形状（158 轮级键 + 存量 utterance:）一起墓碑，
//      原文不可再被事件读取面（listEventsFor）读回，owner 隔离。
//   ⑤ 语音笔记确认保存（163 保留入口 recordUtteranceEvent）仍写 voice 事件且按 note id 幂等。
//
// 隔离：全部存储指向 os.tmpdir() 临时目录；模型关闭（REAL_MODEL_ENABLED=0，规则回复），不联网。
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-voice-events-'));
const ACTOR = 'chat-voice-events-owner';

Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: path.join(dir, 'store'),
  LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  P5_SESSION_SECRET: 'chat-voice-events-isolated-secret',
  TOMORROW_STATE_PATH: path.join(dir, 'state.json'),
  TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
  TOMORROW_MESSAGES_PATH: path.join(dir, 'messages.json'),
  TOMORROW_VOICE_NOTES_PATH: path.join(dir, 'voice-notes.json'),
  TOMORROW_SUPPRESSION_PATH: path.join(dir, 'suppression.json'),
  TOMORROW_SCENE_PATH: path.join(dir, 'scene.json'),
  TOMORROW_DEMO_SESSION: '1',
  TOMORROW_DEMO_ACTOR: ACTOR,
  SCHEDULER_ENABLED: '0',
  REAL_MODEL_ENABLED: '0',
  TOMORROW_EXTRACT_MODEL: '0',
  TOMORROW_MEMORY_STEWARD: '0',
});
delete process.env.TOMORROW_AUTHN_ENABLED;
delete process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED;
fs.mkdirSync(process.env.STORE_DATA_DIR, { recursive: true });
fs.mkdirSync(process.env.LEGACY_STORE_DIR, { recursive: true });

// 让 app/api/chat/route.js 的 '@/...' 别名与 next/server 可被 node --test 解析（同 t25-producers 的隔离做法）。
if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      if (specifier.startsWith('@/')) {
        const base = path.join(ROOT, specifier.slice(2));
        for (const candidate of [base + '.js', path.join(base, 'index.js')]) {
          if (fs.existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
        return { url: pathToFileURL(base).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}
if (process.cwd() !== ROOT) process.chdir(ROOT);

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

// 先触发 store 打开与迁移（tomorrow_events 表由迁移创建）。
const { ensureSqlite } = await import('../store/sqlite.js');
const db = ensureSqlite();
const { decideEventSource, chatSourceOf, voiceSourceOf, chatTurnSourceKey } = await import('./judge/eventSource.js');
const { recordChatTurn, recordVoiceTurn } = await import('../store/eventCommands.js');
const { recordEvent, retireChatTurnEvents } = await import('./events/record.js');
const { listEventsFor } = await import('./discovery/eventReader.js');
const { eventIdOf } = await import('./events/identity.js');
const { createMessageStore } = await import('./messageStore.js');
const { createMemoryStore } = await import('./memory.js');
const { ownerMemory } = await import('./application/memory.js');
const { forgetUtterance } = await import('./application/messages.js');
const { saveVoiceNote } = await import('./application/voiceNotes.js');
const { openChatTurn } = await import('./chat/turn.js');
const { issueSession } = await import('../p5/auth.js');
const chatRoute = await import('../../app/api/chat/route.js');

const token = issueSession(ACTOR);
const eventsOf = (actor) => listEventsFor(actor, { feedbackIds: '[]' });
const chatEventsOf = (actor) => eventsOf(actor).filter((event) => event.channel === 'chat');
const voiceEventsOf = (actor) => eventsOf(actor).filter((event) => event.channel === 'voice');
const countRows = (actor, channel) => db.prepare('SELECT COUNT(*) AS n FROM tomorrow_events WHERE actor=? AND channel=?').get(actor, channel).n;
const rowById = (actor, eventId) => db.prepare('SELECT event_id, text, deleted_at, delete_reason FROM tomorrow_events WHERE actor=? AND event_id=?').get(actor, eventId);

async function postChat(body, sessionToken = token) {
  const response = await chatRoute.POST(new Request('http://localhost/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-p5-session': sessionToken },
    body: JSON.stringify(body),
  }));
  assert.equal(response.status, 200);
  await response.text(); // 消费 SSE 流，确保后台生成收敛
  return response;
}
// ==================================================================================
// ① 事件源判型（158 主链）：chat/voice 有轮级 sourceKey 与原文锚点，不再落 default 拒绝
// ==================================================================================
test('事件源判型：chat/voice 有轮级 sourceKey+原文锚点，语音笔记按 note id 幂等', () => {
  const chat = decideEventSource(chatSourceOf({
    actor: 'decide-actor', conversationId: 'conv-1', turnId: 'turn-1', messageId: 'user-turn-1',
    text: '我搬到上海了', occurredAt: '2026-12-08T02:00:00.000Z',
  }));
  assert.equal(chat.kind, 'observation');
  assert.equal(chat.event.channel, 'chat');
  assert.equal(chat.event.text, '我搬到上海了');
  assert.equal(chat.event.sourceKey, 'chat|conv-1|turn-1|user');
  assert.equal(chat.event.tags.anchor.conversationId, 'conv-1');
  assert.equal(chat.event.tags.anchor.turnId, 'turn-1');
  assert.equal(chat.event.tags.anchor.messageId, 'user-turn-1');
  assert.equal(chat.event.tags.anchor.role, 'user');
  assert.equal(chat.event.tags.T4.trust, 'spoken');
  assert.equal(chat.event.occurredAt, '2026-12-08T02:00:00.000Z');

  const voice = decideEventSource(voiceSourceOf({
    actor: 'decide-actor', conversationId: 'conv-1', utteranceId: 'utt-9', messageId: 'user-utt-9',
    text: '明天下午三点开会', occurredAt: Date.parse('2026-12-08T03:00:00.000Z'),
  }));
  assert.equal(voice.event.channel, 'voice');
  assert.equal(voice.event.sourceKey, 'voice|conv-1|utt-9|user');
  assert.equal(voice.event.tags.anchor.turnId, 'utt-9');
  assert.equal(voice.event.tags.T4.transcribed, true, '语音转写来源必须显式标记 transcribed');

  const note = decideEventSource(voiceSourceOf({ actor: 'decide-actor', voiceNoteId: 'voice-abc', operationId: 'op-1', text: '记一下：周末去爬山' }));
  assert.equal(note.event.sourceKey, 'voice-note|voice-abc');
  assert.equal(note.event.tags.anchor.voiceNoteId, 'voice-abc');
  assert.equal(chatTurnSourceKey({ conversationId: 'conv-1', turnId: 'turn-1' }), 'chat|conv-1|turn-1|user');
});

// ==================================================================================
// ② 唯一主链写入器：store/eventCommands.recordChatTurn / recordVoiceTurn
// ==================================================================================
test('主链写入器 recordChatTurn：一行、带锚点、同轮重放幂等、不同轮不同事件', () => {
  const actor = 'main-chain-chat';
  const written = recordChatTurn({
    actor, conversationId: 'conv-write', turnId: 'turn-write-1', messageId: 'user-turn-write-1',
    text: '我上周末搬到上海了，现在住在徐汇', occurredAt: '2026-12-08T04:00:00.000Z',
  });
  assert.equal(written.ok, true);
  assert.equal(written.eventId, eventIdOf(actor, 'chat|conv-write|turn-write-1|user'));
  const saved = eventsOf(actor).find((event) => event.event_id === written.eventId);
  assert.ok(saved, '事件应可读回');
  assert.equal(saved.channel, 'chat');
  assert.equal(saved.text, '我上周末搬到上海了，现在住在徐汇');
  assert.equal(saved.tags.anchor.conversationId, 'conv-write');
  assert.equal(saved.tags.anchor.turnId, 'turn-write-1');
  assert.equal(saved.tags.anchor.messageId, 'user-turn-write-1');
  assert.equal(saved.tags.T4.trust, 'spoken');

  const again = recordChatTurn({
    actor, conversationId: 'conv-write', turnId: 'turn-write-1', messageId: 'user-turn-write-1',
    text: '我上周末搬到上海了，现在住在徐汇', occurredAt: '2026-12-08T04:00:01.000Z',
  });
  assert.equal(again.eventId, written.eventId, '同一轮重放必须复用同一事件 id');
  assert.equal(countRows(actor, 'chat'), 1);

  const other = recordChatTurn({ actor, conversationId: 'conv-write', turnId: 'turn-write-2', messageId: 'user-turn-write-2', text: '第二个问题' });
  assert.notEqual(other.eventId, written.eventId, '不同轮次必须是不同事件');
  assert.equal(countRows(actor, 'chat'), 2);
});

test('主链写入器 recordVoiceTurn：channel=voice、transcribed 标记、语音笔记锚点', () => {
  const actor = 'main-chain-voice';
  const turn = recordVoiceTurn({
    actor, conversationId: 'conv-voice', turnId: 'turn-voice-1', messageId: 'user-turn-voice-1',
    text: '明早八点叫我起床', occurredAt: '2026-12-08T05:00:00.000Z',
  });
  assert.equal(turn.ok, true);
  const saved = voiceEventsOf(actor).find((event) => event.event_id === turn.eventId);
  assert.equal(saved.channel, 'voice');
  assert.equal(saved.text, '明早八点叫我起床');
  assert.equal(saved.tags.anchor.conversationId, 'conv-voice');
  assert.equal(saved.tags.T4.transcribed, true);

  const note = recordVoiceTurn({ actor, voiceNoteId: 'voice-note-x', operationId: 'op-x', text: '提醒我周四体检' });
  assert.equal(note.eventId, eventIdOf(actor, 'voice-note|voice-note-x'));
  const noteRow = voiceEventsOf(actor).find((event) => event.event_id === note.eventId);
  assert.equal(noteRow.tags.anchor.voiceNoteId, 'voice-note-x');
  assert.equal(noteRow.tags.anchor.operationId, 'op-x');
});

// ==================================================================================
// ③ R-01 回归守卫：chat/turn.js 不再写事件（第二套写入器不得复活）
// ==================================================================================
test('R-01 守卫：openChatTurn 只落消息、不写事件（每轮一条由 application 层负责）', () => {
  const actor = 'turn-no-event';
  const signal = new AbortController().signal;
  const before = db.prepare('SELECT COUNT(*) AS n FROM tomorrow_events WHERE actor=?').get(actor).n;
  const turn = openChatTurn({ actor, conversationId: 'turn-conv', turnId: 'turn1', text: '今天中午吃了牛肉面', signal });
  assert.equal(turn.ok, true);
  try {
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM tomorrow_events WHERE actor=?').get(actor).n, before, 'openChatTurn 不得写事件');
    const items = createMessageStore().list({ actor, conversationId: 'turn-conv', limit: 20 }).items;
    assert.equal(items.length, 1, '消息仍按原链落账');
    assert.equal(items[0].text, '今天中午吃了牛肉面');
  } finally { turn.release(); }
});

// ==================================================================================
// ④ 真实 POST /api/chat：每轮恰好一条事件；重放不重复；语音轮走 voice
// ==================================================================================
test('真实 POST /api/chat：一轮恰好一条事件（chat），重放不重复，语音轮写 voice 不写 chat', async () => {
  const actor = ACTOR;
  const turns = [
    { text: '我今天中午吃了牛肉面', conversationId: 'conv-route', turnId: 'turn-route-1' },
    { text: '明早八点叫我起床', conversationId: 'conv-route', turnId: 'turn-route-voice-1', inputChannel: 'voice' },
    // H5 实时语音走 legacy 字段名（public/tomorrow.html 的 channel:"voice"）；合并后 route 曾只认 inputChannel
    { text: '用旧客户端字段的语音轮', conversationId: 'conv-route', turnId: 'turn-route-voice-legacy', channel: 'voice' },
    // 非法渠道值一律回落 chat（加性兼容，旧客户端零影响）
    { text: '非法渠道值回落文字', conversationId: 'conv-route', turnId: 'turn-route-bad-channel', channel: 'video' },
  ];
  for (const turn of turns) await postChat({ ...turn, noTools: true });
  // R-01 核心断言：四条用户轮次 → 恰四条事件（2 chat + 2 voice），不是 8 条。
  assert.equal(countRows(actor, 'chat'), 2, '每轮只写一条 chat 事件');
  assert.equal(countRows(actor, 'voice'), 2, '语音轮只写 voice 事件');
  assert.deepEqual(
    eventsOf(actor).filter((event) => ['chat', 'voice'].includes(event.channel)).map((event) => event.text).sort(),
    turns.map((turn) => turn.text).sort(),
    '事件集合=用户轮次集合（无重复、无助手回复、无错 channel）',
  );
  const chatEvent = chatEventsOf(actor).find((event) => event.text === turns[0].text);
  assert.equal(chatEvent.tags.anchor.conversationId, 'conv-route');
  assert.equal(chatEvent.tags.anchor.turnId, 'turn-route-1');
  assert.equal(chatEvent.tags.anchor.messageId, 'user-turn-route-1');
  const voiceEvent = voiceEventsOf(actor).find((event) => event.text === turns[1].text);
  assert.equal(voiceEvent.tags.anchor.turnId, 'turn-route-voice-1');
  const legacyVoiceEvent = voiceEventsOf(actor).find((event) => event.text === turns[2].text);
  assert.equal(legacyVoiceEvent.tags.anchor.turnId, 'turn-route-voice-legacy', 'H5 legacy channel 字段也必须标 voice');
  assert.equal(chatEventsOf(actor).some((event) => event.text === turns[3].text), true, '非法渠道值回落 chat');

  // 同一 turnId 重放：消息账本幂等，事件也不得重复。
  await postChat({ ...turns[0], noTools: true });
  assert.equal(countRows(actor, 'chat'), 2, '同轮重放不得多写事件');
  assert.equal(countRows(actor, 'voice'), 2);
});

// ==================================================================================
// ⑤ 语音笔记确认保存：163 保留入口（voice-note 幂等），不参与聊天轮双写
// ==================================================================================
test('语音笔记确认保存→voice 事件；同 operationId 重放不重复；不写 chat 事件', () => {
  const actor = 'voice-note-owner';
  const saved = saveVoiceNote({ actor, text: '明天下午三点给客户回电话', operationId: 'op-voice-1', now: Date.parse('2026-12-08T11:00:00Z') });
  assert.equal(saved.ok, true);
  assert.equal(saved.created, true);
  const rows = voiceEventsOf(actor);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].text, '明天下午三点给客户回电话');
  assert.ok(rows[0].identity_key.includes(saved.note.id), rows[0].identity_key);
  assert.equal(countRows(actor, 'chat'), 0);
  const replay = saveVoiceNote({ actor, text: '明天下午三点给客户回电话', operationId: 'op-voice-1' });
  assert.equal(replay.created, false);
  assert.equal(countRows(actor, 'voice'), 1, '同 operationId 重放不得多写 voice 事件');
});

// ==================================================================================
// ⑥ R-07 死代码守卫：ingest 不再重复导出；chat/turn 不再引事件写入器
// ==================================================================================
test('R-07 守卫：events/ingest 不再导出 recordChatTurn/recordVoiceTurn，chat/turn 不再引 events/record', async () => {
  const ingest = await import('./events/ingest.js');
  assert.equal(Object.hasOwn(ingest, 'recordChatTurn'), false, 'ingest 重复实现应已删除');
  assert.equal(Object.hasOwn(ingest, 'recordVoiceTurn'), false, 'ingest 重复实现应已删除');
  const ingestSource = fs.readFileSync(new URL('./events/ingest.js', import.meta.url), 'utf8');
  assert.doesNotMatch(ingestSource, /\bexport\s+function\s+(?:recordChatTurn|recordVoiceTurn)\b/, 'ingest 源文件不得残留重复定义');
  const turnSource = fs.readFileSync(new URL('./chat/turn.js', import.meta.url), 'utf8');
  assert.doesNotMatch(turnSource, /from\s+'[^']*events\/record/, 'chat/turn 不得再 import 事件写入器（唯一主链在 application/chat）');
  assert.doesNotMatch(turnSource, /\brecordUtteranceEvent\s*\(/, 'chat/turn 不得再调用 recordUtteranceEvent');
});

// ==================================================================================
// ⑦ R-02 删除原话：两代事件形状一起墓碑 + owner 隔离
// ==================================================================================
test('R-02 单元：retireChatTurnEvents 同时墓碑 158 轮级键与存量 utterance: 行', () => {
  const actor = 'retire-event-owner';
  const otherActor = 'retire-event-other';
  const turnId = 'turn-retire-1';
  const conversationId = 'conv-retire';
  const messageId = 'user-' + turnId;
  const text = '这句话我要删掉';
  // 158 主链事件（现行）
  const main = recordChatTurn({ actor, conversationId, turnId, messageId, text });
  // 163 存量形状（线上 136 行；由已删除的 chat/turn.js 写入器产生）——直接按旧 sourceKey 复刻。
  const legacy = recordEvent({ actor, channel: 'chat', text, sourceKey: 'utterance:chat:' + conversationId + ':' + messageId });
  // 语音通道旧形状（实时语音轮历史）
  const legacyVoice = recordEvent({ actor, channel: 'voice', text, sourceKey: 'utterance:voice:' + conversationId + ':' + messageId });
  assert.equal(main.ok, true);
  assert.equal(legacy.ok, true);
  assert.equal(legacyVoice.ok, true);
  assert.equal(eventsOf(actor).filter((event) => event.text === text).length, 3);

  const retired = retireChatTurnEvents({ actor, conversationId, messageId });
  assert.equal(retired.ok, true);
  assert.ok(retired.removed.includes(main.eventId), '158 主链事件必须墓碑');
  assert.ok(retired.removed.includes(legacy.eventId), 'utterance:chat 存量事件必须墓碑（R-02）');
  assert.ok(retired.removed.includes(legacyVoice.eventId), 'utterance:voice 存量事件必须墓碑（R-02）');
  for (const eventId of [main.eventId, legacy.eventId, legacyVoice.eventId]) {
    const row = rowById(actor, eventId);
    assert.equal(row.text, null, '墓碑后正文必须为 NULL: ' + eventId);
    assert.ok(row.deleted_at, '墓碑必须写 deleted_at: ' + eventId);
    assert.equal(row.delete_reason, 'user_forgot_raw');
  }
  assert.equal(eventsOf(actor).filter((event) => event.text === text).length, 0, '事件读取面不得再读回原文');

  // owner 隔离：另一个 owner 的同文事件不受影响。
  const otherMain = recordChatTurn({ actor: otherActor, conversationId, turnId, messageId, text });
  retireChatTurnEvents({ actor, conversationId, messageId });
  assert.equal(rowById(otherActor, otherMain.eventId).text, text, '不得误删他人事件');

  // 幂等：再删一次不报错（id 不存在/已墓碑均为无操作）。
  assert.equal(retireChatTurnEvents({ actor, conversationId, messageId }).ok, true);
});

// ==================================================================================
// ⑧ R-02 集成：聊天里「删除这条」→ 消息墓碑 + 两代事件原文全清
// ==================================================================================
test('R-02 集成：forgetUtterance 删原话后消息与两代事件都不可读回原文', async () => {
  const actor = ACTOR; // demo 单 owner 边界（actor.js:guardOwner）只允许会话 actor = TOMORROW_DEMO_ACTOR
  const conversationId = 'conv-forget';
  const turnId = 'fturn-1';
  const text = '我最近在吃舍曲林，医生说要吃半年。';
  await postChat({ text, conversationId, turnId, noTools: true });
  const mainId = eventIdOf(actor, chatTurnSourceKey({ conversationId, turnId, role: 'user' }));
  const legacySourceKey = 'utterance:chat:' + conversationId + ':user-' + turnId;
  recordEvent({ actor, channel: 'chat', text, sourceKey: legacySourceKey });
  const legacyId = eventIdOf(actor, legacySourceKey);
  assert.equal(eventsOf(actor).filter((event) => event.text === text).length, 2, '模拟线上双写存量：158 + utterance 各一行');

  const r = forgetUtterance(actor, text);
  assert.equal(r.ok, true);
  assert.equal(r.redacted, 2, '用户原话 + 紧跟的复述回复都墓碑');
  for (const eventId of [mainId, legacyId]) {
    const row = rowById(actor, eventId);
    assert.equal(row.text, null, '事件层原文必须清空: ' + eventId);
    assert.ok(row.deleted_at, 'delete_reason=' + row.delete_reason);
  }
  assert.equal(eventsOf(actor).filter((event) => event.text === text).length, 0, '事件读取面不得再读回被删原话');
});

// ==================================================================================
// ⑨ R-02 集成：删除记忆勾「同时删除原话」→ 两代事件原文全清
// ==================================================================================
test('R-02 集成：删除记忆 withRaw 后两代事件原文全清', () => {
  const actor = 'forget-memory-events';
  const conversationId = 'conv-mem';
  const turnId = 'mturn-1';
  const messageId = 'user-' + turnId;
  const text = '我家门禁密码是4821';
  const fact = createMemoryStore().save(actor, { text, scope: 'global', certainty: 'stated', source: '对话 · 你说的' });
  assert.equal(fact.ok, true);
  createMessageStore().append({ actor, conversationId, id: messageId, role: 'user', text });
  const main = recordChatTurn({ actor, conversationId, turnId, messageId, text });
  const legacy = recordEvent({ actor, channel: 'chat', text, sourceKey: 'utterance:chat:' + conversationId + ':' + messageId });
  assert.equal(main.ok, true);
  assert.equal(legacy.ok, true);

  const cleared = ownerMemory(actor).clear(fact.fact.factId, { withRaw: true });
  assert.equal(cleared.ok, true);
  assert.equal(cleared.raw.redacted, 1);
  for (const eventId of [main.eventId, legacy.eventId]) {
    const row = rowById(actor, eventId);
    assert.equal(row.text, null, '事件层原文必须清空: ' + eventId);
    assert.ok(row.deleted_at, 'delete_reason=' + row.delete_reason);
  }
  assert.equal(eventsOf(actor).filter((event) => event.text === text).length, 0);
});
