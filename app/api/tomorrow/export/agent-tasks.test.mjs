// app/api/tomorrow/export/agent-tasks.test.mjs —— 任务 #14③ 验收：导出接口包含「后台任务」域
//
// 合同（本文件逐条断言，与既有 route.test.mjs 的四块合同并列）：
//   ① 只本人：agentTasks 只含会话 actor 自己的后台任务（他人任务 id/名称/说明一个都不出现）；
//   ② 内容完整：列表/状态（queued/running/succeeded…）/过程步骤/结果（summary/report/sources）/用量都导出；
//   ③ 脱敏：投影去掉 actor、内部投递标记 delivered、内部会话 id conversationId；
//   ④ 只读：导出前后 agent-tasks.json 逐字节不变（无陈旧在跑任务时，读口不触发断点兜底 sweep 的写）；
//   ⑤ 计数/来源自洽：counts.agentTasks === agentTasks.length，sources/notice 明示后台任务。
//
// 运行（仓库根）：node --test app/api/tomorrow/export/agent-tasks.test.mjs
// 本文件不登记进 scripts/p5-manifest.json（p5 清单冻结、测试内容有哈希完整性门），直接 node --test 可复跑。
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-export-agent-tasks-'));
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: path.join(data, 'store'),
  LEGACY_STORE_DIR: path.join(data, 'legacy'),
  P5_STORE_PATH: path.join(data, 'p5.sqlite'),
  TOMORROW_AUTHN_DB: path.join(data, 'authn.sqlite'),
  TOMORROW_MEMORY_PATH: path.join(data, 'memory.json'),
  TOMORROW_STATE_PATH: path.join(data, 'state.json'),
  TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK: '1',
  TOMORROW_AUTHN_ENABLED: '0',
  TOMORROW_DEMO_ACTOR: 'export-agent-task-owner',
  TOMORROW_BUSINESS_TZ: 'Asia/Shanghai',
  P5_SESSION_SECRET: 'export-agent-task-route-test-only-secret',
  RATE_LIMIT_MAX: '1000',
  SCHEDULER_ENABLED: '0',
  REAL_MODEL_ENABLED: '0',
});
fs.mkdirSync(process.env.STORE_DATA_DIR, { recursive: true });
fs.mkdirSync(process.env.LEGACY_STORE_DIR, { recursive: true });
if (process.cwd() !== ROOT) process.chdir(ROOT); // 存储/迁移路径按仓库根解析

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'next/server') return next('next/server.js', context);
    if (specifier.startsWith('@/')) {
      const base = path.join(ROOT, specifier.slice(2));
      const filename = [base, base + '.js', path.join(base, 'index.js')].find((file) => fs.existsSync(file));
      if (filename) return { url: pathToFileURL(filename).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
test.after(() => {
  hooks.deregister();
  try { globalThis.__todaySqlite?.close?.(); } catch (_) { /* ignore */ }
  fs.rmSync(data, { recursive: true, force: true });
});

// 迁移触发：先拿 sqlite 句柄建表，再取路由（与既有 route.test.mjs 同口径）
const { ensureSqlite } = await import('../../../../server/store/sqlite.js');
ensureSqlite();
const { createAgentTaskStore } = await import('@/server/tomorrow/agentTasks/store.js');
const { issueSession } = await import('@/server/p5/auth.js');
const exportRoute = await import('./route.js');

const OWNER = process.env.TOMORROW_DEMO_ACTOR;
const OTHER = 'export-agent-task-other';
const TASKS_FILE = path.join(process.env.STORE_DATA_DIR, 'agent-tasks.json');

function get(headers = {}) {
  return exportRoute.GET(new Request('http://127.0.0.1:3912/api/tomorrow/export', { headers }));
}
async function readBody(response) {
  const raw = await response.text();
  return { raw, json: JSON.parse(raw) };
}

// 种子：本人两个（一个已完成带结果，一个排队中）+ 他人一个
const store = createAgentTaskStore();
const done = store.create({ actor: OWNER, name: '本人后台任务：查门票', kind: 'research', brief: '查杭州西湖博物馆门票' }).task;
assert.equal(store.transition({ actor: OWNER, taskId: done.taskId, to: 'running' }).ok, true);
assert.equal(store.transition({
  actor: OWNER, taskId: done.taskId, to: 'succeeded',
  patch: {
    result: { summary: '门票免费，周一闭馆', report: '门票免费[1]，周一闭馆[1]。', sources: [{ title: '官网', url: 'https://museum.example/ticket' }] },
    usage: { calls: 2, tokens: 321 },
  },
}).ok, true);
const queued = store.create({ actor: OWNER, name: '本人后台任务：整理行程', kind: 'generic', brief: '把周末行程整理成一页' }).task;
const foreign = store.create({ actor: OTHER, name: '他人后台任务', kind: 'generic', brief: '他人账号的秘密说明' }).task;

test('EXPORT-1 未登录 401，且不触达后台任务数据', async () => {
  const response = await get();
  assert.equal(response.status, 401);
  const raw = await response.text();
  assert.equal(raw.includes('本人后台任务'), false);
});

test('EXPORT-2 后台任务块只含本人、内容完整、脱敏、只读、计数自洽', async () => {
  const beforeBytes = fs.readFileSync(TASKS_FILE);
  const response = await get({ 'x-p5-session': issueSession(OWNER) });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') || '', /^application\/json/);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');

  const { json, raw } = await readBody(response);
  assert.equal(json.object, 'owner-data-export');
  assert.equal(json.ownerId, OWNER);
  assert.equal(json.scope, 'self');
  // 增量块：既有四块与版本不变（旧消费端不受影响），新增 agentTasks
  assert.equal(json.schemaVersion, 'owner-data-export/1');
  for (const key of ['memory', 'tasks', 'preferences', 'cards']) assert.ok(key in json, '缺少既有导出块：' + key);
  assert.ok(Array.isArray(json.agentTasks), '缺少后台任务块（应为数组）');
  assert.equal(json.counts.agentTasks, json.agentTasks.length, 'counts.agentTasks 必须与数组长度一致');
  assert.equal(json.agentTasks.length, 2);
  assert.match(json.notice, /后台任务/, 'notice 必须明示后台任务也在导出范围');
  assert.match(String(json.sources.agentTasks || ''), /agent-tasks\.json/, 'sources 必须写明后台任务数据来源');

  const ids = json.agentTasks.map((t) => t.taskId);
  assert.ok(ids.includes(done.taskId), '本人的已完成任务必须导出');
  assert.ok(ids.includes(queued.taskId), '本人的排队中任务必须导出');
  assert.ok(!ids.includes(foreign.taskId), '他人任务不得导出');
  assert.ok(!raw.includes('他人后台任务'), '后台任务块泄露了他人任务名');
  assert.ok(!raw.includes('他人账号的秘密说明'), '后台任务块泄露了他人任务说明');
  assert.ok(!raw.includes(OTHER), '后台任务块泄露了他人账号 id');

  const succeeded = json.agentTasks.find((t) => t.taskId === done.taskId);
  assert.equal(succeeded.name, '本人后台任务：查门票');
  assert.equal(succeeded.kind, 'research');
  assert.equal(succeeded.status, 'succeeded');
  assert.equal(succeeded.brief, '查杭州西湖博物馆门票');
  assert.equal(succeeded.result.summary, '门票免费，周一闭馆');
  assert.equal(succeeded.result.report, '门票免费[1]，周一闭馆[1]。');
  assert.deepEqual(succeeded.result.sources, [{ title: '官网', url: 'https://museum.example/ticket' }]);
  assert.deepEqual(succeeded.usage, { calls: 2, tokens: 321 });
  assert.ok(Number.isFinite(Date.parse(succeeded.createdAt)));
  assert.ok(Number.isFinite(Date.parse(succeeded.finishedAt)));
  assert.ok(Array.isArray(succeeded.steps));

  const waiting = json.agentTasks.find((t) => t.taskId === queued.taskId);
  assert.equal(waiting.status, 'queued');
  assert.equal(waiting.result, null);
  assert.equal(waiting.finishedAt, null);

  // 脱敏：不带账号字段、内部投递标记、内部会话 id
  for (const task of json.agentTasks) {
    assert.equal('actor' in task, false, '导出不得带账号字段');
    assert.equal('delivered' in task, false, '导出不得带内部投递标记');
    assert.equal('conversationId' in task, false, '导出不得带内部会话 id');
  }

  // 只读：导出前后 agent-tasks.json 逐字节不变（无陈旧在跑任务，不触发断点兜底 sweep 的写）
  assert.deepEqual(fs.readFileSync(TASKS_FILE), beforeBytes, '导出不得写 agent-tasks.json');
});

test('EXPORT-3 后台任务开关关着也照常导出历史后台任务（数据可携带不依赖功能开关）', async () => {
  const previous = process.env.TOMORROW_AGENT_TASKS;
  delete process.env.TOMORROW_AGENT_TASKS;
  try {
    const response = await get({ 'x-p5-session': issueSession(OWNER) });
    assert.equal(response.status, 200);
    const { json } = await readBody(response);
    assert.equal(json.agentTasks.length, 2, '开关关着（不再新建）不影响导出已经存在的后台任务');
    assert.ok(json.agentTasks.some((t) => t.taskId === done.taskId));
  } finally {
    if (previous === undefined) delete process.env.TOMORROW_AGENT_TASKS;
    else process.env.TOMORROW_AGENT_TASKS = previous;
  }
});
