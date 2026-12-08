// chat-voice-event-producers.test.mjs —— P0-1：聊天/语音原文进事件层（生产生产者接线）
//
// 断点（infoflow 审计 2026-12-08，主仓 c03c958）：
//   · events/record.js:11 的 candidateEvent 声明了 chat/voice，但全仓无生产调用；
//   · judge/eventSource.js 的 decideEventSource 对 chat/voice 走 default: invalid_input；
//   · events/ingest.js 只有 plan/memory/taboo/calendar/relation/feedback/retrieval 生产者。
//   → 判断层（A9 行为标签、T1-T9 维度、照见/发现、聊天自述的日状态）看不到聊天与语音。
//
// 本文件冻结「修好之后」的行为：
//   ① chatSourceOf/voiceSourceOf 经 decideEventSource 判型成功，带 turn 原文锚点与轮级幂等键；
//   ② events/ingest.js 新增 recordChatTurn/recordVoiceTurn 写入器 → 事件持久化且可读回；
//   ③ 真实 POST /api/chat 每轮写一条 channel=chat 的用户原文事件（带 conversationId/turnId/messageId 锚点），
//      同轮重放不产生第二条；语音轮（body.channel=voice）写 channel=voice；
//   ④ 语音笔记保存（POST /api/tomorrow/voice/notes）写 channel=voice 事件；
//   ⑤ 之前已失效的 day-state 自述链恢复：chat 事件文本可被 readDayState 的 mood/bodyState 派生读到；
//   ⑥ 「删除原话」同步事件墓碑（retireChatTurnEvents）。
//
// 隔离：本文件所有存储指向 os.tmpdir() 临时目录；不联网（模型分支不触发真实请求时直接断言事件层）。
import { test } from 'node:test';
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

// 先触发 store 打开与迁移（tomorrow_events 表由 031 迁移创建）。
const storeMod = await import(pathToFileURL(path.join(ROOT, 'server', 'store', 'index.js')).href);
try { storeMod.store.tasks.list({ limit: 1 }); } catch { /* migration side effect only */ }

const { decideEventSource, chatSourceOf, voiceSourceOf, chatTurnSourceKey } = await import(
  pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'judge', 'eventSource.js')).href);
const { recordChatTurn, recordVoiceTurn } = await import(
  pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'events', 'ingest.js')).href);
const { recordEvent, retireChatTurnEvents } = await import(
  pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'events', 'record.js')).href);
const { listEventsFor } = await import(
  pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'discovery', 'eventReader.js')).href);
const { eventIdOf } = await import(
  pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'events', 'identity.js')).href);
const { readDayState } = await import(
  pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'events', 'state.js')).href);
const { issueSession } = await import(pathToFileURL(path.join(ROOT, 'server', 'p5', 'auth.js')).href);
const chatRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'chat', 'route.js')).href);
const voiceNotesRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'voice', 'notes', 'route.js')).href);

const token = issueSession(ACTOR);
const eventsOf = (actor) => listEventsFor(actor, { feedbackIds: '[]' });
const chatEventsOf = (actor) => eventsOf(actor).filter((event) => event.channel === 'chat');
const voiceEventsOf = (actor) => eventsOf(actor).filter((event) => event.channel === 'voice');
const readJson = (response) => response.json();

function initialChatMessage(text) {
  const found = eventsOf(ACTOR).find((event) => event.channel === 'chat' && event.text === text);
  assert.ok(found, '聊天轮应写一条 channel=chat 事件（text=' + text + '）；实际渠道=' +
    JSON.stringify(eventsOf(ACTOR).map((event) => [event.channel, event.text])));
  return found;
}

// ==================================================================================
// ① 事件源判型：chat/voice 不再落 default 拒绝，带 turn 锚点 + 轮级幂等键
// ==================================================================================
test('eventSource：chat/voice 判型成功，原文锚点与轮级 sourceKey 齐全', () => {
  const chat = decideEventSource(chatSourceOf({
    actor: 'decide-actor', conversationId: 'conv-1', turnId: 'turn-1', messageId: 'user-turn-1',
    text: '我搬到上海了', occurredAt: '2026-12-08T02:00:00.000Z',
  }));
  assert.equal(chat.ok, undefined, 'chat 判型不应返回 ok:false');
  assert.equal(chat.kind, 'observation');
  assert.equal(chat.event.channel, 'chat');
  assert.equal(chat.event.text, '我搬到上海了');
  assert.equal(chat.event.sourceKey, 'chat|conv-1|turn-1|user');
  assert.equal(chat.event.occurredAt, '2026-12-08T02:00:00.000Z');
  assert.deepEqual(chat.event.tags.anchor.conversationId, 'conv-1');
  assert.deepEqual(chat.event.tags.anchor.turnId, 'turn-1');
  assert.deepEqual(chat.event.tags.anchor.messageId, 'user-turn-1');
  assert.equal(chat.event.tags.anchor.role, 'user');
  assert.equal(chat.event.tags.T4.trust, 'spoken');

  const voice = decideEventSource(voiceSourceOf({
    actor: 'decide-actor', conversationId: 'conv-1', utteranceId: 'utt-9', messageId: 'user-utt-9',
    text: '明天下午三点开会', occurredAt: Date.parse('2026-12-08T03:00:00.000Z'),
  }));
  assert.equal(voice.kind, 'observation');
  assert.equal(voice.event.channel, 'voice');
  assert.equal(voice.event.sourceKey, 'voice|conv-1|utt-9|user');
  assert.equal(voice.event.tags.anchor.turnId, 'utt-9');
  assert.equal(voice.event.tags.T4.transcribed, true, '语音转写来源必须显式标记 transcribed');

  const note = decideEventSource(voiceSourceOf({
    actor: 'decide-actor', voiceNoteId: 'voice-abc', operationId: 'op-1', text: '记一下：周末去爬山',
  }));
  assert.equal(note.event.sourceKey, 'voice-note|voice-abc');
  assert.equal(note.event.tags.anchor.voiceNoteId, 'voice-abc');
  assert.equal(note.event.tags.anchor.operationId, 'op-1');
  // 同摘要同轮的两个生产者（ingest 与 store/eventCommands 之外的直接 recordEvent）口径一致
  assert.equal(chatTurnSourceKey({ conversationId: 'conv-1', turnId: 'turn-1' }), 'chat|conv-1|turn-1|user');
});

// ==================================================================================
// ② ingest 写入器：持久化 + 原文可读回 + 轮级幂等
// ==================================================================================
test('ingest 生产者：recordChatTurn 持久化原文/锚点，同轮重放不产生第二条事件', () => {
  const written = recordChatTurn({
    actor: ACTOR, conversationId: 'conv-write', turnId: 'turn-write-1', messageId: 'user-turn-write-1',
    text: '我上周末搬到上海了，现在住在徐汇', occurredAt: '2026-12-08T04:00:00.000Z',
  });
  assert.equal(written.ok, true);
  assert.equal(written.eventId, eventIdOf(ACTOR, 'chat|conv-write|turn-write-1|user'));
  const saved = eventsOf(ACTOR).find((event) => event.event_id === written.eventId);
  assert.ok(saved, '事件应可读回');
  assert.equal(saved.channel, 'chat');
  assert.equal(saved.text, '我上周末搬到上海了，现在住在徐汇');
  assert.equal(saved.tags.anchor.conversationId, 'conv-write');
  assert.equal(saved.tags.anchor.turnId, 'turn-write-1');
  assert.equal(saved.tags.anchor.messageId, 'user-turn-write-1');

  const again = recordChatTurn({
    actor: ACTOR, conversationId: 'conv-write', turnId: 'turn-write-1', messageId: 'user-turn-write-1',
    text: '我上周末搬到上海了，现在住在徐汇', occurredAt: '2026-12-08T04:00:01.000Z',
  });
  assert.equal(again.ok, true);
  assert.equal(again.eventId, written.eventId, '同一轮重放必须复用同一事件 id');
  assert.equal(eventsOf(ACTOR).filter((event) => event.event_id === written.eventId).length, 1);

  const other = recordChatTurn({ actor: ACTOR, conversationId: 'conv-write', turnId: 'turn-write-2', text: '第二个问题' });
  assert.ok(other.ok);
  assert.notEqual(other.eventId, written.eventId, '不同轮次必须是不同事件');
});

test('ingest 生产者：recordVoiceTurn 落 channel=voice 并与语音笔记锚点绑定', () => {
  const written = recordVoiceTurn({
    actor: ACTOR, voiceNoteId: 'voice-note-x', operationId: 'op-x', text: '提醒我周四体检',
  });
  assert.equal(written.ok, true);
  const saved = voiceEventsOf(ACTOR).find((event) => event.event_id === written.eventId);
  assert.ok(saved);
  assert.equal(saved.channel, 'voice');
  assert.equal(saved.text, '提醒我周四体检');
  assert.equal(saved.tags.anchor.voiceNoteId, 'voice-note-x');
  assert.equal(saved.tags.T4.transcribed, true);
});

// ==================================================================================
// ③ 真实聊天入口：POST /api/chat 每轮一条 chat 事件；语音轮写 voice；重放不重复
// ==================================================================================
async function postChat(body) {
  const response = await chatRoute.POST(new Request('http://localhost/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-p5-session': token },
    body: JSON.stringify(body),
  }));
  assert.equal(response.status, 200);
  await response.text(); // 消费 SSE 流，确保后台生成收敛
  return response;
}

test('真实 POST /api/chat：用户原文进事件层（带 turn 锚点），同轮重放不重复，语音轮走 voice', async () => {
  const before = chatEventsOf(ACTOR).length;
  await postChat({ text: '我今天中午吃了牛肉面', conversationId: 'conv-route', turnId: 'turn-route-1', noTools: true });
  const first = initialChatMessage('我今天中午吃了牛肉面');
  assert.equal(chatEventsOf(ACTOR).length, before + 1, '一轮只写一条 chat 事件');
  assert.equal(first.tags.anchor.conversationId, 'conv-route');
  assert.equal(first.tags.anchor.turnId, 'turn-route-1');
  assert.equal(first.tags.anchor.messageId, 'user-turn-route-1');
  assert.ok(first.recorded_at, '事件必须有记录时间');

  // 同一 turnId 重放：消息账本按 turnId 幂等，事件也不得重复。
  await postChat({ text: '我今天中午吃了牛肉面', conversationId: 'conv-route', turnId: 'turn-route-1', noTools: true });
  assert.equal(chatEventsOf(ACTOR).length, before + 1, '同轮重放不得多写事件');

  // 语音轮：H5 实时语音把转写文本送进同一聊天链并带 channel=voice。
  await postChat({ text: '明早八点叫我起床', conversationId: 'conv-route', turnId: 'turn-route-voice-1', channel: 'voice', noTools: true });
  const voice = voiceEventsOf(ACTOR).find((event) => event.tags.anchor && event.tags.anchor.turnId === 'turn-route-voice-1');
  assert.ok(voice, '语音轮必须写 channel=voice 事件');
  assert.equal(voice.text, '明早八点叫我起床');
  assert.equal(voice.tags.anchor.conversationId, 'conv-route');
  assert.equal(chatEventsOf(ACTOR).some((event) => event.text === '明早八点叫我起床'), false, '语音轮不得再写成 chat 事件');

  // 助手回复不是「用户说的话」，不得进事件层（否则日状态/画像会拿模型的话当自述）。
  assert.equal(eventsOf(ACTOR).some((event) => event.channel === 'chat' && String(event.text || '').length > 0
    && String(event.text).includes('助手')), false);
});

// ==================================================================================
// ④ 语音笔记保存入口：确认后的转写写 voice 事件（note id 幂等）
// ==================================================================================
test('真实 POST /api/tomorrow/voice/notes：确认保存的语音转写写 voice 事件且同 operationId 幂等', async () => {
  const post = (body) => voiceNotesRoute.POST(new Request('http://localhost/api/tomorrow/voice/notes', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-p5-session': token },
    body: JSON.stringify(body),
  }));
  const first = await post({ text: '周五晚上和大学同学吃饭', operationId: 'voice-op-1' });
  assert.equal(first.status, 200);
  const firstBody = await readJson(first);
  assert.equal(firstBody.ok, true);
  assert.equal(firstBody.created, true);
  const noteId = firstBody.note.id;
  const saved = voiceEventsOf(ACTOR).filter((event) => event.tags.anchor && event.tags.anchor.voiceNoteId === noteId);
  assert.equal(saved.length, 1, '语音笔记确认保存后应有一条 voice 事件');
  assert.equal(saved[0].text, '周五晚上和大学同学吃饭');
  assert.equal(saved[0].tags.anchor.operationId, 'voice-op-1');

  const replay = await post({ text: '周五晚上和大学同学吃饭', operationId: 'voice-op-1' });
  assert.equal(replay.status, 200);
  assert.equal((await readJson(replay)).created, false);
  assert.equal(voiceEventsOf(ACTOR).filter((event) => event.tags.anchor && event.tags.anchor.voiceNoteId === noteId).length, 1,
    '同 operationId 重放不得多写 voice 事件');
});

// ==================================================================================
// ⑤ 日状态自述链：之前只声明 channel IN ('chat','voice') 的事件读取现在真的读得到
// ==================================================================================
test('日状态派生：chat 自述「好累」可被 readDayState 的 bodyState 读到', () => {
  const actor = 'daystate-event-owner';
  recordChatTurn({ actor, conversationId: 'conv-day', turnId: 'turn-day-1', messageId: 'user-turn-day-1', text: '今天好累' });
  const ds = readDayState({ actor, fields: ['bodyState', 'mood'] });
  assert.equal(ds.ok, true);
  assert.ok(ds.values.bodyState, '事件层的自述应派生 bodyState；实际=' + JSON.stringify(ds.values));
  assert.equal(ds.values.bodyState.value, '好累');
});

// ==================================================================================
// ⑥ 删除原话：事件层墓碑同步（原话删除后事件正文不可再读回）
// ==================================================================================
test('删除原话：retireChatTurnEvents 墓碑对应轮次事件正文', () => {
  const actor = 'retire-event-owner';
  const written = recordChatTurn({ actor, conversationId: 'conv-retire', turnId: 'turn-retire-1', messageId: 'user-turn-retire-1', text: '这句话我要删掉' });
  assert.ok(written.ok);
  const before = eventsOf(actor).find((event) => event.event_id === written.eventId);
  assert.equal(before.text, '这句话我要删掉');
  const retired = retireChatTurnEvents({ actor, conversationId: 'conv-retire', messageId: 'user-turn-retire-1' });
  assert.equal(retired.ok, true);
  assert.ok(retired.removed.includes(written.eventId));
  // 墓碑语义：读取模型（照见/发现等消费者）不再返回已删原话事件。
  const after = eventsOf(actor).find((event) => event.event_id === written.eventId);
  assert.equal(after, undefined, '墓碑后事件正文必须不可再被读取模型返回');
});

// 事件层幂等/隔离：未传 turnId 的旧式直接写入不能被本文件的轮级幂等键影响。
test('直接 recordEvent(chat) 旧调用不受轮级 sourceKey 影响（无 turnId 仍按事件身份去重）', () => {
  const actor = 'legacy-direct-chat-owner';
  const first = recordEvent({ actor, channel: 'chat', text: '旧式直接写入', sourceKey: 'legacy-direct-1' });
  const again = recordEvent({ actor, channel: 'chat', text: '旧式直接写入', sourceKey: 'legacy-direct-1' });
  assert.equal(first.ok, true);
  assert.equal(again.eventId, first.eventId);
});
