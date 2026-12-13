import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const scratch = mkdtempSync(path.join(tmpdir(), 'tomorrow-read-model-'));
Object.assign(process.env, {
  SCHEDULER_ENABLED: '0', STORE_BACKEND: 'sqlite', STORE_DATA_DIR: scratch, LEGACY_STORE_DIR: scratch,
  TOMORROW_STATE_PATH: path.join(scratch, 'feedback.json'), TOMORROW_AUTHN_ENABLED: '0',
  TOMORROW_DEMO_ACTOR: 'read-model-owner', P5_SESSION_SECRET: 'isolated-read-model-fixture',
});
delete process.env.DASHSCOPE_API_KEY;
registerHooks({ resolve(id, ctx, next) {
  if (id === 'next/server') return next('next/server.js', ctx);
  if (!id.startsWith('@/')) return next(id, ctx);
  const base = path.join(root, id.slice(2));
  const file = [base, base + '.js', path.join(base, 'index.js')].find(f => existsSync(f) && path.extname(f));
  return { url: pathToFileURL(file || base).href, shortCircuit: true };
} });
const { store, jsonStore } = await import('../store/index.js');
const { ensureSqlite } = await import('../store/sqlite.js');
const { issueSession } = await import('../p5/auth.js');
const { applyDisposition } = await import('./taskDisposition.js');
const { composeBriefs, briefDayFormatter } = await import('./briefs.js');
const { readForOwner } = await import('./ownerRead.js');
const { recordEvent } = await import('./events/record.js');
const { hotOf, GET: hot } = await import('../../app/api/tomorrow/insight/hot/route.js');
const { GET: briefs } = await import('../../app/api/tomorrow/briefs/route.js');
const { POST: dispose } = await import('../../app/api/tomorrow/tasks/[taskId]/route.js');
const { GET: capabilities } = await import('../../app/api/tomorrow/capabilities/route.js');
const actor = process.env.TOMORROW_DEMO_ACTOR;
const session = issueSession(actor);
function request(url, body) {
  return new Request('http://localhost/api/tomorrow/' + url, {
    headers: { 'x-p5-session': session, 'content-type':'application/json' },
    ...(body ? {method:'POST', body: JSON.stringify(body)} : {}),
  });
}
test.after(() => {
  globalThis.__todaySqlite?.close();
  delete globalThis.__todaySqlite;
  rmSync(scratch, { recursive: true, force: true });
});

test('13 处置真实写入完成时刻，历史 done 不倒推；重复完成、恢复和 JSON 后端同口径', async () => {
  const old = '2001-01-01T10:00:00.000Z';
  store.tasks.create({ id:'old-done', name:'档案', createdAt:old });
  ensureSqlite().prepare("UPDATE tasks SET disposition='done' WHERE id='old-done'").run();
  store.tasks.create({ id:'work', name:'往日安排', createdAt:old });
  const taskReq = async action => {
    const r = await dispose(request('tasks/work', {action}), {params:Promise.resolve({taskId:'work'})});
    assert.equal(r.status, 200);
    return r.json();
  };
  const getBrief = async () => (await briefs(request('briefs'))).json();
  assert.equal((await getBrief()).evening, '');
  const done = await taskReq('complete');
  assert.ok(Number.isFinite(Date.parse(done.task.completedAt)));
  assert.equal((await taskReq('complete')).task.completedAt, done.task.completedAt);
  const summary = await getBrief();
  assert.match(summary.evening, /今天完成 1 件/);
  assert.doesNotMatch(summary.morning, /档案|往日安排/);
  await taskReq('restore');
  assert.equal((await getBrief()).evening, '');
  assert.equal((await briefs(request('briefs?timeZone=Bad%2FZone'))).status, 400);
  jsonStore.tasks.create({id:'json',name:'JSON',createdAt:old});
  const jsonDone = applyDisposition(jsonStore,'json','complete');
  assert.ok(Number.isFinite(Date.parse(jsonDone.task.completedAt)));
  assert.equal(applyDisposition(jsonStore,'json','complete').task.completedAt, jsonDone.task.completedAt);
  assert.equal(applyDisposition(jsonStore,'json','restore').task.completedAt, undefined);
});

test('13 计划日及完成日使用用户日历；洛杉矶午夜与夏令时、多事项跨日、缺时间的旧完成', () => {
  const calendar = briefDayFormatter('America/Los_Angeles');
  const items = (name, createdAt, when, rest={}) => ({name,createdAt,result:{items:when.map(when=>({when}))},...rest});
  const tasks = [
    items('跨日计划','2026-03-08T07:30:00Z',['明天']),
    items('UTC已跨日用户未跨日','2026-03-09T05:30:00Z',[]),
    items('多事项','2026-03-08T07:30:00Z',['今天','明天']),
    items('明日计划','2026-03-09T05:30:00Z',['明天']),
    items('老记录','2001-01-01T00:00:00Z',[],{disposition:'done'}),
    items('昨日完成','2026-03-07T06:00:00Z',[],{disposition:'done',completedAt:'2026-03-08T07:30:00Z'}),
    items('今日完成','2001-01-01T00:00:00Z',[],{disposition:'done',completedAt:'2026-03-08T08:30:00Z'}),
  ];
  const result = composeBriefs({tasks, calendar, nowText:'2026-03-09T06:55:00Z'});
  assert.match(result.morning,/今天 3 件事/);
  assert.doesNotMatch(result.morning,/明日计划|老记录|昨日完成/);
  assert.match(result.evening,/今天完成 1 件，还有 3 件未处理/);
});

test('14 同日无人物按主题分组，兼容旧日期段及历史人物键', async () => {
  ensureSqlite();
  const now = new Date().toISOString();
  for (const topic of ['budget','shopping']) {
    recordEvent({actor, channel:'memory', text:topic, occurredAt:now, tags:{T1:{value:topic}, T2:{value:[]}}});
  }
  const result = await (await hot(request('insight/hot'))).json();
  assert.deepEqual(result.items.map(i => i.key).sort(), ['budget','shopping']);
  const legacy = hotOf([{identity_key:'旧主题|2001-01-01',occurred_at:now},{identity_key:'旧主题|张三',occurred_at:now}]);
  assert.deepEqual(legacy.items.map(i=>i.key), ['旧主题','张三']);
});

test('15 从三次真实写入到热度读口，用观察数；已撤回事件不被计入', async () => {
  const db = ensureSqlite();
  const event = {actor,channel:'memory',text:'会议',occurredAt:new Date().toISOString(),tags:{T1:{value:'会议'},T2:{value:[{name:'小明'}]}}};
  const { eventId } = recordEvent(event);
  assert.equal(recordEvent(event).eventId,eventId);
  assert.equal(recordEvent(event).eventId,eventId);
  const items = async () => (await (await hot(request('insight/hot'))).json()).items;
  assert.equal((await items()).find(i=>i.key==='小明')?.count, 3);
  db.prepare('UPDATE tomorrow_events SET deleted_at=? WHERE event_id=?').run(new Date().toISOString(),eventId);
  assert.ok(!(await items()).some(i=>i.key==='小明'));
});

test('16 能力 GET 返回真实清单及未配置探测；异步读取失败 503，同步接口仍返回 Response', async () => {
  const req = request('capabilities');
  const resp = await capabilities(req);
  assert.equal(resp.status, 200);
  const data = await resp.json();
  assert.deepEqual(data.items.map(i=>i.id).sort(), ['connector','embed','executor','health-source','knowledge-source','nightly-runner','scheduler','search','search-paid']);
  for (const id of ['knowledge-source', 'scheduler']) {
    const item = data.items.find(i => i.id === id);
    assert.equal(item.enabled, false);
    assert.equal(item.probe.ok, false);
    // B2（2026-12-13 DSH）：不再下发 probe.detail。
    assert.deepEqual(Object.keys(item.probe).sort(), ['id', 'ok']);
    assert.equal(item.probe.detail, undefined);
  }
  assert.equal(data.items.find(i=>i.id==='embed').probe.ok, false);
  assert.equal((await capabilities(new Request(req.url))).status, 401);
  assert.ok(readForOwner(req, () => ({ok:true})) instanceof Response);
  const failure = await readForOwner(req, async () => { throw Error('sensitive'); });
  assert.equal(failure.status, 503);
  assert.equal((await failure.json()).code, 'store.unavailable');
  assert.equal(failure.headers.get('cache-control'), 'private, no-store');
});

test('01/13 同一简报内的健康输入和事项均服从用户日界，覆盖跨区显式输入及 DST 的 23/25 小时', async t => {
  const previous = process.env.TZ;
  process.env.TZ = 'UTC';
  t.after(() => { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; });
  const {briefDayRange} = await import('./briefs.js');
  const {readDayState, bumpDayState} = await import('./events/state.js');
  const {createMemoryStore} = await import('./memory.js');
  const calendar = briefDayFormatter('America/Los_Angeles');
  const now = Date.parse('2026-03-08T18:00:00Z');
  const range = briefDayRange(now, calendar);
  assert.deepEqual([range.dayKey, new Date(range.startMs).toISOString(), new Date(range.endMs).toISOString()],
    ['2026-03-08', '2026-03-08T08:00:00.000Z', '2026-03-09T07:00:00.000Z']);
  const autumn = briefDayRange(Date.parse('2026-11-01T21:00:00Z'), calendar);
  assert.equal(autumn.endMs-autumn.startMs, 25*3600000);
  const at = range.endMs - 3600000;
  const read = name => readDayState({actor:name,fields:['bodyState'],dayKey:range.dayKey,range}).values.bodyState?.value;
  const save = (name, time, text) => createMemoryStore({now:()=>time}).save(name,{scope:'global',text,subject:'self',certainty:'confirmed'});
  assert.ok(save('west-memory',range.startMs-3600000,'我头疼').ok);
  assert.equal(read('west-memory'),undefined);
  assert.ok(save('west-memory',at,'我今天没睡好').ok);
  assert.ok(save('west-memory',range.endMs+3600000,'我感冒了').ok);
  assert.equal(read('west-memory'),'没睡好');
  assert.ok(bumpDayState({actor:'west-manual',field:'bodyState',now:at,value:{value:'已确认的自述',at:new Date(at).toISOString()}}).ok);
  assert.equal(read('west-manual'),'已确认的自述','03-09 UTC 写入属于 03-08 洛杉矶');
  assert.ok(bumpDayState({actor:'west-outside',field:'bodyState',now:range.startMs-3600000,value:{value:'昨天',at:new Date(range.startMs-3600000).toISOString()}}).ok);
  assert.equal(read('west-outside'),undefined);
  const report = composeBriefs({tasks:[{name:'同日记录',createdAt:new Date(at).toISOString()}],dayState:{bodyState:read('west-memory')},nowText:now,calendar});
  assert.match(report.morning,/同日记录/);
  assert.match(report.health,/没睡好/);
});
