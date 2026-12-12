import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { projectTask } from './taskProjection.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-progress-'));
process.env.STORE_DATA_DIR = dir;
process.env.STORE_BACKEND = 'sqlite';
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.P5_SESSION_SECRET = 'task-progress-local-session';
delete process.env.TOMORROW_DEMO_ACTOR;
delete process.env.TOMORROW_AUTHN_ENABLED;
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'next/server') return next('next/server.js', context);
  if (specifier.startsWith('@/')) {
    const base = path.join(root, specifier.slice(2));
    const filename = [base + '.js', path.join(base, 'index.js')].find(file => fs.existsSync(file));
    if (filename) return { url: pathToFileURL(filename).href, shortCircuit: true };
  }
  return next(specifier, context);
} });
test.after(() => {
  hooks.deregister();
  globalThis.__todaySqlite?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const { store } = await import('../store/index.js');
const { acceptRun, confirmRun } = await import('./runService.js');
const { executePlan, recoverPlan } = await import('./planService.js');
const { issueSession } = await import('../p5/auth.js');
const list = await import('../../app/api/tomorrow/tasks/route.js');
const detail = await import('../../app/api/tomorrow/tasks/[taskId]/route.js');
const actor = 'demo-operator';
const text = '明天上午整理会议材料';
const stamp = '2026-01-01T01:00:00.000Z';
const expiry = '2026-01-02T01:00:00.000Z';

test('两个整理执行入口写入真实完成，并保留冻结证据到期；重复确认不刷新', async () => {
  const accepted = acceptRun(store, { actor, text, operationId: 'progress-frozen' });
  const args = { actor, runId: accepted.run.id, draftVersion: accepted.draftVersion };
  const actual = await confirmRun(store, args);
  const repeat = await confirmRun(store, args);
  const direct = await executePlan({ actor, text, operationId: 'progress-direct', taskStore: store });
  for (const outcome of [actual, repeat, direct]) {
    assert.equal(outcome.ok, true);
    const persisted = store.tasks.get(outcome.task.id);
    assert.equal(persisted.result.progress, 100);
    assert.equal(persisted.result.freshUntil, persisted.result.evidence.freshUntil);
    assert.ok(Number.isFinite(Date.parse(persisted.result.freshUntil)));
  }
  assert.equal(repeat.task.result.freshUntil, accepted.draft.evidence.freshUntil);
});

test('旧版中断恢复以原始建单时间为证据锚，读取与重试均不会延寿', async () => {
  const id = 'progress-old-queued';
  store.tasks.create({ id, name: text, description: text, status: 'queued', taskType: 'plan', createdAt: stamp });
  const recovered = await recoverPlan({ taskId: id, taskStore: store, actor });
  assert.equal(recovered.ok, true);
  assert.equal(recovered.task.result.evidence.occurredAt, stamp);
  assert.equal(recovered.task.result.freshUntil, expiry);
  assert.equal(projectTask(store.tasks.get(id)).freshUntil, expiry);
});

test('持有效会话的列表和详情读同一检查点，支持 0 和中间值；处置不产生执行进度', async () => {
  const id = 'progress-running';
  store.tasks.create({ id, name: text, status: 'queued', taskType: 'plan' });
  const claimed = store.tasks.claimQueued({ taskId: id, now: Date.now(), leaseMs: 60000, workerId: 'progress' });
  const headers = { 'x-p5-session': issueSession(actor) };
  const listRequest = new Request('http://localhost/api/tomorrow/tasks?limit=50', { headers });
  const taskRequest = new Request('http://localhost/api/tomorrow/tasks/' + id, { headers });
  const params = { params: Promise.resolve({ taskId: id }) };
  for (const progress of [0, 37.5]) {
    assert.equal(store.tasks.checkpoint({ taskId: id, leaseToken: claimed.lease_token, data: { progress } }).ok, true);
    const listResponse = await list.GET(listRequest);
    const detailResponse = await detail.GET(taskRequest, params);
    assert.equal(listResponse.status, 200);
    assert.equal(detailResponse.status, 200);
    const item = (await listResponse.json()).items.find(task => task.id === id);
    const task = (await detailResponse.json()).task;
    assert.equal(item.progress, progress);
    assert.equal(task.progress, progress);
    assert.equal(item.freshUntil, null);
    assert.equal(task.freshUntil, null);
  }
  assert.equal(projectTask({ status: 'succeeded', disposition: 'done', result: {} }).progress, null);
});

test('异常读数不夹成 0 或 100；旧证据和 JSON 后端按真实来源投影', () => {
  for (const bad of [-1, 101, '0', null, NaN, Infinity]) {
    assert.equal(projectTask({ result: { progress: bad }, checkpoint: { progress: bad } }).progress, null);
  }
  const old = projectTask({ result_json: JSON.stringify({ progress: 55, evidence: { occurredAt: stamp } }) });
  assert.equal(old.progress, 55);
  assert.equal(old.freshUntil, expiry);
  assert.equal(projectTask({ result: { freshUntil: stamp, evidence: { freshUntil: expiry } } }).freshUntil, expiry);
  assert.equal(projectTask({ result: { evidence: { freshUntil: 'invalid' } }, createdAt: stamp }).freshUntil, null);
});

test('Muse 主页面与归档页实际渲染执行进度，0 有显示，缺值不冒充完成', async () => {
  // 2026-12-11：tomorrow.html 已拆 JS（U2），mapTaskItem/openDetail 在 public/js/ 里；
  // 今天页用全部 js 拼接测，muse 归档页仍读整页。
  const jsDir = path.join(root, 'public', 'js');
  const jsAll = fs.readdirSync(jsDir).filter((f) => f.endsWith('.js')).sort()
    .map((f) => fs.readFileSync(path.join(jsDir, f), 'utf8')).join('\n');
  for (const file of [
    { label: 'today-js', html: jsAll },
    { label: 'muse-archive', html: fs.readFileSync(path.join(root, 'docs', 'archive', 'tomorrow-muse', 'tomorrow-muse.html'), 'utf8') },
  ]) {
    const html = file.html;
    const code = (from, to) => html.slice(html.indexOf(from), html.indexOf(to, html.indexOf(from)));
    const context = vm.createContext({
      S: {}, listView: {}, detailBody: {}, detailView: {}, currentDetail: null,
      taskDetailReadRevision:0,
      document: { getElementById: () => null, documentElement:{getAttribute:()=> 'tasks'} },
      detailActions: { classList: { add() {} } }, window: { scrollTo() {} },
      esc: String, inputOr: () => '', $$: () => [], relTime: () => '',
    });
    vm.runInContext(code('var EXEC_MAP =', 'function mapFactItem(') + code('function mapTaskItem(', 'function mapFactItem(') + code('function openDetail(', 'function closeDetail('), context);
    for (const value of [0, 43, 100, null, 101]) {
      const raw={ id: 'viewable', status: 'succeeded', progress: value };
      context.apiSend=async()=>({ok:true,data:{task:raw}});
      context.S.tasks = [context.mapTaskItem(raw)];
      await context.openDetail(0);
      const expected = value != null && value <= 100 ? value + '%' : '暂无记录';
      assert.ok(context.detailBody.innerHTML.includes('整理执行进度</p><p class="ax-line">' + expected + '</p>'), file + ' ' + value);
    }
  }
});
