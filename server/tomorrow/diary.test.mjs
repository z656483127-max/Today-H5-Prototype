// 日记（cc 2026-12-09，对齐 Today「今天的每日记录」）：每天一篇，只从他那天说的话里写；删话/删记忆 → 那天作废重写；可删。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diary-'));
process.env.STORE_DATA_DIR = dir;
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');

const { groupByDay, parseDiary, diaryPrompt } = await import('./memory/diary.js');
const { listDiaries, refreshDiary, ensureDiaries, deleteDiary, diaryJob } = await import('./memory/diaryService.js');
const { createMessageStore } = await import('./messageStore.js');
const { createMemoryStore } = await import('./memory.js');
const { JOBS } = await import('./kernel/jobs.js');

const at = (s) => Date.parse(s);
let seq = 0;
function say(actor, text, ts, conversationId = 'main') {
  const m = createMessageStore();
  const r = m.append({ actor, conversationId, id: 'u-' + (++seq), role: 'user', text, ts });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r;
}
const fakeModel = (out) => async () => ({ ok: true, content: JSON.stringify(out) });

test('纯函数：按业务日分组、按时间排；事件必须在原话里有出处（防编）', () => {
  const days = groupByDay([{ text: 'b', ts: '2026-12-08T02:00:00Z' }, { text: 'a', ts: '2026-12-08T01:00:00Z' }, { text: 'c', ts: '2026-12-08T17:00:00Z' }],
    (ms) => new Date(ms + 8 * 3600e3).toISOString().slice(0, 10));
  assert.deepEqual([...days.keys()], ['2026-12-08', '2026-12-09']);
  assert.deepEqual(days.get('2026-12-08').map((u) => u.text), ['a', 'b']);
  const u = [{ text: '今天去医院复查膝盖，医生说恢复得不错', at: 1 }];
  const d = parseDiary({ title: '复查', text: '今天去医院复查了膝盖。', events: ['去医院复查膝盖', '和老板吵了一架'] }, u);
  assert.deepEqual(d.events, ['去医院复查膝盖'], '原话里没有的事丢掉');
  assert.equal(parseDiary({ text: '' }, u), null);
  assert.match(diaryPrompt('2026-12-08', u)[1].content, /复查膝盖/);
});

test('写入/读取：fresh 给正文；那天又说了新话 → stale 不给正文；删了 → deleted 不再重写', async () => {
  const actor = 'diary-a';
  say(actor, '今天去医院复查膝盖，医生说恢复得不错', '2026-12-08T02:00:00.000Z');
  say(actor, '晚上和老婆去吃了火锅', '2026-12-08T12:00:00.000Z');
  const w = await refreshDiary(actor, '2026-12-08', { transport: fakeModel({ title: '复查和火锅', text: '上午去医院复查膝盖，晚上和老婆吃火锅。', events: ['去医院复查膝盖', '和老婆吃火锅'] }) });
  assert.equal(w.ok, true, JSON.stringify(w));
  let item = listDiaries(actor).items.find((d) => d.day === '2026-12-08');
  assert.equal(item.state, 'fresh');
  assert.equal(item.title, '复查和火锅');
  assert.deepEqual(item.events, ['去医院复查膝盖', '和老婆吃火锅']);
  say(actor, '睡前看了会儿书', '2026-12-08T14:00:00.000Z');
  item = listDiaries(actor).items.find((d) => d.day === '2026-12-08');
  assert.equal(item.state, 'stale');
  assert.equal(item.text, undefined, '作废的不给正文');
  const del = deleteDiary(actor, '2026-12-08');
  assert.equal(del.ok, true);
  assert.equal(listDiaries(actor).items.find((d) => d.day === '2026-12-08').state, 'deleted');
  assert.deepEqual(ensureDiaries(actor, { now: at('2026-12-09T03:00:00Z'), transport: fakeModel({ text: 'x' }) }).due, [], '删了的不重写');
});

test('后台补写：缺的日子在后台写（同一人一批）；模型没开不写也不反复试', async () => {
  const actor = 'diary-b';
  say(actor, '周一开了一整天会', '2026-12-07T03:00:00.000Z');
  say(actor, '今天把季度报告交了', '2026-12-08T03:00:00.000Z');
  const r = ensureDiaries(actor, { now: at('2026-12-08T05:00:00Z'), transport: fakeModel({ title: '交报告', text: '今天把季度报告交了。', events: ['把季度报告交了'] }) });
  assert.deepEqual(r.due.sort(), ['2026-12-07', '2026-12-08']);
  await diaryJob(actor);
  const items = listDiaries(actor).items;
  assert.ok(items.every((d) => d.state === 'fresh'), JSON.stringify(items));
  const off = ensureDiaries('diary-c', { now: Date.now(), transport: async () => ({ mocked: true }) });
  assert.deepEqual(off.due, []);
});

test('删记忆 → 那句原话不进日记，那天的日记作废', async () => {
  const actor = 'diary-d';
  say(actor, '我对花生过敏', '2026-12-08T03:00:00.000Z');
  say(actor, '下午去超市买了菜', '2026-12-08T06:00:00.000Z');
  await refreshDiary(actor, '2026-12-08', { transport: fakeModel({ text: '我对花生过敏，下午去超市买了菜。', events: ['去超市买了菜'] }) });
  const mem = createMemoryStore();
  const saved = mem.save(actor, { text: '我对花生过敏', scope: 'global', certainty: 'stated', source: '对话 · 你说的' });
  assert.equal(listDiaries(actor).items.find((d) => d.day === '2026-12-08').state, 'fresh');
  const r = mem.removeForce(actor, saved.fact.factId);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(listDiaries(actor).items.find((d) => d.day === '2026-12-08').state, 'stale', '删了的记忆，那天的日记作废重写');
});

test('内核登记：memory.diary 在记忆车道、有开关、入口是 diaryService', () => {
  assert.equal(JOBS['memory.diary'].lane, 'memory');
  assert.equal(JOBS['memory.diary'].flag, 'TOMORROW_MEMORY_DIARY');
  assert.deepEqual(JOBS['memory.diary'].entry, ['server/tomorrow/memory/diaryService.js']);
});
