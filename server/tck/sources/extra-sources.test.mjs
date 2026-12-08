// extra-sources.test.mjs —— ⑦ 今天卡片补信息源（DSH 2026-12-06）：calendar / relations / voiceNotes 三源。
// 验收口径：三源注册进 SOURCES（默认关：TCK_SOURCE_<NAME>=1 才进采集，开关全关 sourceRuns 与既有 3 源逐字一致）；
// 各自投影口径（ID 可追溯 / kind / occurredAt / 截断）；真实存储读口（calendarStore / relationGraph / voiceNotes）；
// 单源失败不拖垮整体（sourceRuns 留痕）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { collectFacts, BASE_SOURCES, EXTRA_SOURCES, SOURCES, sourcesFor } from './index.mjs';
import calendar, { CALENDAR_SOURCE, CALENDAR_FLAG } from './calendar.mjs';
import relations, { RELATIONS_SOURCE, RELATIONS_FLAG, relationsPathOf } from './relations.mjs';
import voiceNotes, { VOICE_NOTES_SOURCE, VOICE_NOTES_FLAG } from './voiceNotes.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tck-extra-sources-'));
const ACTOR = 'demo-operator';
test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });

const calendarPath = path.join(dir, 'calendar.json');
const relationsPath = path.join(dir, 'relations.json');
const voicePath = path.join(dir, 'voice-notes.json');

const baseEnv = () => ({
  TOMORROW_CALENDAR_PATH: calendarPath,
  TOMORROW_RELATIONS_PATH: relationsPath,
  TOMORROW_VOICE_NOTES_PATH: voicePath,
  TOMORROW_MESSAGES_PATH: path.join(dir, 'messages.json'),
  TOMORROW_CONVERSATIONS_PATH: path.join(dir, 'conversations.json'),
  TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
});
const allOn = () => ({
  ...baseEnv(),
  [CALENDAR_FLAG]: '1',
  [RELATIONS_FLAG]: '1',
  [VOICE_NOTES_FLAG]: '1',
});
// 开关全开时也把基线 3 源注入成空读口：本测试只断言三新源的投影，不碰 sqlite/真实消息文件。
const emptyBaseStores = () => ({
  messageStore: { list: () => ({ ok: true, items: [] }) },
  readConversationRows: () => ({ ok: true, rows: [] }),
  conversationPath: path.join(dir, 'conversations.json'),
  readMemoryFacts: () => ({ ok: true, facts: [] }),
  memoryPath: path.join(dir, 'memory.json'),
  tasks: { list: () => [] },
});
const NOW = new Date('2026-12-07T06:00:00.000Z');

function seedCalendar(extra = []) {
  fs.writeFileSync(calendarPath, JSON.stringify({
    version: 1,
    entries: [
      { id: 'cal-1', actor: ACTOR, title: '周会', startAt: '2026-12-07T02:00:00.000Z', endAt: '2026-12-07T03:00:00.000Z', allDay: false, createdAt: '2026-12-06T08:00:00.000Z' },
      { id: 'cal-2', actor: ACTOR, title: '全天团建', startAt: '2026-12-08T00:00:00.000Z', endAt: null, allDay: true, createdAt: '2026-12-06T09:00:00.000Z' },
      { id: 'cal-x', actor: 'other-actor', title: '他人的日程', startAt: '2026-12-09T00:00:00.000Z', endAt: null, allDay: false, createdAt: '2026-12-06T09:00:00.000Z' },
      ...extra,
    ],
  }));
}
function seedRelations() {
  fs.writeFileSync(relationsPath, JSON.stringify({
    version: 1,
    edges: [
      { id: 'rel-1', actor: ACTOR, from: '张三', to: '李四', kind: 'fact', depth: 'peripheral', strength: 2, updatedAt: 1730000000000 },
      { id: 'rel-2', actor: ACTOR, from: '张三', to: '王五', kind: 'intent', depth: 'core', strength: 1, updatedAt: 1730000001000 },
      { id: 'rel-x', actor: 'other-actor', from: '赵六', to: '钱七', kind: 'fact', depth: 'core', strength: 1, updatedAt: 1730000002000 },
    ],
  }));
}
function seedVoice() {
  fs.writeFileSync(voicePath, JSON.stringify({
    version: 1,
    actors: {
      [ACTOR]: [
        { id: 'voice-1', text: '记得周五前把报价单发给华东团队', source: '语音 · 转写', at: 1730000005000 },
        { id: 'voice-2', text: '客户说周三再来确认预算', source: '语音 · 转写', at: 1730000004000 },
      ],
      'other-actor': [{ id: 'voice-x', text: '他人速记', source: '语音 · 转写', at: 1730000006000 }],
    },
  }));
}

test('三源注册进 SOURCES（默认关）：开关全关 sourcesFor/sourceRuns 与既有 3 源逐字一致', async () => {
  assert.equal(BASE_SOURCES.length, 3, '基线 3 源不动');
  assert.deepEqual(EXTRA_SOURCES.map((s) => s.name), [CALENDAR_SOURCE, RELATIONS_SOURCE, VOICE_NOTES_SOURCE]);
  assert.deepEqual(SOURCES.map((s) => s.name), ['conversation', 'memory', 'task', 'calendar', 'relations', 'voiceNotes']);
  for (const s of EXTRA_SOURCES) assert.equal(s.enabled({}), false, s.name + ' 默认关');
  assert.equal(calendar.enabled({ [CALENDAR_FLAG]: '1' }), true);
  assert.equal(relations.enabled({ [RELATIONS_FLAG]: '1' }), true);
  assert.equal(voiceNotes.enabled({ [VOICE_NOTES_FLAG]: '1' }), true);
  assert.deepEqual(sourcesFor(baseEnv()).map((s) => s.name), ['conversation', 'memory', 'task'], '开关全关：与既有源集合逐字一致');
  const runs = await collectFacts({ actor: ACTOR, now: NOW, env: baseEnv(), stores: emptyBaseStores() });
  assert.deepEqual(runs.sourceRuns.map((r) => r.name), ['conversation', 'memory', 'task']);
  assert.equal(runs.facts.length, 0);
});

test('逐个开关：TCK_SOURCE_<NAME>=1 才进采集，三开关全开按注册顺序追加', () => {
  assert.deepEqual(sourcesFor({ ...baseEnv(), [CALENDAR_FLAG]: '1' }).map((s) => s.name),
    ['conversation', 'memory', 'task', 'calendar']);
  assert.deepEqual(sourcesFor({ ...baseEnv(), [RELATIONS_FLAG]: '1' }).map((s) => s.name),
    ['conversation', 'memory', 'task', 'relations']);
  assert.deepEqual(sourcesFor({ ...baseEnv(), [VOICE_NOTES_FLAG]: '1' }).map((s) => s.name),
    ['conversation', 'memory', 'task', 'voiceNotes']);
  assert.deepEqual(sourcesFor(allOn()).map((s) => s.name),
    ['conversation', 'memory', 'task', 'calendar', 'relations', 'voiceNotes']);
});

test('calendar 源（真实 calendarStore 读口）：投影 kind=event、ID/ref 可追溯、倒序、他人不读', async () => {
  seedCalendar();
  const { facts, sourceRuns } = await collectFacts({ actor: ACTOR, now: NOW, env: allOn(), stores: emptyBaseStores() });
  const run = sourceRuns.find((r) => r.name === 'calendar');
  assert.equal(run.ok, true);
  assert.equal(run.count, 2);
  const calFacts = facts.filter((f) => f.source === 'calendar');
  assert.equal(calFacts.length, 2, '他人日程不读');
  assert.equal(calFacts[0].id, 'cal:cal-2', '按 startAt 倒序（最新的在前）');
  assert.deepEqual(calFacts[0].ref, { calendarEntryId: 'cal-2' });
  assert.equal(calFacts[0].kind, 'event');
  assert.equal(calFacts[0].occurredAt, '2026-12-08T00:00:00.000Z');
  assert.equal(calFacts[0].text, '全天团建：全天 2026-12-08T00:00:00.000Z');
  assert.equal(calFacts[0].meta.allDay, true);
  assert.equal(calFacts[1].id, 'cal:cal-1');
  assert.equal(calFacts[1].text, '周会：2026-12-07T02:00:00.000Z – 2026-12-07T03:00:00.000Z');
  assert.equal(calFacts[1].meta.allDay, false);
});

test('relations 源（真实 relationGraph 读口）：core→peripheral→stranger 顺序、updatedAt 倒序、kind=contact', async () => {
  seedRelations();
  const { facts } = await collectFacts({ actor: ACTOR, now: NOW, env: allOn(), stores: emptyBaseStores() });
  const relFacts = facts.filter((f) => f.source === 'relations');
  assert.equal(relFacts.length, 2, '他人边不读');
  assert.equal(relFacts[0].id, 'rel:rel-2', 'core 优先，同深度按 updatedAt 倒序');
  assert.equal(relFacts[1].id, 'rel:rel-1');
  assert.equal(relFacts[0].kind, 'contact');
  assert.equal(relFacts[0].text, '张三 → 王五（意图 · 核心 · 强度 1）');
  assert.deepEqual(relFacts[0].ref, { relationEdgeId: 'rel-2' });
  assert.deepEqual(relFacts[0].meta, { kind: 'intent', depth: 'core', strength: 1 });
  assert.ok(Number.isFinite(Date.parse(relFacts[0].occurredAt)));
});

test('voiceNotes 源（真实 voiceNotes 读口）：新→旧、kind=message、occurredAt 由 at 派生', async () => {
  seedVoice();
  const { facts } = await collectFacts({ actor: ACTOR, now: NOW, env: allOn(), stores: emptyBaseStores() });
  const voiceFacts = facts.filter((f) => f.source === 'voiceNotes');
  assert.equal(voiceFacts.length, 2, '他人速记不读');
  assert.equal(voiceFacts[0].id, 'voice:voice-1', '存储序新→旧');
  assert.equal(voiceFacts[0].kind, 'message');
  assert.equal(voiceFacts[0].text, '记得周五前把报价单发给华东团队');
  assert.equal(voiceFacts[0].occurredAt, new Date(1730000005000).toISOString());
  assert.deepEqual(voiceFacts[0].ref, { voiceNoteId: 'voice-1' });
  assert.deepEqual(voiceFacts[0].meta, { source: '语音 · 转写' });
});

test('单源失败不拖垮整体：calendar 损坏 → sourceRuns 记失败，relations/voiceNotes 照常', async () => {
  fs.writeFileSync(calendarPath, '{ broken json');
  seedRelations();
  seedVoice();
  const { facts, sourceRuns } = await collectFacts({ actor: ACTOR, now: NOW, env: allOn(), stores: emptyBaseStores() });
  const run = sourceRuns.find((r) => r.name === 'calendar');
  assert.equal(run.ok, false);
  assert.equal(run.count, 0);
  assert.ok(run.error.length > 0, '失败必须带 error');
  assert.equal(sourceRuns.find((r) => r.name === 'relations').ok, true);
  assert.equal(sourceRuns.find((r) => r.name === 'voiceNotes').ok, true);
  assert.ok(facts.some((f) => f.source === 'relations'));
  assert.ok(facts.some((f) => f.source === 'voiceNotes'));
  assert.ok(!facts.some((f) => f.source === 'calendar'));
});

test('limit 封顶在源内：只取最新 1 条日程（FACT_TEXT_MAX 截断为防御性上限，源存储本身 ≤2000）', async () => {
  seedCalendar();
  fs.writeFileSync(relationsPath, JSON.stringify({ version: 1, edges: [] }));
  fs.writeFileSync(voicePath, JSON.stringify({ version: 1, actors: { [ACTOR]: [] } }));
  const { facts } = await collectFacts({ actor: ACTOR, now: NOW, env: allOn(), stores: emptyBaseStores(), limit: 1 });
  const calFacts = facts.filter((f) => f.source === 'calendar');
  assert.equal(calFacts.length, 1, 'limit 封顶在源内');
  assert.equal(calFacts[0].id, 'cal:cal-2', '最新 startAt 在前');
  assert.equal(relationsPathOf(allOn()), relationsPath, 'relationsPathOf 读 env.TOMORROW_RELATIONS_PATH');
});
