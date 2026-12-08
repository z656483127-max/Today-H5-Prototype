// B4（cc 2026-12-08，对齐 Today：画像后台写好、他能改）：纠正 = 记成他说的一条记忆 → 旧说法对账失效 → 画像立刻重写；
// 画像不能直接手改（只由记忆写出、每段有依据）；高敏纠正照记但不进画像；普通聊天轮后画像过期会后台重写。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sumedit-'));
process.env.STORE_DATA_DIR = dir;
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');

const { correctSummary } = await import('./application/memorySummary.js');
const { readSummary, refreshSummary, ensureSummary, summaryJob } = await import('./memory/summaryService.js');
const { createMemoryStore } = await import('./memory.js');

// 假模型：对账请求 → 判「住杭州」过时；画像请求 → 按清单逐条写一段（依据就是那一条）
function fakeModel(calls) {
  return async ({ messages }) => {
    const sys = messages[0].content; const user = messages[1].content;
    calls.push(sys.includes('不再是现在的情况') ? 'outdated' : 'summary');
    if (sys.includes('不再是现在的情况')) {
      const m = user.match(/m(\d+)：我住在杭州/);
      return { ok: true, content: JSON.stringify({ outdated: m ? [{ id: 'm' + m[1], reason: '他说搬到上海了' }] : [] }) };
    }
    const items = [...user.matchAll(/m(\d+)：(.+)/g)];
    return { ok: true, content: JSON.stringify({ sections: items.map(([, n, t]) => ({ title: '', text: '你说过：' + t, basis: ['m' + n] })) }) };
  };
}

test('纠正画像：记成他说的、旧说法失效、画像立刻重写（不等 10 分钟间隔）', async () => {
  const actor = 'sum-fix';
  const store = createMemoryStore();
  store.save(actor, { text: '我住在杭州', scope: 'global', certainty: 'stated', source: 'x' });
  store.save(actor, { text: '我每天跑步', scope: 'global', certainty: 'stated', source: 'x' });
  const calls = [];
  await refreshSummary(actor, { store, transport: fakeModel(calls) });
  assert.match(readSummary(actor, { store }).text, /杭州/);
  const r = correctSummary(actor, '我已经搬到上海了', { store, transport: fakeModel(calls) });
  assert.equal(r.ok, true); assert.equal(r.updating, true); assert.equal(r.sensitive, false);
  await r.job;
  const s = readSummary(actor, { store });
  assert.equal(s.state, 'fresh');
  assert.match(s.text, /上海/); assert.doesNotMatch(s.text, /杭州/, '旧说法已失效，不再进画像');
  const live = store.list({ actor, scope: 'global' }).items.map((f) => f.text);
  assert.ok(live.includes('我已经搬到上海了'));
  assert.deepEqual(calls, ['summary', 'outdated', 'summary'], '先对账、后重写');
});

test('纠正校验：空的/太长的拒绝、什么都不写；高敏纠正照记但标出不进画像', async () => {
  const actor = 'sum-fix-2';
  const store = createMemoryStore();
  assert.equal(correctSummary(actor, ' ', { store }).ok, false);
  assert.equal(correctSummary(actor, 'x'.repeat(301), { store }).ok, false);
  assert.equal(store.list({ actor, scope: 'global' }).items.length, 0);
  const calls = [];
  const r = correctSummary(actor, '我现在在吃降压药', { store, transport: fakeModel(calls) });
  assert.equal(r.ok, true); assert.equal(r.sensitive, true);
  await r.job;
  assert.notEqual(readSummary(actor, { store }).state, 'fresh', '只有高敏事实 → 不写画像');
});

test('后台预写：有新事实且画像过期 → ensureSummary 起后台重写；画像新鲜 → 不调模型', async () => {
  const actor = 'sum-pregen';
  const store = createMemoryStore();
  store.save(actor, { text: '我在学日语', scope: 'global', certainty: 'stated', source: 'x' });
  const calls = [];
  const first = ensureSummary(actor, { store, transport: fakeModel(calls) });
  assert.equal(first.updating, true);
  await summaryJob(actor);
  assert.equal(readSummary(actor, { store }).state, 'fresh');
  const again = ensureSummary(actor, { store, transport: fakeModel(calls) });
  assert.equal(again.updating, undefined); assert.equal(calls.length, 1, '新鲜时不再调模型');
});

test('聊天轮后的记忆维护会顺带检查画像（接线）', () => {
  const src = fs.readFileSync(new URL('./chat/admission.js', import.meta.url), 'utf8');
  assert.match(src, /maintainMemory\([\s\S]*?\.finally\(\(\) => pregenSummary\(args\.actor\)\)/);
  assert.match(src, /reconcileStatement\([\s\S]*?\.finally\(\(\) => pregenSummary\(args\.actor\)\)/);
  // 调度内核（AGENT-ROLES §6.3）：维护/对账/检索注都经内核作业进入（同人记忆车道串行，画像重写不与维护并发）
  for (const kind of ['memory.maintain', 'memory.reconcile', 'memory.gloss', 'memory.extract']) assert.match(src, new RegExp("runJob\\('" + kind.replace('.', '\\.') + "'"));
});
