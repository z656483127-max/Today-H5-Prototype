// W2 工作记忆聚合读口测试（2026-12-14）：任务 work / 项目 work / 审核追溯 trace。
// 隔离：临时 STORE_DATA_DIR + 临时 authn.sqlite + 临时 sqlite（不碰主仓 data / 生产数据）；不调模型（REAL_MODEL_ENABLED=0）。
// 覆盖：owner 隔离 404 / 任务 work 字段与排序 / 项目 timeline+stats+去重 / 空态不报错 /
//       trace 越权·未知·参数校验·来源反查·文档版本·任务动作·后台任务·审核 / 读口不写库（字节级快照）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-memory-'));
const dataDir = path.join(dir, 'store');
const authnDbPath = path.join(dir, 'authn.sqlite');
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: dataDir,
  LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  TOMORROW_AUTHN_ENABLED: '1',
  TOMORROW_AUTHN_DB: authnDbPath,
  TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK: '1',
  TOMORROW_DEMO_SESSION: '0',
  TOMORROW_SQLITE_PATH: path.join(dataDir, 'tomorrow.sqlite'),
  TOMORROW_CALENDAR_EVENTS: '1',
  TOMORROW_MEMORY_TASK_LINK: '0',
  TOMORROW_VERIFIER: '0',
  TOMORROW_AGENT_TASKS: '1',
  TOMORROW_TASK_BOARD: '1',
  SCHEDULER_ENABLED: '0',
  ROUTINES_TICK: '0',
  TASK_REAPER_TICK: '0',
  RATE_LIMIT_MAX: '1000',
  P5_SESSION_SECRET: 'work-memory-test-secret',
  TOMORROW_MEMORY_TOPICS: '0',
  TOMORROW_MEMORY_CHANGES: '0',
  TOMORROW_MEMORY_FTS: '0',
  REAL_MODEL_ENABLED: '0',
});
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(process.env.LEGACY_STORE_DIR, { recursive: true });

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'next/server') {
      return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
    }
    if (specifier.startsWith('@/')) {
      const base = path.join(ROOT, specifier.slice(2));
      for (const cand of [base, base + '.js', path.join(base, 'index.js')]) {
        if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return { url: pathToFileURL(cand).href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
});

const imp = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const authn = await imp('server/tomorrow/authn/index.js');
const loginRoute = await imp('app/api/tomorrow/authn/login/route.js');
const pipeline = await imp('server/tomorrow/generate/workPipeline.js');
const projects = await imp('server/tomorrow/projects/projectStore.js');
const taskGraph = await imp('server/tomorrow/projects/taskGraphStore.js');
const ownerStore = await imp('server/tomorrow/authn/ownerStore.js');
const memoryMod = await imp('server/tomorrow/memory.js');
const agentStoreMod = await imp('server/tomorrow/agentTasks/store.js');
const runLedgerMod = await imp('server/tomorrow/runtime/runLedger.js');
const verifier = await imp('server/tomorrow/readModels/verifier.js');
const events = await imp('server/tomorrow/calendar/eventStore.js');
const workMemory = await imp('server/tomorrow/application/workMemory.js');
const taskWorkRoute = await imp('app/api/tomorrow/tasks/[taskId]/work/route.js');
const projectWorkRoute = await imp('app/api/tomorrow/projects/[projectId]/work/route.js');
const traceRoute = await imp('app/api/tomorrow/work/trace/route.js');

const A = 'wm-owner-a';
const B = 'wm-owner-b';
const PASSWORD = 'work-memory-fixture-pass';
const must = (r, what) => assert.equal(r.ok, true, what + ': ' + JSON.stringify({ code: r && r.code, message: r && r.message, reason: r && r.reason }));

// ---------- 种子：两个 owner + 项目 + 任务 + 记忆 + 执行台账 + 计划运行 + 后台任务 + 运行账 + 检查员 + 产物 ----------
const accA = await authn.provisionAccount({ username: A, password: PASSWORD });
const accB = await authn.provisionAccount({ username: B, password: PASSWORD });
assert.equal(accA.ok, true, 'provision A');
assert.equal(accB.ok, true, 'provision B');
const ownerA = accA.ownerId;
const ownerB = accB.ownerId;

const projA = projects.createProject(ownerA, { name: '客户提案项目2026', color: '#2F6FED' });
const projEmpty = projects.createProject(ownerA, { name: '空项目', color: '#888888' });
const projB = projects.createProject(ownerB, { name: 'B 的私有项目', color: '#FF8800' });
assert.ok(projA && projA.id && projEmpty && projEmpty.id && projB && projB.id, 'projects seeded');

const storeA = ownerStore.storeForOwner(ownerA);
const storeB = ownerStore.storeForOwner(ownerB);
function createTask(store, actor, input, projectId) {
  const r = store.tasks.create(input);
  must(r, 'create task ' + input.id);
  if (projectId) {
    const org = taskGraph.updateTaskOrganization(actor, input.id, { projectId });
    assert.ok(org && org.ok !== false, 'assign project failed: ' + JSON.stringify(org));
  }
  return r;
}
// 项目 A：task-a-1（有产物/记忆/后台任务/执行台账/运行）、task-a-2（已完成）、task-a-3（空态）、task-a-cancel（已取消）
createTask(storeA, ownerA, { id: 'task-a-1', name: '报价方案定稿', status: 'pending', taskType: 'plan', conversationId: 'conv-work-a', createdAt: '2026-12-13T02:00:00.000Z' }, projA.id);
createTask(storeA, ownerA, { id: 'task-a-2', name: '案例整理', status: 'done', taskType: 'plan', createdAt: '2026-12-12T02:00:00.000Z' }, projA.id);
createTask(storeA, ownerA, { id: 'task-a-3', name: '空态任务（无材料）', status: 'pending', taskType: 'plan', createdAt: '2026-12-11T02:00:00.000Z', updatedAt: '2026-12-11T02:00:00.000Z' }, projA.id);
createTask(storeA, ownerA, { id: 'task-a-cancel', name: '已取消的旧方案', status: 'pending', taskType: 'plan', createdAt: '2026-12-10T02:00:00.000Z' }, projA.id);
createTask(storeB, ownerB, { id: 'task-b-1', name: 'B 的私有任务', status: 'pending', taskType: 'plan', conversationId: 'conv-work-b', createdAt: '2026-12-13T03:00:00.000Z' }, projB.id);
const doneUpd = storeA.tasks.update('task-a-2', { disposition: 'done' });
assert.ok(doneUpd && doneUpd.ok !== false, 'complete task-a-2');
const cancelUpd = storeA.tasks.update('task-a-cancel', { disposition: 'cancelled' });
assert.ok(cancelUpd && cancelUpd.ok !== false, 'cancel task-a-cancel');

// 记忆：全局事实（含数字，供产物 validate 回溯）、任务范围事实、目标型事实、B 的私密事实
const mem = memoryMod.createMemoryStore();
const factQuote = mem.save(ownerA, { text: '客户提案报价沿用 12 月 9 日底稿，交付周期按标准档排，案例还没定。', scope: 'global', topic: '工作', type: 'fact', certainty: 'stated', source: '测试夹具 · 用户说' });
must(factQuote, 'factQuote');
const factTask = mem.save(ownerA, { text: '报价方案定稿要先核对交付周期', scope: 'task', taskId: 'task-a-1', topic: '工作', type: 'fact', certainty: 'stated', source: '测试夹具 · 任务记忆' });
must(factTask, 'factTask');
const factGoal = mem.save(ownerA, { text: '把客户提案的报价与交付材料准备齐', scope: 'global', topic: '工作', type: 'goal', goal: true, certainty: 'stated', source: '测试夹具 · 用户说' });
must(factGoal, 'factGoal');
const factB = mem.save(ownerB, { text: 'B 的私密记忆：蓝色文件夹在抽屉里', scope: 'global', topic: '其他', type: 'fact', certainty: 'stated', source: '测试夹具 · B' });
must(factB, 'factB');
const F_QUOTE = factQuote.fact.factId;
const F_TASK = factTask.fact.factId;
const F_GOAL = factGoal.fact.factId;
const F_B = factB.fact.factId;

// 日程（供产物 timeline 来源反查）
const evA = events.insertScheduleEvent(ownerA, { title: '客户提案评审会', start: '2026-12-16T15:00:00+08:00', allDay: false, reminders: [] });
assert.ok(evA && evA.id, 'event seeded');

// 任务执行台账（task-a-1）：attempt + 3 events + receipt；任务本身不是 done/cancel
const att = storeA.tasks.beginAttempt({ taskId: 'task-a-1', attempt: 1, workerId: 'w-test', leaseToken: 'lease-test-1', now: '2026-12-13T02:05:00.000Z' });
assert.equal(att.ok, true, 'beginAttempt');
storeA.tasks.appendEvent({ attemptId: att.attemptId, kind: 'claimed', title: '认领任务', detail: null, now: '2026-12-13T02:05:00.010Z' });
storeA.tasks.appendEvent({ attemptId: att.attemptId, kind: 'started', title: '开始执行', detail: null, now: '2026-12-13T02:05:00.020Z' });
storeA.tasks.appendEvent({ attemptId: att.attemptId, kind: 'finished', title: '执行完成', detail: null, now: '2026-12-13T02:05:02.000Z' });
storeA.tasks.finishAttempt({ attemptId: att.attemptId, status: 'succeeded', error: null, now: '2026-12-13T02:05:02.000Z' });
const rcpt = storeA.tasks.receipts.create({ id: 'rcpt-work-a-1', taskId: 'task-a-1', attempt: 1, leaseToken: 'lease-test-1', operationId: 'op-work-a', status: 'succeeded', createdAt: '2026-12-13T02:05:02.001Z' });
assert.equal(rcpt.ok, true, 'receipt');
const planRun = storeA.runs.create({
  id: 'run-work-a', operationId: 'op-work-a', text: '整理报价方案定稿', payloadHash: 'hash-work-a', status: 'succeeded',
  memoryRefs: [{ factId: F_QUOTE, version: factQuote.fact.version }], taskId: 'task-a-1',
  createdAt: '2026-12-13T02:05:00.000Z', updatedAt: '2026-12-13T02:05:02.000Z',
});
assert.equal(planRun.ok, true, 'plan run');

// 后台任务：agentA 与 task-a-1 同 conversationId（唯一合法关联口径）；agentOther 不关联
const agentStore = agentStoreMod.createAgentTaskStore();
const agentAcreated = agentStore.create({ actor: ownerA, conversationId: 'conv-work-a', name: '后台调研：客户提案案例', kind: 'research', brief: '调研客户提案可引用的案例材料' });
assert.equal(agentAcreated.ok, true, 'agent task create: ' + JSON.stringify(agentAcreated));
const AGENT_A = agentAcreated.task.taskId;
agentStore.transition({ actor: ownerA, taskId: AGENT_A, to: 'planning' });
agentStore.transition({ actor: ownerA, taskId: AGENT_A, to: 'running' });
const agentDone = agentStore.transition({ actor: ownerA, taskId: AGENT_A, to: 'succeeded', patch: { result: { summary: '找到 2 个可引用案例（测试夹具）', report: '测试夹具报告正文', sources: [{ title: '案例A', url: 'https://example.test/case' }] }, usage: { calls: 2, tokens: 120 } } });
assert.equal(agentDone.ok, true, 'agent task finish');
const agentOtherCreated = agentStore.create({ actor: ownerA, conversationId: 'conv-unrelated', name: '无关的后台任务', kind: 'generic', brief: '不应被关联到任何任务的后台任务' });
assert.equal(agentOtherCreated.ok, true, 'agent other create');
const AGENT_OTHER = agentOtherCreated.task.taskId;

// 运行账：后台任务 run（runId=agentTask.taskId，surface=agent）+ 同对话聊天 run（含 quality 聚合 step）
const ledger = runLedgerMod.createRunLedger();
ledger.append({ actor: ownerA, runId: AGENT_A, surface: 'agent', parentId: null, groupId: 'conv-work-a', step: { name: 'web_search', ok: true, code: 'ok', ms: 12, units: 1, costYuan: 0.001 } });
ledger.append({ actor: ownerA, runId: AGENT_A, surface: 'agent', parentId: null, groupId: 'conv-work-a', step: { name: 'memory_search', ok: true, code: 'ok', ms: 3, units: 0, costYuan: 0 } });
ledger.append({ actor: ownerA, runId: 'turn-work-a-1', surface: 'chat', groupId: 'conv-work-a', step: { name: 'task_create', ok: true, code: 'ok', ms: 4, units: 0, costYuan: 0 } });
ledger.append({ actor: ownerA, runId: 'turn-work-a-1', surface: 'chat', groupId: 'conv-work-a', step: { name: 'quality', ok: true, code: 'quality.corrected:unbacked_action', ms: 5, units: 0, costYuan: 0 } });
ledger.append({ actor: ownerB, runId: 'turn-work-b-1', surface: 'chat', groupId: 'conv-work-b', step: { name: 'quality', ok: true, code: 'quality.ok', ms: 2, units: 0, costYuan: 0 } });

// 检查员：只对关联后台任务 AGENT_A 有抽查记录
verifier.appendVerifierLog({ actor: ownerA, at: '2026-12-13T02:07:00.000Z', target: 'agent_task', taskId: AGENT_A, sources: 2, verdict: { supported: true, unsupported: [], note: '报告结论有材料支撑（测试夹具）' }, error: null });

// 产物：任务级提案 docx（挂 project + task + conversation，docId 版本 v1）、项目级可视化、项目级时间线（event 来源）
const artTask = await pipeline.generateWorkArtifact({ actor: ownerA, nowMs: Date.parse('2026-12-13T03:00:00.000Z'), request: { kind: 'document', template: 'proposal', title: '客户提案（测试夹具）', projectId: projA.id, taskId: 'task-a-1', conversationId: 'conv-work-a' } });
must(artTask, 'generate task proposal');
assert.ok(artTask.hash && artTask.docId && artTask.docVersion === 1, 'task artifact doc entity');
const artProject = await pipeline.generateWorkArtifact({ actor: ownerA, nowMs: Date.parse('2026-12-13T04:00:00.000Z'), request: { kind: 'visual', template: 'project-status', title: '客户提案项目进展（测试夹具）', projectId: projA.id, conversationId: 'conv-work-a' } });
must(artProject, 'generate project status');
const artTimeline = await pipeline.generateWorkArtifact({ actor: ownerA, nowMs: Date.parse('2026-12-13T05:00:00.000Z'), request: { kind: 'visual', template: 'timeline', title: '客户提案评审时间线（测试夹具）', projectId: projA.id, conversationId: 'conv-work-a' } });
must(artTimeline, 'generate timeline');
const artB = await pipeline.generateWorkArtifact({ actor: ownerB, nowMs: Date.parse('2026-12-13T06:00:00.000Z'), request: { kind: 'document', template: 'proposal', title: 'B 的提案材料', projectId: projB.id, taskId: 'task-b-1' } });
must(artB, 'generate B proposal');

// ---------- 路由/服务调用辅助 ----------
async function login(username) {
  const req = new Request('http://127.0.0.1:3812/api/tomorrow/authn/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch', origin: 'http://127.0.0.1:3812' },
    body: JSON.stringify({ username, password: PASSWORD }),
  });
  const res = await loginRoute.POST(req);
  const raw = await res.text();
  assert.equal(res.status, 200, 'login ' + username + ': ' + raw);
  const cookie = (res.headers.get('set-cookie') || '').split(';', 1)[0];
  assert.match(cookie, /^tomorrow_session=/, 'login cookie');
  return cookie;
}
const cookieA = await login(A);
const cookieB = await login(B);

async function callRoute(route, { url, params = {}, cookie } = {}) {
  const headers = cookie ? { cookie } : {};
  const res = await route.GET(new Request('http://127.0.0.1:3812' + url, { method: 'GET', headers }), { params: Promise.resolve(params) });
  const raw = await res.text();
  let json = null;
  try { json = JSON.parse(raw); } catch { /* ignore */ }
  return { status: res.status, headers: Object.fromEntries(res.headers), raw, json };
}
const taskWork = (taskId, cookie = cookieA, q = '') => callRoute(taskWorkRoute, { url: '/api/tomorrow/tasks/' + encodeURIComponent(taskId) + '/work' + q, params: { taskId }, cookie });
const projectWork = (projectId, cookie = cookieA, q = '') => callRoute(projectWorkRoute, { url: '/api/tomorrow/projects/' + encodeURIComponent(projectId) + '/work' + q, params: { projectId }, cookie });
const trace = (query, cookie = cookieA) => callRoute(traceRoute, { url: '/api/tomorrow/work/trace?' + new URLSearchParams(query).toString(), cookie });

function closeSqlite() {
  try { globalThis.__todaySqlite?.close?.(); } catch { /* ignore */ }
  delete globalThis.__todaySqlite;
  for (const f of ['app.sqlite-wal', 'app.sqlite-shm']) { try { fs.rmSync(path.join(dataDir, f), { force: true }); } catch { /* ignore */ } }
}
function snapshotStore() {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      out[path.relative(dataDir, p).replace(/\\/g, '/')] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    }
  };
  walk(dataDir);
  return out;
}

test.after(() => {
  closeSqlite();
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

// ============================================================================
// 1) 任务 work：字段、来源、排序
// ============================================================================
test('任务 work：任务+项目+材料+相关记忆+过程+后台任务+审核入口（真实关联、倒序）', async () => {
  const r = await taskWork('task-a-1');
  assert.equal(r.status, 200, r.raw);
  const b = r.json;
  assert.equal(b.object, 'taskWork');
  assert.equal(r.headers['cache-control'], 'private, no-store');
  // 任务与项目
  assert.equal(b.task.id, 'task-a-1');
  assert.equal(b.task.title, '报价方案定稿');
  assert.equal(b.task.disposition, 'pending');
  assert.deepEqual(b.project, { id: projA.id, name: '客户提案项目2026' });
  // 材料（仅本任务产物；项目级产物不混入）
  assert.equal(b.artifacts.length, 1, 'only task-scoped artifact');
  const a = b.artifacts[0];
  assert.equal(a.hash, artTask.hash);
  assert.equal(a.template, 'proposal');
  assert.equal(a.kind, 'document');
  assert.equal(a.title, '客户提案（测试夹具）');
  assert.equal(a.filename, artTask.filename);
  assert.match(a.filename, /\.docx$/i);
  assert.equal(a.createdAt, '2026-12-13T03:00:00.000Z');
  assert.ok(a.downloadUrl.startsWith('/api/generate/v1/artifacts/'));
  assert.ok(Array.isArray(a.gaps) && a.gaps.length >= 1, 'gaps 如实保留');
  assert.ok(a.sourcesCount >= 3, 'sourcesCount');
  assert.equal(a.docId, artTask.docId);
  assert.equal(a.docVersion, 1);
  assert.equal(a.taskId, 'task-a-1');
  assert.equal(a.projectId, projA.id);
  // 相关记忆：任务范围事实（fact.taskId）+ runs.memoryRefs + 产物 sourceRefs；去重、可用性
  const ids = b.memoryRefs.map((m) => m.factId);
  assert.equal(new Set(ids).size, ids.length, 'memoryRefs 去重');
  assert.ok(ids.includes(F_TASK), 'task-scoped fact');
  assert.ok(ids.includes(F_QUOTE), 'run.memoryRefs / artifact ref');
  assert.ok(ids.includes(F_GOAL), 'artifact ref goal fact');
  assert.ok(!ids.includes(F_B), '不得含他人记忆');
  assert.equal(ids[0], F_TASK, '任务范围记忆排最前');
  const mTask = b.memoryRefs.find((m) => m.factId === F_TASK);
  assert.deepEqual(mTask, { factId: F_TASK, text: '报价方案定稿要先核对交付周期', topic: '工作', goal: false, type: 'fact', available: true });
  const mGoal = b.memoryRefs.find((m) => m.factId === F_GOAL);
  assert.equal(mGoal.goal, true);
  assert.equal(mGoal.type, 'goal');
  assert.equal(mGoal.available, true);
  // 过程：按 at 倒序；含 created/execution/run/artifact/agent_task
  const p = b.process;
  assert.ok(p.length >= 9, 'process entries: ' + p.length);
  for (let i = 1; i < p.length; i += 1) assert.ok(Date.parse(p[i - 1].at) >= Date.parse(p[i].at), 'process 倒序 @' + i);
  const types = new Set(p.map((e) => e.type));
  for (const t of ['created', 'execution', 'run', 'artifact', 'agent_task']) assert.ok(types.has(t), 'process 含 ' + t);
  assert.ok(!types.has('completed') && !types.has('cancelled'), '未完成/未取消不生成 completed/cancelled');
  const created = p.find((e) => e.type === 'created');
  assert.equal(created.at, '2026-12-13T02:00:00.000Z');
  assert.match(created.summary, /创建任务「报价方案定稿」/);
  assert.deepEqual(created.refs, { taskId: 'task-a-1' });
  const execs = p.filter((e) => e.type === 'execution');
  assert.equal(execs.length, 3);
  assert.deepEqual(execs.map((e) => e.refs.kind).sort(), ['claimed', 'finished', 'started']);
  for (const e of execs) { assert.equal(e.refs.taskId, 'task-a-1'); assert.equal(e.refs.attemptId, att.attemptId); assert.ok(e.refs.eventId); }
  const runEntry = p.find((e) => e.type === 'run');
  assert.equal(runEntry.refs.runId, 'run-work-a');
  assert.equal(runEntry.refs.operationId, 'op-work-a');
  assert.equal(runEntry.at, '2026-12-13T02:05:02.000Z');
  const artEntry = p.find((e) => e.type === 'artifact');
  assert.equal(artEntry.at, '2026-12-13T03:00:00.000Z');
  assert.equal(artEntry.refs.artifactId, artTask.hash);
  const agEntry = p.find((e) => e.type === 'agent_task');
  assert.equal(agEntry.refs.agentTaskId, AGENT_A);
  assert.match(agEntry.summary, /后台调研：客户提案案例/);
  assert.ok(!JSON.stringify(p).includes(AGENT_OTHER), '不关联无关后台任务');
  // 后台任务（只返回必填字段；不混入无关后台任务）
  assert.equal(b.agentTasks.length, 1);
  const atOut = b.agentTasks[0];
  assert.deepEqual(Object.keys(atOut).sort(), ['createdAt', 'name', 'resultPreview', 'status', 'taskId', 'updatedAt']);
  assert.equal(atOut.taskId, AGENT_A);
  assert.equal(atOut.name, '后台调研：客户提案案例');
  assert.equal(atOut.status, 'succeeded');
  assert.match(atOut.resultPreview, /找到 2 个可引用案例/);
  assert.ok(!JSON.stringify(b.agentTasks).includes(AGENT_OTHER));
  // 审核：verifier（后台任务抽查）+ quality 摘要（同对话 runLedger）；按 at 倒序
  const auditKinds = b.audit.map((x) => x.kind);
  assert.ok(auditKinds.includes('verifier'), 'verifier audit');
  assert.ok(auditKinds.includes('quality'), 'quality audit');
  const ver = b.audit.find((x) => x.kind === 'verifier');
  assert.equal(ver.agentTaskId, AGENT_A);
  assert.equal(ver.supported, true);
  assert.equal(ver.sources, 2);
  assert.match(ver.note, /有材料支撑/);
  const ql = b.audit.find((x) => x.kind === 'quality');
  assert.equal(ql.runId, 'turn-work-a-1');
  assert.equal(ql.verdict, 'corrected');
  assert.deepEqual(ql.fired, ['unbacked_action']);
  assert.equal(ql.linkBasis, 'conversation');
  for (let i = 1; i < b.audit.length; i += 1) assert.ok(Date.parse(b.audit[i - 1].at) >= Date.parse(b.audit[i].at), 'audit 倒序');
  // 追溯入口
  assert.equal(b.trace.endpoint, '/api/tomorrow/work/trace');
  assert.equal(b.trace.query.taskId, 'task-a-1');
  assert.deepEqual(b.trace.artifactIds, [artTask.hash]);
  assert.equal(b.trace.auditCount, b.audit.length);
  assert.ok(b.trace.href.startsWith('/api/tomorrow/work/trace?taskId=task-a-1'));
  // updatedAt 合法且不早于最后产物
  assert.ok(Number.isFinite(Date.parse(b.updatedAt)));
  assert.ok(Date.parse(b.updatedAt) >= Date.parse(artTask.createdAt));
  // limitations 如实包含口径与本次覆盖
  const lim = b.limitations.join('\n');
  assert.match(lim, /任务改期\/编辑\/完成\/取消没有独立历史事件流水/);
  assert.match(lim, /产物登记表（work-artifacts\.json）只保存 sourcesCount/);
  assert.match(lim, /agentTasks 与用户任务\/项目没有外键/);
  assert.match(lim, /chat\.claim \/ chat\.guard/);
  assert.doesNotMatch(lim, /暂无产物登记/);
  assert.doesNotMatch(lim, /未关联到后台任务/);
  assert.match(lim, /agentTask\.originTurnId 当前未包含在 agentTasks store 的公开投影/);
});

// ============================================================================
// 2) 任务 work：完成/取消/空态（不报错）与 updated 口径
// ============================================================================
test('任务 work：已完成/已取消/空态不报错；空态 limitations 如实说明', async () => {
  // 已完成（无产物、无记忆、无后台任务）
  const done = await taskWork('task-a-2');
  assert.equal(done.status, 200, done.raw);
  const d = done.json;
  assert.equal(d.task.id, 'task-a-2');
  assert.equal(d.task.disposition, 'done');
  assert.equal(d.project.id, projA.id);
  assert.deepEqual(d.artifacts, []);
  assert.deepEqual(d.memoryRefs, []);
  assert.deepEqual(d.agentTasks, []);
  assert.deepEqual(d.audit, []);
  const dtypes = d.process.map((e) => e.type);
  assert.ok(dtypes.includes('created'));
  assert.ok(dtypes.includes('completed'));
  assert.ok(!dtypes.includes('cancelled'));
  const dlim = d.limitations.join('\n');
  assert.match(dlim, /该任务暂无产物登记/);
  assert.match(dlim, /未命中任何关联记忆/);
  assert.match(dlim, /未关联到后台任务/);
  assert.match(dlim, /本次没有取到审核记录/);
  // 已取消
  const cancelled = await taskWork('task-a-cancel');
  assert.equal(cancelled.status, 200, cancelled.raw);
  const c = cancelled.json;
  assert.equal(c.task.disposition, 'cancelled');
  const ctypes = c.process.map((e) => e.type);
  assert.ok(ctypes.includes('created'));
  assert.ok(ctypes.includes('cancelled'));
  assert.ok(!ctypes.includes('completed'));
  assert.equal(c.process.find((e) => e.type === 'cancelled').refs.taskId, 'task-a-cancel');
  // 空态：无产物/无记忆/无后台任务/无执行台账
  const empty = await taskWork('task-a-3');
  assert.equal(empty.status, 200, empty.raw);
  const e = empty.json;
  assert.equal(e.task.id, 'task-a-3');
  assert.deepEqual(e.artifacts, []);
  assert.deepEqual(e.memoryRefs, []);
  assert.deepEqual(e.agentTasks, []);
  assert.deepEqual(e.audit, []);
  const etypes = e.process.map((x) => x.type);
  assert.ok(etypes.includes('created'), '空态任务仍有 created');
  assert.ok(etypes.every((t) => t === 'created' || t === 'updated'), '空态任务只含 created/updated：' + etypes.join(','));
  assert.ok(!etypes.includes('artifact') && !etypes.includes('agent_task') && !etypes.includes('execution') && !etypes.includes('run'));
  assert.equal(e.process.find((x) => x.type === 'created').at, '2026-12-11T02:00:00.000Z');
  assert.ok(e.limitations.length >= 4);
  assert.ok(Number.isFinite(Date.parse(e.updatedAt)));
  // 不存在的任务：404 信封
  const nf = await taskWork('task-does-not-exist');
  assert.equal(nf.status, 404);
  assert.equal(nf.json.object, 'error');
  assert.equal(nf.json.code, 'work.not_found');
});

// ============================================================================
// 3) 项目 work：任务/材料去重/记忆去重/时间线/stats/空项目
// ============================================================================
test('项目 work：任务精简投影、材料与记忆去重、timeline 倒序、stats 口径', async () => {
  const r = await projectWork(projA.id);
  assert.equal(r.status, 200, r.raw);
  const b = r.json;
  assert.equal(b.object, 'projectWork');
  assert.equal(b.project.id, projA.id);
  assert.equal(b.project.name, '客户提案项目2026');
  assert.equal(b.project.ownerId, undefined, '不回显 ownerId');
  // tasks：仅 projectId===projA.id 的 4 个任务，createdAt 倒序；精简字段
  assert.deepEqual(b.tasks.map((t) => t.id), ['task-a-1', 'task-a-2', 'task-a-3', 'task-a-cancel']);
  assert.ok(!b.tasks.some((t) => t.id === 'task-b-1'), '不含他人任务');
  for (const t of b.tasks) {
    assert.equal(t.projectId, undefined, '精简投影不含 projectId');
    for (const k of ['id', 'title', 'name', 'status', 'disposition', 'category', 'boardStatus', 'boardColumn', 'priority', 'tags', 'dueAt', 'duePrecision', 'progress', 'version', 'createdAt', 'updatedAt']) assert.ok(k in t, '精简任务缺字段 ' + k);
  }
  assert.equal(b.tasks[0].boardStatus, 'todo');
  assert.equal(b.tasks[0].category, 'todo');
  assert.equal(b.tasks[1].category, 'done');
  assert.equal(b.tasks[3].category, 'cancelled');
  // artifacts：projectId===projA 或 taskId 属于项目任务；按 hash 去重；createdAt 倒序
  const hashes = b.artifacts.map((a) => a.hash);
  assert.equal(new Set(hashes).size, hashes.length, 'artifacts 去重');
  assert.deepEqual(hashes, [artTimeline.hash, artProject.hash, artTask.hash]);
  assert.ok(!hashes.includes(artB.hash), '不含他人产物');
  // 任务级材料（同时带 projectId+taskId）只出现一次
  assert.equal(hashes.filter((h) => h === artTask.hash).length, 1);
  for (let i = 1; i < b.artifacts.length; i += 1) assert.ok(Date.parse(b.artifacts[i - 1].createdAt) >= Date.parse(b.artifacts[i].createdAt));
  // memoryRefs：任务记忆 + 产物 refs；按 factId 去重；无他人记忆
  const mids = b.memoryRefs.map((m) => m.factId);
  assert.equal(new Set(mids).size, mids.length, 'memoryRefs 去重');
  for (const id of [F_TASK, F_QUOTE, F_GOAL]) assert.ok(mids.includes(id), 'memoryRefs 含 ' + id);
  assert.ok(!mids.includes(F_B), '不含他人记忆');
  assert.ok(b.memoryRefs.every((m) => m.available === true));
  // timeline：合并 tasks 创建/完成/取消、artifacts 创建、agentTasks；倒序；≤50
  const tl = b.timeline;
  assert.ok(tl.length >= 7, 'timeline entries: ' + tl.length);
  for (let i = 1; i < tl.length; i += 1) assert.ok(Date.parse(tl[i - 1].at) >= Date.parse(tl[i].at), 'timeline 倒序 @' + i);
  const ttypes = tl.map((e) => e.type);
  assert.equal(ttypes.filter((t) => t === 'created').length, 4, '4 个任务创建');
  assert.equal(ttypes.filter((t) => t === 'completed').length, 1, '1 个任务完成');
  assert.equal(ttypes.filter((t) => t === 'cancelled').length, 1, '1 个任务取消');
  assert.equal(ttypes.filter((t) => t === 'artifact').length, 3, '3 个产物创建');
  assert.equal(ttypes.filter((t) => t === 'agent_task').length, 1, '1 个关联后台任务');
  for (const type of ['created', 'completed', 'cancelled', 'artifact', 'agent_task']) assert.ok(ttypes.includes(type), 'timeline 含 ' + type);
  const finished = tl.find((e) => e.type === 'completed');
  assert.equal(finished.refs.taskId, 'task-a-2');
  assert.equal(finished.refs.projectId, projA.id);
  assert.ok(tl.filter((e) => e.type === 'artifact').every((e) => e.refs.projectId === projA.id || e.refs.taskId));
  // stats
  assert.deepEqual(b.stats, {
    tasks: 4, total: 4, done: 1, todo: 2, cancelled: 1, inProgress: 0,
    artifacts: 3, memoryRefs: b.memoryRefs.length, agentTasks: 1,
  });
  // trace 入口
  assert.equal(b.trace.endpoint, '/api/tomorrow/work/trace');
  assert.deepEqual(b.trace.query, { projectId: projA.id });
  assert.equal(b.trace.href, '/api/tomorrow/work/trace?projectId=' + encodeURIComponent(projA.id));
  // updatedAt 合法
  assert.ok(Number.isFinite(Date.parse(b.updatedAt)));
  assert.ok(Date.parse(b.updatedAt) >= Date.parse(artTimeline.createdAt));
  // limitations
  const lim = b.limitations.join('\n');
  assert.match(lim, /任务改期\/编辑\/完成\/取消没有独立历史事件流水/);
  assert.match(lim, /产物登记表（work-artifacts\.json）只保存 sourcesCount/);
  assert.match(lim, /agentTasks 与用户任务\/项目没有外键/);
});

test('项目 work：空项目空态不报错、stats 全 0；他人/未知项目 404 不泄漏', async () => {
  const empty = await projectWork(projEmpty.id);
  assert.equal(empty.status, 200, empty.raw);
  const e = empty.json;
  assert.equal(e.object, 'projectWork');
  assert.equal(e.project.id, projEmpty.id);
  assert.deepEqual(e.tasks, []);
  assert.deepEqual(e.artifacts, []);
  assert.deepEqual(e.memoryRefs, []);
  assert.deepEqual(e.timeline, []);
  assert.deepEqual(e.stats, { tasks: 0, total: 0, done: 0, todo: 0, cancelled: 0, inProgress: 0, artifacts: 0, memoryRefs: 0, agentTasks: 0 });
  assert.equal(e.updatedAt, projEmpty.createdAt || e.updatedAt);
  assert.ok(Number.isFinite(Date.parse(e.updatedAt)));
  assert.ok(e.limitations.some((x) => /该项目下暂无任务/.test(x)));
  // 他人项目（B 的项目）→ 404，不泄漏项目名/任务名/产物
  const foreign = await projectWork(projB.id, cookieA);
  assert.equal(foreign.status, 404);
  assert.equal(foreign.json.code, 'work.not_found');
  assert.ok(!foreign.raw.includes('B 的私有项目'));
  assert.ok(!foreign.raw.includes('B 的私有任务'));
  // 未知项目 → 404
  const unknown = await projectWork('prj-does-not-exist', cookieA);
  assert.equal(unknown.status, 404);
  assert.equal(unknown.json.code, 'work.not_found');
});

// ============================================================================
// 4) trace：产物 → 来源 → 文档版本 → 任务动作 → 后台任务 → 运行/审核
// ============================================================================
test('trace(artifactId)：来源反查（memory/task/event/project/metric）+ 文档版本链 + 任务动作 + 运行审核', async () => {
  const r = await trace({ artifactId: artTask.hash });
  assert.equal(r.status, 200, r.raw);
  const b = r.json;
  assert.equal(b.object, 'workTrace');
  assert.deepEqual(b.scope, { kind: 'artifact', taskId: 'task-a-1', agentTaskId: null, projectId: projA.id, artifactId: artTask.hash, conversationId: 'conv-work-a' });
  assert.equal(b.task.id, 'task-a-1');
  assert.equal(b.project.id, projA.id);
  assert.equal(b.agentTask, null);
  // 产物明细
  assert.equal(b.artifacts.length, 1);
  const a = b.artifacts[0];
  assert.equal(a.hash, artTask.hash);
  assert.equal(a.template, 'proposal');
  assert.equal(a.docId, artTask.docId);
  assert.equal(a.document.available, true);
  assert.equal(a.document.currentVersion, 1);
  assert.equal(a.document.title, '客户提案（测试夹具）');
  assert.equal(a.document.status, 'active');
  assert.equal(a.document.ownerId, undefined, '不回显 ownerId');
  assert.equal(a.document.versions.length, 1);
  assert.equal(a.document.versions[0].artifactHash, artTask.hash);
  assert.equal(a.document.versions[0].version, 1);
  assert.equal(a.sources.stored, false, '登记表不保存 sources 明细须显式说明');
  assert.equal(a.sources.sourcesCount, artTask.sourcesCount);
  // 来源：projectId/taskId（linkage）+ sections[].sourceRefs
  const refs = a.sources.refs;
  assert.ok(refs.includes(projA.id), 'project ref');
  assert.ok(refs.includes('task-a-1'), 'task ref');
  assert.ok(refs.includes(F_QUOTE), 'memory ref (factQuote)');
  assert.ok(refs.includes(F_TASK), 'memory ref (task-scoped fact via sourceRefs)');
  const byRef = new Map(a.sources.items.map((x) => [x.ref, x]));
  assert.equal(byRef.get(projA.id).type, 'project');
  assert.equal(byRef.get(projA.id).available, true);
  assert.equal(byRef.get(projA.id).label, '客户提案项目2026');
  assert.ok(byRef.get(projA.id).origins.includes('linkage'));
  assert.equal(byRef.get('task-a-1').type, 'task');
  assert.equal(byRef.get('task-a-1').available, true);
  assert.ok(byRef.get('task-a-1').origins.includes('linkage'));
  const mQuote = byRef.get(F_QUOTE);
  assert.equal(mQuote.type, 'memory');
  assert.equal(mQuote.available, true);
  assert.match(mQuote.excerpt, /12 月 9 日底稿/);
  assert.ok(mQuote.origins.includes('sectionRef'));
  assert.ok(a.sources.items.every((x) => x.type !== 'unknown' && x.available === true), '所有来源可解析');
  // 汇总 sources 与文档
  assert.ok(b.sources.some((s) => s.ref === F_QUOTE && s.artifacts.includes(artTask.hash)));
  assert.equal(b.documents.length, 1);
  assert.equal(b.documents[0].docId, artTask.docId);
  assert.equal(b.documents[0].versions.length, 1);
  // 任务动作：当前字段 + attempts/events/receipts/runs
  assert.equal(b.taskActions.length, 1);
  const ta = b.taskActions[0];
  assert.equal(ta.taskId, 'task-a-1');
  assert.equal(ta.title, '报价方案定稿');
  assert.equal(ta.attempts.length, 1);
  assert.equal(ta.attempts[0].attemptId, att.attemptId);
  assert.equal(ta.attempts[0].status, 'succeeded');
  assert.equal(ta.attempts[0].leaseToken, undefined, '不回显 leaseToken');
  assert.deepEqual(ta.events.map((e) => e.kind), ['claimed', 'started', 'finished']);
  assert.deepEqual(ta.events.map((e) => e.title), ['认领任务', '开始执行', '执行完成']);
  assert.equal(ta.receipts.length, 1);
  assert.equal(ta.receipts[0].receiptId, 'rcpt-work-a-1');
  assert.equal(ta.receipts[0].operationId, 'op-work-a');
  assert.equal(ta.receipts[0].status, 'succeeded');
  assert.equal(ta.receipts[0].leaseToken, undefined);
  assert.equal(ta.runs.length, 1);
  assert.equal(ta.runs[0].runId, 'run-work-a');
  assert.equal(ta.runs[0].operationId, 'op-work-a');
  assert.equal(ta.runs[0].status, 'succeeded');
  // 后台任务（conversation 关联）
  assert.equal(b.agentTasks.length, 1);
  assert.equal(b.agentTasks[0].taskId, AGENT_A);
  assert.equal(b.agentTasks[0].linkBasis, 'conversation');
  assert.equal(b.agentTasks[0].statusLabel, '已完成');
  assert.equal(b.agentTasks[0].conversationId, 'conv-work-a');
  assert.ok(!JSON.stringify(b.agentTasks).includes(AGENT_OTHER));
  // 运行账：agent run（runId=agentTaskId）+ 同对话聊天 run（quality step）
  const runIds = b.runs.map((x) => x.runId);
  assert.ok(runIds.includes(AGENT_A), 'agent run linked by runId=agentTaskId');
  assert.ok(runIds.includes('turn-work-a-1'), 'chat run linked by conversation');
  const agentRun = b.runs.find((x) => x.runId === AGENT_A);
  assert.equal(agentRun.surface, 'agent');
  assert.equal(agentRun.linkBasis, 'agent');
  assert.deepEqual(agentRun.steps.map((s) => s.name), ['web_search', 'memory_search']);
  const chatRun = b.runs.find((x) => x.runId === 'turn-work-a-1');
  assert.equal(chatRun.linkBasis, 'conversation');
  assert.deepEqual(chatRun.steps.map((s) => s.name), ['task_create', 'quality']);
  // 审核：verifier + quality；quality 来自 runLedger step；不编造 chat.claim/guard 原文
  const ver = b.audit.find((x) => x.kind === 'verifier');
  assert.equal(ver.agentTaskId, AGENT_A);
  assert.equal(ver.supported, true);
  const ql = b.audit.find((x) => x.kind === 'quality');
  assert.equal(ql.runId, 'turn-work-a-1');
  assert.equal(ql.verdict, 'corrected');
  assert.deepEqual(ql.fired, ['unbacked_action']);
  assert.ok(!('claims' in ql) && !('guards' in ql), '没有持久化的 claim/guard 明细不得编造');
  for (let i = 1; i < b.audit.length; i += 1) assert.ok(Date.parse(b.audit[i - 1].at) >= Date.parse(b.audit[i].at));
  // 相关记忆（trace 同样给出）
  assert.ok(b.memoryRefs.some((m) => m.factId === F_TASK && m.available === true));
  assert.ok(!b.memoryRefs.some((m) => m.factId === F_B));
  // limitations
  const lim = b.limitations.join('\n');
  assert.match(lim, /chat\.claim \/ chat\.guard 只在聊天流中作为 SSE 事件实时下发/);
  assert.match(lim, /任务改期\/编辑\/完成\/取消没有独立历史事件流水/);
  assert.match(lim, /产物登记表（work-artifacts\.json）只保存 sourcesCount/);
  assert.match(lim, /run-ledger 每人只保留最近 200 次运行/);
  assert.ok(Number.isFinite(Date.parse(b.updatedAt)));
});

test('trace(timeline artifact)：event 来源可反查（cal-* → 日程标题/开始时间）', async () => {
  const r = await trace({ artifactId: artTimeline.hash });
  assert.equal(r.status, 200, r.raw);
  const b = r.json;
  const a = b.artifacts[0];
  const evRef = a.sources.items.find((x) => x.type === 'event');
  assert.ok(evRef, 'timeline artifact 应引用 event 来源');
  assert.equal(evRef.ref, evA.id);
  assert.equal(evRef.available, true);
  assert.equal(evRef.label, '客户提案评审会');
  assert.match(evRef.excerpt, /客户提案评审会/);
  assert.ok(a.sources.refs.includes(evA.id));
  // 来源里同时含 project/task/memory（timeline 模板会把 open tasks 挂到 risks 节）
  assert.ok(a.sources.items.some((x) => x.type === 'project'));
  assert.ok(a.sources.items.some((x) => x.type === 'task'));
  assert.equal(b.documents.length, 0, 'visual 产物无 docId/docVersion');
  assert.equal(a.document, null);
  // 未持久化 sources 明细：sourcesCount 可能大于可解析 refs（如实说明）
  assert.equal(a.sources.stored, false);
});

test('trace(taskId / taskId+projectId)：任务锚点；冲突项目、错配产物 404', async () => {
  const r = await trace({ taskId: 'task-a-1' });
  assert.equal(r.status, 200, r.raw);
  const b = r.json;
  assert.equal(b.scope.kind, 'task');
  assert.equal(b.scope.taskId, 'task-a-1');
  assert.equal(b.scope.projectId, projA.id);
  assert.equal(b.artifacts.length, 1);
  assert.equal(b.artifacts[0].hash, artTask.hash);
  assert.equal(b.taskActions.length, 1);
  assert.equal(b.agentTasks.length, 1);
  assert.ok(b.runs.some((x) => x.runId === AGENT_A));
  assert.ok(b.audit.some((x) => x.kind === 'verifier'));
  // 一致组合：taskId + 所属 projectId
  const both = await trace({ taskId: 'task-a-1', projectId: projA.id });
  assert.equal(both.status, 200, both.raw);
  assert.equal(both.json.scope.kind, 'task');
  assert.equal(both.json.scope.projectId, projA.id);
  // 冲突：任务不属于该（本人的）项目 → 404，不泄漏
  const mism = await trace({ taskId: 'task-a-1', projectId: projEmpty.id });
  assert.equal(mism.status, 404);
  assert.equal(mism.json.code, 'work.not_found');
  assert.ok(!mism.raw.includes('报价方案定稿'));
  // 冲突：产物挂 task-a-1，但带 task-a-2 → 404
  const wrongTask = await trace({ artifactId: artTask.hash, taskId: 'task-a-2' });
  assert.equal(wrongTask.status, 404);
  assert.equal(wrongTask.json.code, 'work.not_found');
  assert.ok(!wrongTask.raw.includes('客户提案（测试夹具）'));
  // 冲突：产物挂 projA，但带 projEmpty → 404
  const wrongProj = await trace({ artifactId: artTask.hash, projectId: projEmpty.id });
  assert.equal(wrongProj.status, 404);
  // 一致：产物 + 所属 taskId / projectId
  const okBoth = await trace({ artifactId: artTask.hash, taskId: 'task-a-1', projectId: projA.id });
  assert.equal(okBoth.status, 200, okBoth.raw);
  assert.equal(okBoth.json.scope.kind, 'artifact');
  // 空态任务 trace：200，不报错；无产物/无预算/无审核
  const empty = await trace({ taskId: 'task-a-3' });
  assert.equal(empty.status, 200, empty.raw);
  assert.deepEqual(empty.json.artifacts, []);
  assert.deepEqual(empty.json.sources, []);
  assert.deepEqual(empty.json.documents, []);
  assert.deepEqual(empty.json.runs, []);
  assert.deepEqual(empty.json.audit, []);
  assert.deepEqual(empty.json.agentTasks, []);
  assert.equal(empty.json.taskActions.length, 1);
  assert.equal(empty.json.taskActions[0].attempts.length, 0);
  assert.match(empty.json.limitations.join('\n'), /任务执行台账为空/);
  assert.match(empty.json.limitations.join('\n'), /本次范围内没有取到 verifier 抽查或 quality 摘要记录/);
});

test('trace(projectId)：项目锚点聚合；trace(agentTaskId)：后台任务锚点 + 检查员审核', async () => {
  // 项目锚点
  const r = await trace({ projectId: projA.id });
  assert.equal(r.status, 200, r.raw);
  const b = r.json;
  assert.equal(b.scope.kind, 'project');
  assert.equal(b.scope.projectId, projA.id);
  assert.equal(b.scope.taskId, null);
  assert.equal(b.task, null);
  assert.equal(b.project.id, projA.id);
  assert.deepEqual(b.artifacts.map((a) => a.hash), [artTimeline.hash, artProject.hash, artTask.hash]);
  assert.equal(b.taskActions.length, 4);
  assert.deepEqual(b.taskActions.map((x) => x.taskId).sort(), ['task-a-1', 'task-a-2', 'task-a-3', 'task-a-cancel']);
  assert.equal(b.agentTasks.length, 1);
  assert.ok(b.runs.some((x) => x.runId === AGENT_A));
  assert.ok(b.runs.some((x) => x.runId === 'turn-work-a-1'));
  assert.ok(b.audit.some((x) => x.kind === 'verifier' && x.agentTaskId === AGENT_A));
  // 3 个产物里 1 个有 docId（proposal）；visual 不建实体
  assert.equal(b.documents.length, 1);
  assert.equal(b.documents[0].docId, artTask.docId);
  assert.ok(b.sources.some((x) => x.type === 'event' && x.ref === evA.id));
  assert.ok(b.sources.some((x) => x.type === 'metric'));
  // 后台任务锚点（taskId 传 at-*，仅本人后台任务；走 verifier + agent run）
  const ag = await trace({ taskId: AGENT_A });
  assert.equal(ag.status, 200, ag.raw);
  const g = ag.json;
  assert.equal(g.scope.kind, 'agentTask');
  assert.equal(g.scope.agentTaskId, AGENT_A);
  assert.equal(g.scope.taskId, null);
  assert.equal(g.agentTask.taskId, AGENT_A);
  assert.equal(g.agentTask.name, '后台调研：客户提案案例');
  assert.equal(g.agentTask.statusLabel, '已完成');
  assert.equal(g.agentTask.linkBasis, 'anchor');
  assert.equal(g.agentTasks.length, 1);
  assert.equal(g.agentTasks[0].taskId, AGENT_A);
  assert.equal(g.taskActions.length, 1, '同 conversationId 的任务上下文');
  assert.equal(g.taskActions[0].taskId, 'task-a-1');
  assert.ok(g.artifacts.length >= 1, '同对话产物上下文');
  const agRun = g.runs.find((x) => x.runId === AGENT_A);
  assert.ok(agRun && agRun.linkBasis === 'agent');
  assert.ok(g.audit.some((x) => x.kind === 'verifier' && x.agentTaskId === AGENT_A));
  assert.ok(g.audit.some((x) => x.kind === 'quality' && x.runId === 'turn-work-a-1'));
  assert.match(g.limitations.join('\n'), /后台任务锚点/);
  // 后台任务锚点 + projectId → 404（不支持组合）
  const badCombo = await trace({ taskId: AGENT_A, projectId: projA.id });
  assert.equal(badCombo.status, 404);
});

test('trace：limit 截断与参数校验（400/404）', async () => {
  const lim = await trace({ projectId: projA.id, limit: '1' });
  assert.equal(lim.status, 200, lim.raw);
  const b = lim.json;
  assert.equal(b.artifacts.length, 1);
  assert.equal(b.taskActions.length, 1);
  assert.equal(b.agentTasks.length, 1);
  assert.ok(b.runs.length <= 1);
  assert.ok(b.audit.length <= 1);
  assert.match(b.limitations.join('\n'), /仅返回最近 1 条/);
  // limit 非法 / 缺锚点 → 400 work.invalid_request
  for (const q of [{}, { limit: '5' }, { taskId: 'task-a-1', limit: '0' }, { taskId: 'task-a-1', limit: '101' }, { taskId: 'task-a-1', limit: 'abc' }, { projectId: projA.id, limit: '2.5' }]) {
    const r = await trace(q);
    assert.equal(r.status, 400, JSON.stringify(q) + ' → ' + r.raw);
    assert.equal(r.json.object, 'error');
    assert.equal(r.json.code, 'work.invalid_request');
  }
  // 未知 id → 404（不泄漏）
  for (const q of [{ taskId: 'task-nope' }, { projectId: 'prj-nope' }, { artifactId: 'A'.repeat(64) }, { taskId: 'at-nope' }]) {
    const r = await trace(q);
    assert.equal(r.status, 404, JSON.stringify(q) + ' → ' + r.raw);
    assert.equal(r.json.code, 'work.not_found');
  }
  // 任务 work / 项目 work 的 limit 也校验
  const badTaskLimit = await taskWork('task-a-1', cookieA, '?limit=0');
  assert.equal(badTaskLimit.status, 400);
  assert.equal(badTaskLimit.json.code, 'work.invalid_request');
  const badProjLimit = await projectWork(projA.id, cookieA, '?limit=999');
  assert.equal(badProjLimit.status, 400);
  assert.equal(badProjLimit.json.code, 'work.invalid_request');
  const limitedProc = await taskWork('task-a-1', cookieA, '?limit=2');
  assert.equal(limitedProc.status, 200);
  assert.equal(limitedProc.json.process.length, 2);
  assert.ok(limitedProc.json.limitations.some((x) => /过程事件超过 2 条/.test(x)));
  const limitedTl = await projectWork(projA.id, cookieA, '?limit=3');
  assert.equal(limitedTl.status, 200);
  assert.equal(limitedTl.json.timeline.length, 3);
  assert.ok(limitedTl.json.limitations.some((x) => /时间线共 \d+ 条，仅返回最近 3 条/.test(x)));
});

// ============================================================================
// 5) owner 隔离（路由层鉴权 + 跨 owner 404 不泄漏）
// ============================================================================
test('owner 隔离：未登录 401；A/B 跨 owner 任务/项目/产物/后台任务全部 404 且不泄漏原文', async () => {
  // 未登录 / 伪造 cookie → 401
  const noCookie = await taskWork('task-a-1', null);
  assert.equal(noCookie.status, 401);
  assert.equal(noCookie.json.object, 'error');
  assert.match(noCookie.json.code, /unauthorized/);
  const badCookie = await projectWork(projA.id, 'tomorrow_session=forged');
  assert.equal(badCookie.status, 401);
  const noCookieTrace = await trace({ taskId: 'task-a-1' }, null);
  assert.equal(noCookieTrace.status, 401);
  // B 访问 A 的任务 → 404（不泄漏任务名/产物/记忆原文）
  const bOnA = await taskWork('task-a-1', cookieB);
  assert.equal(bOnA.status, 404, bOnA.raw);
  assert.equal(bOnA.json.code, 'work.not_found');
  assert.equal(bOnA.json.object, 'error');
  for (const secret of ['报价方案定稿', '客户提案（测试夹具）', artTask.hash, F_QUOTE, '客户提案项目2026', '找到 2 个可引用案例']) {
    assert.ok(!bOnA.raw.includes(secret), 'B 读 A 任务响应泄漏: ' + secret);
  }
  // A 访问 B 的项目 → 404 不泄漏
  const aOnB = await projectWork(projB.id, cookieA);
  assert.equal(aOnB.status, 404);
  assert.ok(!aOnB.raw.includes('B 的私有项目') && !aOnB.raw.includes('B 的私有任务') && !aOnB.raw.includes(artB.hash));
  // B 访问 A 的产物 trace / 项目 trace / 任务 trace → 404 不泄漏
  const bArt = await trace({ artifactId: artTask.hash }, cookieB);
  assert.equal(bArt.status, 404);
  assert.ok(!bArt.raw.includes('客户提案（测试夹具）') && !bArt.raw.includes('报价方案定稿'));
  const bProj = await trace({ projectId: projA.id }, cookieB);
  assert.equal(bProj.status, 404);
  assert.ok(!bProj.raw.includes('客户提案项目2026'));
  const bTask = await trace({ taskId: 'task-a-1' }, cookieB);
  assert.equal(bTask.status, 404);
  assert.ok(!bTask.raw.includes('报价方案定稿'));
  // B 访问 A 的后台任务锚点 → 404
  const bAgent = await trace({ taskId: AGENT_A }, cookieB);
  assert.equal(bAgent.status, 404);
  assert.ok(!bAgent.raw.includes('后台调研：客户提案案例'));
  // A 访问 B 的产物 trace → 404
  const aOnBArt = await trace({ artifactId: artB.hash }, cookieA);
  assert.equal(aOnBArt.status, 404);
  assert.ok(!aOnBArt.raw.includes('B 的提案材料'));
  // B 自己的读口正常（且不含 A 的数据）
  const bOwn = await taskWork('task-b-1', cookieB);
  assert.equal(bOwn.status, 200, bOwn.raw);
  assert.equal(bOwn.json.task.id, 'task-b-1');
  assert.equal(bOwn.json.project.id, projB.id);
  assert.equal(bOwn.json.artifacts.length, 1);
  assert.equal(bOwn.json.artifacts[0].hash, artB.hash);
  for (const secret of ['报价方案定稿', '客户提案项目2026', F_QUOTE, F_TASK, '后台调研：客户提案案例']) assert.ok(!bOwn.raw.includes(secret), 'B 自己的任务 work 混入 A 数据: ' + secret);
  const bOwnProj = await projectWork(projB.id, cookieB);
  assert.equal(bOwnProj.status, 200, bOwnProj.raw);
  assert.equal(bOwnProj.json.project.id, projB.id);
  assert.ok(!bOwnProj.raw.includes('客户提案项目2026'));
  assert.ok(!bOwnProj.raw.includes(F_QUOTE));
  // B 的 trace(projectId) 不应关联到 A 的后台任务/运行/审核
  const bTrace = await trace({ projectId: projB.id }, cookieB);
  assert.equal(bTrace.status, 200, bTrace.raw);
  assert.ok(!bTrace.raw.includes(AGENT_A));
  assert.ok(!bTrace.raw.includes('turn-work-a-1'));
  assert.ok(!bTrace.raw.includes(F_QUOTE));
  // middleware SCOPED_APIS 已登记 work（账号模式放行 /api/tomorrow/work/*）
  const mw = fs.readFileSync(path.join(ROOT, 'middleware.js'), 'utf8');
  const block = mw.slice(mw.indexOf('const SCOPED_APIS'), mw.indexOf(']);', mw.indexOf('const SCOPED_APIS')));
  assert.match(block, /'work'/);
});

// ============================================================================
// 6) 只读：全部读口调用前后数据目录字节级不变（不写库）
// ============================================================================
test('只读：三个读口全部调用前后，STORE_DATA_DIR 全部文件 sha256 完全一致', async () => {
  closeSqlite(); // 关闭连接并清 WAL/SHM，快照只含稳定持久文件
  const before = snapshotStore();
  assert.ok(Object.keys(before).length >= 6, '快照文件数: ' + Object.keys(before).join(','));
  for (const f of ['app.sqlite', 'work-artifacts.json', 'agent-tasks.json', 'memory.json', 'run-ledger.json', 'verifier-log.json']) {
    assert.ok(before[f], 'seed 缺少 ' + f);
  }
  // 读口全量调用（服务 + 路由），覆盖命中与空态
  const calls = [
    () => taskWork('task-a-1'), () => taskWork('task-a-2'), () => taskWork('task-a-3'), () => taskWork('task-a-cancel'),
    () => projectWork(projA.id), () => projectWork(projEmpty.id),
    () => trace({ artifactId: artTask.hash }), () => trace({ taskId: 'task-a-1' }), () => trace({ projectId: projA.id }),
    () => trace({ taskId: AGENT_A }), () => trace({ artifactId: artTimeline.hash }),
  ];
  for (const call of calls) {
    const r = await call();
    assert.equal(r.status, 200, r.raw);
  }
  closeSqlite(); // 再关闭连接，清掉只读打开产生的 -wal/-shm
  const after = snapshotStore();
  assert.deepEqual(Object.keys(after).sort(), Object.keys(before).sort(), '读口不得新增/删除文件');
  for (const [name, hash] of Object.entries(before)) assert.equal(after[name], hash, '读口改写了文件: ' + name);
});
