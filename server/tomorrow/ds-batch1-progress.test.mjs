// ds-batch1-progress.test.mjs —— T1.7 任务进度（DSH 冻结验收反例）
// 基线：923a00f（功能已实现，全量 1367 全绿）。本文件是「冻结验收」而非 TDD 红灯：
//   断言实现符合下列口径，基线上应直接全绿；若失败，说明实现与口径不符（报告即可，不改产品代码）。
//
// 冻结口径（T1.7）：
//   a) 两条整理链执行完成 → 成果 result.progress 与投影 progress 都是 0–100 的真实数值，完成=100：
//        链① Run 草案确认（acceptRun → confirmRun，runService.js）
//        链② 直接执行（executePlan，planService.js）
//      两链都经 taskProjection.completedPlanResult 写入 progress。
//   b) 任务详情 API（GET /api/tomorrow/tasks/[taskId] → projectTask）返回 progress 数值 0–100：
//      执行中任务返回 checkpoint 的真实中间值（0 与小数原样返回，不夹值、不丢 0）。
//   c) 无进度记录的任务（未开始/旧版成果无 progress/失败无成果）→ progress 为 null/缺省，
//      不得由执行状态或处置状态编造 0 或 100。
//   d) 两轴分离：整理完成 = 执行进度 100；用户是否办完 = 处置状态（pending/done/deferred）。
//      POST complete 只写处置轴，不改执行进度；纯处置 done 不产生执行进度。
//
// 夹具：临时 STORE_DATA_DIR + SQLite（显式触发迁移）；demo 单 owner 会话
//   （P5_SESSION_SECRET + 本文件专属 TOMORROW_DEMO_ACTOR）。不启动服务、不访问网络；只操作本文件创建的 task id。
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ACTOR = 'ds-batch1-progress-owner'; // actor 隔离：本文件只认自己的 owner 会话
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-batch1-progress-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.P5_SESSION_SECRET = 'ds-batch1-progress-local-session';
process.env.TOMORROW_DEMO_ACTOR = ACTOR;
delete process.env.TOMORROW_AUTHN_ENABLED; // demo 单 owner 会话边界（不建账号库）
// store/sqlite.js 的迁移/夹具目录按 process.cwd() 解析：本文件要求从仓库根执行 node --test
if (process.cwd() !== ROOT) process.chdir(ROOT);

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'next/server') return next('next/server.js', context);
    if (specifier.startsWith('@/')) {
      const base = path.join(ROOT, specifier.slice(2));
      const filename = [base + '.js', path.join(base, 'index.js')].find((file) => fs.existsSync(file));
      if (filename) return { url: pathToFileURL(filename).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
test.after(() => {
  hooks.deregister();
  try { globalThis.__todaySqlite?.close?.(); } catch (_) { /* ignore */ }
  fs.rmSync(dir, { recursive: true, force: true });
});

// 迁移触发：先拿 sqlite 句柄建表，再取 store 门面（两处 import 同一模块实例）
const { ensureSqlite } = await import('../store/sqlite.js');
ensureSqlite();
const { store, storeBackend } = await import('../store/index.js');
const { projectTask } = await import('./taskProjection.js');
const { acceptRun, confirmRun } = await import('./runService.js');
const { executePlan } = await import('./planService.js');
const { issueSession } = await import('../p5/auth.js');
const listRoute = await import('../../app/api/tomorrow/tasks/route.js');
const detailRoute = await import('../../app/api/tomorrow/tasks/[taskId]/route.js');

// 夹具前置：本文件的口径只在 SQLite 后端成立（JSON 后端无 checkpoint/result 同构行为）
assert.equal(storeBackend, 'sqlite', '夹具：本文件要求 SQLite 后端（node:sqlite 不可用时会静默回退 JSON）');
const sessionHeaders = () => ({ 'x-p5-session': issueSession(ACTOR) });

// ---------------- 投影读数断言器（口径直接写进断言消息） ----------------
function numericProgress(task, label) {
  assert.ok(task && typeof task === 'object', label + '：任务对象缺失，实际=' + JSON.stringify(task));
  const p = task.progress;
  assert.equal(typeof p, 'number', label + '：progress 必须是数值（0–100），实际=' + JSON.stringify(p));
  assert.ok(Number.isFinite(p), label + '：progress 必须是有限数值，实际=' + JSON.stringify(p));
  assert.ok(p >= 0 && p <= 100, label + '：progress 必须落在 0–100，实际=' + p);
  return p;
}

// c 口径：无进度记录必须为空/缺省，且不得由状态编造 0 或 100
function emptyProgress(task, label) {
  assert.ok(task && typeof task === 'object', label + '：任务对象缺失，实际=' + JSON.stringify(task));
  const p = task.progress;
  assert.ok(
    p === null || p === undefined,
    label + '：无进度记录时 progress 应为 null/缺省，不得编造数值，实际=' + JSON.stringify(p),
  );
  assert.notEqual(p, 0, label + '：无进度记录不得编造 0');
  assert.notEqual(p, 100, label + '：无进度记录不得编造 100');
  return p;
}

// ---------------- 详情/列表读口（真实路由，带 owner 会话） ----------------
async function readDetail(taskId, headers = sessionHeaders()) {
  const request = new Request('http://localhost/api/tomorrow/tasks/' + encodeURIComponent(taskId), { headers });
  const response = await detailRoute.GET(request, { params: Promise.resolve({ taskId }) });
  const body = await response.json();
  return { response, body, task: body && body.task };
}

async function readList(headers = sessionHeaders()) {
  const request = new Request('http://localhost/api/tomorrow/tasks?limit=50', { headers });
  const response = await listRoute.GET(request);
  const body = await response.json();
  return { response, body, items: (body && body.items) || [] };
}

// ---------------- 旧数据/执行中数据夹具（只用公开 store API，不直接改表） ----------------
function createTask(id, { name = '进度反例-' + id } = {}) {
  const created = store.tasks.create({ id, name, description: 'DSH 冻结验收夹具', status: 'queued', taskType: 'plan' });
  assert.equal(created.ok, true, '夹具：建任务失败 ' + id + ' ' + JSON.stringify(created));
  return id;
}

function claim(id, workerId = 'dsb1-progress-fixture') {
  const claimed = store.tasks.claimQueued({ taskId: id, now: Date.now(), leaseMs: 60000, workerId });
  assert.ok(claimed && claimed.lease_token, '夹具：任务认领失败 ' + id + ' ' + JSON.stringify(claimed));
  return claimed.lease_token;
}

// 旧版成果：succeeded 但 result 里没有 progress（模拟旧任务缺少进度记录）
function legacySucceededWithoutProgress(id, result = { title: '旧成果', items: [], evidence: {} }) {
  createTask(id);
  const leaseToken = claim(id);
  const done = store.tasks.finishRun({ taskId: id, leaseToken, status: 'succeeded', result, now: Date.now() });
  assert.equal(done.ok, true, '夹具：写入旧版成果失败 ' + id);
  return id;
}

function failedWithoutProgress(id) {
  createTask(id);
  const leaseToken = claim(id);
  const done = store.tasks.finishRun({ taskId: id, leaseToken, status: 'failed', result: null, now: Date.now() });
  assert.equal(done.ok, true, '夹具：写入失败态失败 ' + id);
  return id;
}

function runningTaskAt(id, progress) {
  createTask(id);
  const leaseToken = claim(id);
  const saved = store.tasks.checkpoint({ taskId: id, leaseToken, data: { progress }, now: Date.now() });
  assert.equal(saved.ok, true, '夹具：写 checkpoint 失败 ' + id + ' progress=' + progress);
  return id;
}

// ==================================================================================
// a) 两条整理链执行完成 → 成果/投影 progress = 100
// ==================================================================================
test('反例 a-1｜整理链①：Run 草案确认执行完成 → 成果与投影 progress=100（0–100 数值）', async () => {
  const accepted = acceptRun(store, { actor: ACTOR, text: '明天上午整理季度会议材料', operationId: 'dsb1-progress-run-a1' });
  assert.equal(accepted.ok, true, '前提：acceptRun 应成功，实际=' + JSON.stringify(accepted));
  const confirmed = await confirmRun(store, { runId: accepted.run.id, draftVersion: accepted.draftVersion, actor: ACTOR });
  assert.equal(confirmed.ok, true, '前提：confirmRun 应成功，实际=' + JSON.stringify(confirmed));
  assert.equal(confirmed.task.status, 'succeeded', '整理链①完成后执行状态应为 succeeded');

  const persisted = store.tasks.get(confirmed.task.id);
  assert.ok(persisted, '整理链①应持久化任务');
  assert.equal(persisted.result && persisted.result.progress, 100, '整理链①完成成果应写 progress=100（真实完成，不夹值）');
  assert.equal(numericProgress(projectTask(persisted), '整理链①投影'), 100, '整理链①投影 progress 应为 100');

  // 幂等复核：重复确认不得把 100 改成 0/其它值
  const repeated = await confirmRun(store, { runId: accepted.run.id, draftVersion: accepted.draftVersion, actor: ACTOR });
  assert.equal(repeated.ok, true, '重复确认应成功（幂等）');
  assert.equal(repeated.duplicate, true, '重复确认应标记 duplicate');
  assert.equal(numericProgress(projectTask(store.tasks.get(confirmed.task.id)), '重复确认后投影'), 100);
});

test('反例 a-2｜整理链②：executePlan 直接执行完成 → 成果与投影 progress=100（0–100 数值）', async () => {
  const direct = await executePlan({
    text: '明天下午整理供应商报价材料',
    operationId: 'dsb1-progress-plan-a2',
    taskStore: store,
    actor: ACTOR,
  });
  assert.equal(direct.ok, true, '前提：executePlan 应成功，实际=' + JSON.stringify(direct));
  assert.equal(direct.task.status, 'succeeded', '整理链②完成后执行状态应为 succeeded');
  assert.equal(direct.result && direct.result.progress, 100, '整理链②返回成果应带 progress=100');

  const persisted = store.tasks.get(direct.task.id);
  assert.equal(persisted.result && persisted.result.progress, 100, '整理链②持久化成果应写 progress=100');
  assert.equal(numericProgress(projectTask(persisted), '整理链②投影'), 100, '整理链②投影 progress 应为 100');

  // 同载荷重放：不重复执行，进度也不得回退/丢值
  const replay = await executePlan({
    text: '明天下午整理供应商报价材料',
    operationId: 'dsb1-progress-plan-a2',
    taskStore: store,
    actor: ACTOR,
  });
  assert.equal(replay.ok, true, '同载荷重放应成功（幂等）');
  assert.equal(replay.duplicate, true, '同载荷重放应标记 duplicate');
  assert.equal(numericProgress(projectTask(store.tasks.get(direct.task.id)), '重放后投影'), 100);
});

// ==================================================================================
// b) 任务详情 API 返回 progress 数值 0–100（执行完成=100；执行中=真实中间值）
// ==================================================================================
test('反例 b｜任务详情 API 返回 progress 数值 0–100，完成的任务=100，且与列表读口一致', async () => {
  const direct = await executePlan({
    text: '明天晚上复盘本周项目进度',
    operationId: 'dsb1-progress-detail-b1',
    taskStore: store,
    actor: ACTOR,
  });
  assert.equal(direct.ok, true, '前提：executePlan 应成功，实际=' + JSON.stringify(direct));

  const detail = await readDetail(direct.task.id);
  assert.equal(detail.response.status, 200, '详情 API 应返回 200');
  assert.equal(detail.body && detail.body.object, 'task', '详情 API 应返回 object=task 信封');
  assert.equal(
    Object.prototype.hasOwnProperty.call(detail.task, 'progress'),
    true,
    '详情 API 的 task 必须携带 progress 字段（即使为空也应显式给出）',
  );
  assert.equal(numericProgress(detail.task, '详情 API'), 100, '执行完成的整理任务详情 progress 应为 100');

  // 列表读口与详情共用 projectTask：同一任务进度必须一致（不出现两个读口各说各话）
  const list = await readList();
  assert.equal(list.response.status, 200, '列表 API 应返回 200');
  const item = list.items.find((task) => task.id === direct.task.id);
  assert.ok(item, '列表 API 应能读到同一任务，实际=' + JSON.stringify(list.items.map((t) => t.id)));
  assert.equal(numericProgress(item, '列表 API'), 100, '列表读口 progress 应与详情一致（100）');
});

test('反例 b-2｜执行中任务详情 API 返回 checkpoint 真实中间值：0 / 37.5 / 100 原样返回不夹值', async () => {
  const id = runningTaskAt('dsb1-progress-running-b2', 0);
  const atZero = await readDetail(id);
  assert.equal(atZero.response.status, 200);
  assert.equal(numericProgress(atZero.task, '执行中 0 进度'), 0, '0 是合法进度：详情必须返回 0，不得当作缺省丢掉');

  const leaseToken = store.tasks.get(id).leaseToken;
  assert.ok(leaseToken, '前提：执行中任务应持有租约');
  for (const progress of [37.5, 100]) {
    const saved = store.tasks.checkpoint({ taskId: id, leaseToken, data: { progress }, now: Date.now() });
    assert.equal(saved.ok, true, '前提：写 checkpoint 失败 progress=' + progress);
    const read = await readDetail(id);
    assert.equal(read.response.status, 200);
    assert.equal(numericProgress(read.task, '执行中 ' + progress + ' 进度'), progress, '执行中任务应返回真实中间进度 ' + progress);
  }
});

// ==================================================================================
// c) 无进度记录 → progress 为 null/缺省，不编造 0 或 100
// ==================================================================================
test('反例 c-1｜未开始任务与旧版成果任务：详情 progress 为空/缺省，不编造 0 或 100', async () => {
  // c1：刚建单、未开始执行（无 result / 无 checkpoint）
  const freshId = createTask('dsb1-progress-fresh-c1');
  const fresh = await readDetail(freshId);
  assert.equal(fresh.response.status, 200, '详情 API 应返回 200（缺进度不是 404）');
  emptyProgress(fresh.task, '未开始任务详情');

  // c2：旧版成果形状（succeeded 但 result 无 progress，模拟功能上线前写入的旧任务）
  const legacyId = legacySucceededWithoutProgress('dsb1-progress-legacy-c1');
  const legacy = await readDetail(legacyId);
  assert.equal(legacy.response.status, 200);
  assert.equal(legacy.task.status, 'succeeded', '前提：旧任务执行状态仍为 succeeded');
  emptyProgress(legacy.task, '旧版成果任务详情');
  assert.equal(projectTask(store.tasks.get(legacyId)).progress, null, '旧版成果投影 progress 应为 null（不按 succeeded 编造 100）');
});

test('反例 c-2｜失败任务与纯处置 done 任务：progress 仍为空，状态不冒充执行进度', async () => {
  // c3：失败且无成果 → 不得把失败态换算成 0 或 100
  const failedId = failedWithoutProgress('dsb1-progress-failed-c2');
  const failed = await readDetail(failedId);
  assert.equal(failed.response.status, 200);
  assert.equal(failed.task.status, 'failed', '前提：任务执行状态为 failed');
  emptyProgress(failed.task, '失败任务详情');

  // c4：只有处置状态 done（用户标记办完），无执行成果 → 处置状态不得冒充执行进度 100
  const doneId = createTask('dsb1-progress-done-c2');
  const updated = store.tasks.update(doneId, { disposition: 'done' });
  assert.equal(updated.ok, true, '前提：写处置状态失败 ' + JSON.stringify(updated));
  const done = await readDetail(doneId);
  assert.equal(done.response.status, 200);
  assert.equal(done.task.disposition, 'done', '前提：处置状态应为 done');
  emptyProgress(done.task, '纯处置 done 任务详情');
});

test('反例 c-3｜旧 JSON 后端记录缺 progress → 投影为空；非法读数不夹成 0/100', () => {
  // 旧 JSON 后端：result 只有序列化串、没有已解析对象；缺 progress 时不得编造
  assert.equal(projectTask({ result_json: JSON.stringify({ title: '旧版成果' }) }).progress, null, '旧 JSON 记录缺 progress 应投影为 null');
  assert.equal(projectTask({ status: 'succeeded' }).progress, null, 'succeeded 但无任何记录不得编造 100');
  assert.equal(projectTask({ status: 'failed', result: null, checkpoint: null }).progress, null, 'failed 且无记录不得编造 0');
  // 真实记录仍要如实透传（不因"空"口径把有效值也吞掉）
  assert.equal(projectTask({ result_json: JSON.stringify({ progress: 55 }) }).progress, 55, '旧 JSON 记录的合法 progress 应透传 55');
  // 非法读数 → null（不得夹成 0 或 100）
  for (const bad of [-1, 101, '50', null, NaN, Infinity]) {
    assert.equal(
      projectTask({ result: { progress: bad }, checkpoint: { progress: bad } }).progress,
      null,
      '异常读数不应被夹值：' + String(bad),
    );
  }
  // 0 是合法读数（执行中真实 0%），不得当成缺省
  assert.equal(projectTask({ status: 'running', checkpoint: { progress: 0 } }).progress, 0, '执行中 0% 应原样投影');
});

// ==================================================================================
// d) 两轴分离：整理完成 100% ≠ 用户办完；处置写只动处置轴
// ==================================================================================
test('反例 d｜整理完成=100% 与用户办完=处置状态两轴分离：POST complete 只写处置轴', async () => {
  const direct = await executePlan({
    text: '明天上午整理客户回访材料',
    operationId: 'dsb1-progress-disposition-d1',
    taskStore: store,
    actor: ACTOR,
  });
  assert.equal(direct.ok, true, '前提：executePlan 应成功，实际=' + JSON.stringify(direct));

  const before = await readDetail(direct.task.id);
  assert.equal(numericProgress(before.task, '处置前详情'), 100, '整理完成应先有执行进度 100');
  assert.ok(
    before.task.disposition === null || before.task.disposition === 'pending',
    '前提：新整理任务尚未处置，实际=' + JSON.stringify(before.task.disposition),
  );

  const complete = await detailRoute.POST(
    new Request('http://localhost/api/tomorrow/tasks/' + direct.task.id, {
      method: 'POST',
      headers: { ...sessionHeaders(), 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'complete' }),
    }),
    { params: Promise.resolve({ taskId: direct.task.id }) },
  );
  assert.equal(complete.status, 200, 'POST complete 应返回 200');
  const completedBody = await complete.json();
  assert.equal(completedBody.task.disposition, 'done', '用户办完应写入处置状态 done');
  assert.equal(numericProgress(completedBody.task, '办完后详情'), 100, '写处置轴不得覆盖/清空执行进度 100');

  // restore 同样只写处置轴：回到 pending，执行进度仍是 100
  const restored = await detailRoute.POST(
    new Request('http://localhost/api/tomorrow/tasks/' + direct.task.id, {
      method: 'POST',
      headers: { ...sessionHeaders(), 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'restore' }),
    }),
    { params: Promise.resolve({ taskId: direct.task.id }) },
  );
  assert.equal(restored.status, 200, 'POST restore 应返回 200');
  const restoredBody = await restored.json();
  assert.equal(restoredBody.task.disposition, 'pending', 'restore 应把处置状态还原为 pending');
  assert.equal(numericProgress(restoredBody.task, 'restore 后详情'), 100, 'restore 不得改动执行进度 100');
});
