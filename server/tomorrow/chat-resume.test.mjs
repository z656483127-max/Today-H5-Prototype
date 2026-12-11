// E1 断线续传（2026-12-11）：运行缓冲 / 续看接口 / 停止接口 / 前端自动续看 / 入口接线。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { openRun, resumeRun, cancelRun, getRun, sseFrame, detachEnabled, __resetRunBuffer, MAX_EVENTS } from './runBuffer.js';
import { GET as eventsGET } from '../../app/api/chat/runs/[runId]/events/route.js';
import { POST as cancelPOST } from '../../app/api/chat/runs/[runId]/cancel/route.js';
import { tomorrowPageSource } from '../../scripts/lib/page-source.mjs';

const owner = (actor) => () => ({ ok: true, actor, headers: {} });

test('缓冲：按序号存、续看先补发再实时、结束后仍可补看；只能看本人的', () => {
  __resetRunBuffer();
  const run = openRun({ actor: 'u1', runId: 't1' });
  run.push('turn.started', { a: 1 });
  run.push('message.delta', { delta: '你' });
  const live = [];
  const r = resumeRun('u1', 't1', 1, (f) => live.push(f));
  assert.equal(r.ok, true);
  assert.deepEqual(r.backlog.map((f) => f.seq), [2]);
  run.push('message.delta', { delta: '好' });
  run.push('turn.completed', { turnId: 't1' });
  run.close();
  assert.deepEqual(live.map((f) => f && f.seq), [3, 4, null]);
  const late = resumeRun('u1', 't1', 2);
  assert.equal(late.done, true);
  assert.deepEqual(late.backlog.map((f) => f.event), ['message.delta', 'turn.completed']);
  assert.equal(resumeRun('u2', 't1', 0).code, 'run.not_found', '别人的看不到');
  assert.equal(sseFrame({ seq: 3, event: 'x', data: { a: 1 } }), 'id: 3\nevent: x\ndata: {"a":1}\n\n');
});

test('缓冲：被挤掉的旧段不能续（如实告知），停止只停本人的、会触发生成的 abort', () => {
  __resetRunBuffer();
  const run = openRun({ actor: 'u1', runId: 'big' });
  for (let i = 0; i < MAX_EVENTS + 3; i++) run.push('message.delta', { i });
  assert.equal(resumeRun('u1', 'big', 0).code, 'run.gone');
  assert.equal(resumeRun('u1', 'big', 10).ok, true);
  const ac = new AbortController();
  openRun({ actor: 'u1', runId: 'c1', abort: ac });
  assert.equal(cancelRun('u2', 'c1').ok, false);
  assert.equal(cancelRun('u1', 'c1').ok, true);
  assert.equal(ac.signal.aborted, true);
  assert.equal(getRun('u1', 'c1').cancelled, true);
  assert.equal(detachEnabled({}), false);
  assert.equal(detachEnabled({ TOMORROW_CHAT_DETACH: '1' }), true);
});

test('续看接口：补发 + 实时 + 结束关流；Last-Event-ID 也认；不存在的给 run.unavailable', async () => {
  __resetRunBuffer();
  const run = openRun({ actor: 'u1', runId: 't2' });
  run.push('turn.started', {});
  run.push('message.delta', { delta: 'A' });
  const res = await eventsGET(new Request('http://x/api/chat/runs/t2/events?after=1'), { params: { runId: 't2' } }, { ownerSession: owner('u1') });
  setTimeout(() => { run.push('turn.completed', { turnId: 't2' }); run.close(); }, 20);
  const text = await res.text();
  assert.match(text, /id: 2\nevent: message\.delta/);
  assert.match(text, /id: 3\nevent: turn\.completed/);
  assert.doesNotMatch(text, /id: 1\n/);
  const res2 = await eventsGET(new Request('http://x/api/chat/runs/t2/events', { headers: { 'last-event-id': '2' } }), { params: { runId: 't2' } }, { ownerSession: owner('u1') });
  const t2 = await res2.text();
  assert.doesNotMatch(t2, /id: 2\n/);
  assert.match(t2, /id: 3\n/);
  const miss = await (await eventsGET(new Request('http://x/api/chat/runs/nope/events'), { params: { runId: 'nope' } }, { ownerSession: owner('u1') })).text();
  assert.match(miss, /event: run\.unavailable[\s\S]*run\.not_found/);
  const bad = await eventsGET(new Request('http://x'), { params: { runId: '../x' } }, { ownerSession: owner('u1') });
  assert.equal(bad.status, 400);
});

test('停止接口：本人可停；结束的 / 不存在的 404', async () => {
  __resetRunBuffer();
  const ac = new AbortController();
  openRun({ actor: 'u1', runId: 't3', abort: ac });
  const ok = await cancelPOST(new Request('http://x', { method: 'POST' }), { params: { runId: 't3' } }, { ownerWriteSession: owner('u1') });
  assert.equal(ok.status, 200);
  assert.equal(ac.signal.aborted, true);
  const miss = await cancelPOST(new Request('http://x', { method: 'POST' }), { params: { runId: 'zz' } }, { ownerWriteSession: owner('u1') });
  assert.equal(miss.status, 404);
});

test('入口接线：开关开才解绑；断线不 abort；响应带 X-Run-Resume', () => {
  const src = fs.readFileSync(new URL('../../app/api/chat/route.js', import.meta.url), 'utf8');
  assert.match(src, /const signal = detach \? abort\.signal : AbortSignal\.any\(\[req\.signal, abort\.signal\]\)/);
  assert.match(src, /if \(detach\) return detachedResponse\(/);
  assert.match(src, /cancel\(\) \{ live = null;[^}]*\}, \/\/ 断线 ≠ 停止/);
  assert.match(src, /'X-Run-Resume': '\/api\/chat\/runs\/'/);
});

// 前端：从 tomorrow.html 抠出 sseConsume，喂两段流（第一段中途断），验证自动续看、不重复、收到结束才停
function loadSseConsume(apiStream) {
  const html = tomorrowPageSource();
  const start = html.indexOf('  function sseConsume(resp, onEvent, st){');
  const end = html.indexOf('  function refreshMain(pages)', start);
  assert.ok(start > 0 && end > start);
  const ctx = { window: {}, TextDecoder, setTimeout: (fn) => setTimeout(fn, 0), Math, Number, Promise, apiStream };
  vm.createContext(ctx);
  vm.runInContext(html.slice(start, end) + '\nthis.sseConsume = sseConsume;', ctx);
  return ctx.sseConsume;
}
function streamOf(chunks, { failAtEnd = false, headers = {} } = {}) {
  const enc = new TextEncoder();
  let i = 0;
  return {
    ok: true,
    headers: { get: (k) => headers[k] || null },
    body: { getReader: () => ({ read: () => (i < chunks.length ? Promise.resolve({ done: false, value: enc.encode(chunks[i++]) }) : failAtEnd ? Promise.reject(new Error('network lost')) : Promise.resolve({ done: true })) }) },
  };
}

test('前端 sseConsume：断线后带序号续看、不重复、拿到结束事件为止；没有续传头 = 旧行为', async () => {
  const asked = [];
  const sse = loadSseConsume((method, path) => {
    asked.push(method + ' ' + path);
    return Promise.resolve(streamOf(['id: 2\nevent: message.delta\ndata: {"delta":"B"}\n\n', 'id: 3\nevent: message.delta\ndata: {"delta":"C"}\n\nid: 4\nevent: turn.completed\ndata: {"turnId":"t"}\n\n']));
  });
  const got = [];
  await sse(streamOf(['id: 1\nevent: message.delta\ndata: {"delta":"A"}\n\n', 'id: 2\nevent: message.delta\ndata: {"delta":"B"}\n\n'], { failAtEnd: true, headers: { 'X-Run-Resume': '/api/chat/runs/t' } }), (ev, d) => got.push(ev + ':' + (d.delta || d.turnId)));
  assert.deepEqual(asked, ['GET /api/chat/runs/t/events?after=2']);
  assert.deepEqual(got, ['message.delta:A', 'message.delta:B', 'message.delta:C', 'turn.completed:t']);
  // 没有续传头：断了就按原样抛错
  const sse2 = loadSseConsume(() => { throw new Error('不该续'); });
  await assert.rejects(sse2(streamOf(['event: message.delta\ndata: {"delta":"A"}\n\n'], { failAtEnd: true }), () => {}), /network lost/);
  // 处理函数自己抛的（如 turn.failed）不触发续看
  const sse3 = loadSseConsume(() => { throw new Error('不该续'); });
  await assert.rejects(sse3(streamOf(['id: 1\nevent: turn.failed\ndata: {}\n\n'], { headers: { 'X-Run-Resume': '/r' } }), () => { throw new Error('模型回复失败'); }), /模型回复失败/);
});
