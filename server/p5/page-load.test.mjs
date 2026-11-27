import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadP5, P5_LOAD } from './pageLoad.js';

const statusBody = () => ({ p5: { enabled: false, llm: false, schemaVersion: 'p5-0.1.0', realExecution: false, realObservation: false, llmImplemented: false, auth: { sessionRequired: true, mode: 'own-minimal' } } });
const dryBody = () => ({ count: 24, abstained: 0, failed: 0, results: [], note: '合成' });
const demoBody = () => ({ note: '自动模拟', followPath: { action: 'card', approval: 'approved', status: 'followed_up' }, cancelPath: { action: 'card', status: 'cancelled' } });

function fakeFetch(urlToResult, delay = {}) {
  return async (url) => {
    if (delay[url]) await new Promise((r) => setTimeout(r, delay[url]));
    const r = urlToResult[url];
    if (r instanceof Error) throw r;
    return r;
  };
}
function collect(events) { return (s) => events.push(s); }

test('W0 AM-01 修复：queue-demo=401 → ready + session-required，无 ReferenceError', async () => {
  const events = [];
  const seq = { n: 0 };
  const f = fakeFetch({
    [P5_LOAD.STATUS]: { ok: true, status: 200, body: statusBody() },
    [P5_LOAD.DRY]: { ok: true, status: 200, body: dryBody() },
    [P5_LOAD.DEMO]: { ok: false, status: 401, body: null },
  });
  const out = await loadP5(f, seq, collect(events));
  assert.equal(out.kind, 'ready');
  const last = events[events.length - 1];
  assert.equal(last.kind, 'ready');
  assert.equal(last.demo.kind, 'session-required', '401 → 会话提示');
  assert.equal(last.demo.status, 401);
  assert.equal(events.some((e) => e.kind === 'error'), false, '无错误态');
});

test('W0：queue-demo=200 → demo ready（来源与模拟模式可见）', async () => {
  const events = [];
  const seq = { n: 0 };
  const f = fakeFetch({
    [P5_LOAD.STATUS]: { ok: true, status: 200, body: statusBody() },
    [P5_LOAD.DRY]: { ok: true, status: 200, body: dryBody() },
    [P5_LOAD.DEMO]: { ok: true, status: 200, body: demoBody() },
  });
  const out = await loadP5(f, seq, collect(events));
  assert.equal(out.kind, 'ready');
  const last = events[events.length - 1];
  assert.equal(last.demo.kind, 'ready');
  assert.equal(last.demo.body.followPath.status, 'followed_up');
});

test('W0：status=500 → 整页 error（可恢复错误，含重试信息）', async () => {
  const events = [];
  const seq = { n: 0 };
  const f = fakeFetch({
    [P5_LOAD.STATUS]: { ok: false, status: 500, body: null },
    [P5_LOAD.DRY]: { ok: true, status: 200, body: dryBody() },
    [P5_LOAD.DEMO]: { ok: false, status: 401, body: null },
  });
  const out = await loadP5(f, seq, collect(events));
  assert.equal(out.kind, 'error');
  const last = events[events.length - 1];
  assert.equal(last.kind, 'error');
  assert.match(last.error, /status HTTP 500/);
});

test('W0：网络异常（reject）→ 整页 error', async () => {
  const events = [];
  const seq = { n: 0 };
  const f = fakeFetch({
    [P5_LOAD.STATUS]: new Error('network down'),
    [P5_LOAD.DRY]: { ok: true, status: 200, body: dryBody() },
    [P5_LOAD.DEMO]: { ok: false, status: 401, body: null },
  });
  const out = await loadP5(f, seq, collect(events));
  assert.equal(out.kind, 'error');
});

test('W0：dry-run 非法响应（results 非数组）→ 整页 error，不当空数据', async () => {
  const events = [];
  const seq = { n: 0 };
  const f = fakeFetch({
    [P5_LOAD.STATUS]: { ok: true, status: 200, body: statusBody() },
    [P5_LOAD.DRY]: { ok: true, status: 200, body: { count: 0 } },
    [P5_LOAD.DEMO]: { ok: false, status: 401, body: null },
  });
  const out = await loadP5(f, seq, collect(events));
  assert.equal(out.kind, 'error');
  assert.match(events[events.length - 1].error, /dry-run/);
});

test('W0：queue-demo=500 → 页面保持 ready，demo 区清晰失败（不显示旧成功）', async () => {
  const events = [];
  const seq = { n: 0 };
  const f = fakeFetch({
    [P5_LOAD.STATUS]: { ok: true, status: 200, body: statusBody() },
    [P5_LOAD.DRY]: { ok: true, status: 200, body: dryBody() },
    [P5_LOAD.DEMO]: { ok: false, status: 500, body: null },
  });
  const out = await loadP5(f, seq, collect(events));
  assert.equal(out.kind, 'ready');
  const last = events[events.length - 1];
  assert.equal(last.demo.kind, 'failed');
  assert.equal(last.demo.status, 500);
});


test('W0 补充：queue-demo=200 但 body=null → demo failed(no-response/invalid)，页面不 ready 渲染崩溃', async () => {
  const events = [];
  const seq = { n: 0 };
  const f = fakeFetch({
    [P5_LOAD.STATUS]: { ok: true, status: 200, body: statusBody() },
    [P5_LOAD.DRY]: { ok: true, status: 200, body: dryBody() },
    [P5_LOAD.DEMO]: { ok: true, status: 200, body: null },
  });
  await loadP5(f, seq, collect(events));
  const last = events[events.length - 1];
  assert.equal(last.kind, 'ready');
  assert.equal(last.demo.kind, 'failed');
  assert.match(last.demo.reason, /invalid-body|no-response/);
});

test('W0 补充：queue-demo=200 但 body={} → demo failed(invalid-body)', async () => {
  const events = [];
  const seq = { n: 0 };
  const f = fakeFetch({
    [P5_LOAD.STATUS]: { ok: true, status: 200, body: statusBody() },
    [P5_LOAD.DRY]: { ok: true, status: 200, body: dryBody() },
    [P5_LOAD.DEMO]: { ok: true, status: 200, body: {} },
  });
  await loadP5(f, seq, collect(events));
  assert.equal(events[events.length - 1].demo.kind, 'failed');
  assert.equal(events[events.length - 1].demo.reason, 'invalid-body');
});

test('W0 补充：queue-demo=200 缺 cancelPath → demo failed(invalid-body)，不进入 ready 渲染', async () => {
  const events = [];
  const seq = { n: 0 };
  const f = fakeFetch({
    [P5_LOAD.STATUS]: { ok: true, status: 200, body: statusBody() },
    [P5_LOAD.DRY]: { ok: true, status: 200, body: dryBody() },
    [P5_LOAD.DEMO]: { ok: true, status: 200, body: { followPath: { status: 'followed_up' } } },
  });
  await loadP5(f, seq, collect(events));
  assert.equal(events[events.length - 1].demo.kind, 'failed');
  assert.equal(events[events.length - 1].demo.reason, 'invalid-body');
});

test('W0 卸载（与竞态分别验收）：组件卸载后响应到达 → cancelled，不发射任何状态', async () => {
  const events = [];
  const seq = { n: 0 };
  const ctl = { active: true };
  const f = fakeFetch({
    [P5_LOAD.STATUS]: { ok: true, status: 200, body: statusBody() },
    [P5_LOAD.DRY]: { ok: true, status: 200, body: dryBody() },
    [P5_LOAD.DEMO]: { ok: false, status: 401, body: null },
  }, { [P5_LOAD.STATUS]: 60 });
  const prom = loadP5(f, seq, collect(events), ctl);
  ctl.active = false; // 模拟卸载发生在响应之前
  const out = await prom;
  assert.equal(out.kind, 'cancelled');
  assert.equal(events.filter((e) => e.kind === 'ready' || e.kind === 'error').length, 0, '卸载后不发射 ready/error');
});
test('W0：竞态（StrictMode 双调用）→ 旧请求 stale 不发射，终态来自新请求', async () => {
  const events = [];
  const seq = { n: 0 };
  // 第一次调用慢（status 慢 80ms），第二次快
  const slow = fakeFetch({
    [P5_LOAD.STATUS]: { ok: true, status: 200, body: { p5: { enabled: true } } },
    [P5_LOAD.DRY]: { ok: true, status: 200, body: dryBody() },
    [P5_LOAD.DEMO]: { ok: false, status: 401, body: null },
  }, { [P5_LOAD.STATUS]: 80 });
  const fast = fakeFetch({
    [P5_LOAD.STATUS]: { ok: true, status: 200, body: statusBody() },
    [P5_LOAD.DRY]: { ok: true, status: 200, body: dryBody() },
    [P5_LOAD.DEMO]: { ok: false, status: 401, body: null },
  });
  const [a, b] = await Promise.all([loadP5(slow, seq, collect(events)), loadP5(fast, seq, collect(events))]);
  assert.equal(a.kind, 'stale', '旧请求被标 stale');
  assert.equal(b.kind, 'ready');
  const readyEvents = events.filter((e) => e.kind === 'ready');
  assert.equal(readyEvents.length, 1, '只有新请求发射 ready');
  assert.equal(readyEvents[0].status.p5.enabled, false, '终态来自新请求');
});