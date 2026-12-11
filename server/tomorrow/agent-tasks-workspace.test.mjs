// 后台任务·独立运行工作区（E1 第 5 项，2026-12-11；对齐 Today `/tmp/task-agent-runs/<uuid>/work`）：
//   · 每次运行一个独立临时目录，产物落 work/，结束清理；
//   · 断线不丢：生命周期绑服务端 run（客户端断开/重连不影响，本进程在跑的目录不被清扫）；
//   · 并发不串：每次运行一个 uuid 目录，写入被限制在 work/ 内（../、绝对路径、符号链接穿透都拒绝）；
//   · 崩溃遗留：超过保留期的目录由懒清扫回收，过小的上限/坏配置显式回退。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  TASK_WORKSPACE_DIR_NAME, TASK_WORKSPACE_DEFAULT_MAX_BYTES,
  createTaskWorkspace, sweepTaskWorkspaces, taskWorkspaceRoot, taskWorkspaceLimits,
  normalizeRunId, normalizeWorkspacePath,
} from './agentTasks/workspace.js';
import { createAgentTaskStore } from './agentTasks/store.js';
import { createAgentTaskService } from './application/agentTasks.js';
import { createMessageStore } from './messageStore.js';
import { runAgentTask } from './agentTasks/executor.js';

const tmpRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'task-ws-'));
const envFor = (root, extra = {}) => ({ TOMORROW_AGENT_TASKS: '1', TOMORROW_TASK_WORKSPACE_DIR: root, ...extra });
const cleanupDir = (dir) => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 测试清理尽力而为 */ } };
const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const waitFor = async (fn, ms = 3000) => {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (fn()) return true;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return false;
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const open = (root, runId, extra = {}) => {
  const opened = createTaskWorkspace({ taskId: 'at-test', actor: 'owner-1', env: envFor(root), runId, ...extra });
  assert.equal(opened.ok, true, JSON.stringify(opened));
  return opened.workspace;
};
const setupService = ({ root, complete, tools, run = undefined }) => {
  const dir = tmpRoot();
  const store = createAgentTaskStore({ filePath: path.join(dir, 'agent-tasks.json') });
  const messages = createMessageStore({ filePath: path.join(dir, 'messages.json') });
  const svc = createAgentTaskService({ store, messages, env: envFor(root), executorDeps: { complete, tools }, ...(run ? { run } : {}) });
  return { dir, store, messages, svc };
};

test('工作区：目录对齐 Today（<root>/<runId>/work + run.json），元数据不落明文账号', () => {
  const root = tmpRoot();
  assert.equal(TASK_WORKSPACE_DIR_NAME, 'task-agent-runs');
  assert.equal(taskWorkspaceRoot({}), path.join(os.tmpdir(), TASK_WORKSPACE_DIR_NAME), '默认根目录 = os.tmpdir()/task-agent-runs');
  assert.equal(taskWorkspaceRoot({ TOMORROW_TASK_WORKSPACE_DIR: root }), root);
  const ws = open(root, 'run-a');
  assert.equal(ws.runId, 'run-a');
  assert.equal(ws.dir, path.join(root, 'run-a'));
  assert.equal(ws.workDir, path.join(root, 'run-a', 'work'));
  assert.ok(fs.statSync(ws.workDir).isDirectory());
  const meta = JSON.parse(fs.readFileSync(path.join(ws.dir, 'run.json'), 'utf8'));
  assert.equal(meta.version, 1);
  assert.equal(meta.taskId, 'at-test');
  assert.match(meta.startedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(meta.ownerHash.length, 16);
  assert.doesNotMatch(JSON.stringify(meta), /owner-1/, '账号只留哈希，不落明文');
  assert.equal(ws.cleanup().ok, true);
  assert.equal(fs.existsSync(ws.dir), false);
  cleanupDir(root);
});

test('工作区：写入/读回/清单/大小；..、绝对路径、保留名与符号链接穿透被拒', () => {
  const root = tmpRoot();
  const ws = open(root, 'run-b');
  const outside = tmpRoot();
  fs.symlinkSync(outside, path.join(ws.workDir, 'leak'), 'junction');
  assert.equal(ws.write('notes/a.txt', '你好').ok, true);
  assert.equal(ws.write('notes/a.txt', '你好世界').ok, true, '覆盖写按差值记账');
  assert.equal(ws.read('notes/a.txt').text, '你好世界');
  assert.deepEqual(ws.list().files.map((f) => f.path), ['notes/a.txt']);
  assert.equal(ws.list().files[0].bytes, Buffer.byteLength('你好世界'));
  assert.equal(ws.size().bytes, Buffer.byteLength('你好世界'));
  for (const bad of ['../x', '/abs', 'C:/x', 'C:\\x', 'a/../../b', 'a\u0000b', 'CON', '.hidden-segment/./x']) {
    assert.equal(ws.write(bad, 'x').ok, false, '应拒绝：' + JSON.stringify(bad));
  }
  const throughLink = ws.write('leak/x.txt', 'x');
  assert.equal(throughLink.ok, false);
  assert.equal(throughLink.code, 'workspace.symlink');
  assert.equal(ws.read('leak/x.txt').code, 'workspace.symlink');
  assert.equal(fs.existsSync(path.join(outside, 'x.txt')), false, '没有写到工作区外');
  assert.equal(ws.read('notes/none.txt').code, 'workspace.not_found');
  assert.equal(normalizeWorkspacePath('a\\b.txt'), 'a/b.txt');
  assert.equal(normalizeWorkspacePath('../a'), null);
  assert.equal(normalizeRunId('at-abcdef123456'), 'at-abcdef123456');
  assert.equal(normalizeRunId('../x'), null);
  assert.equal(normalizeRunId(''), null);
  ws.cleanup();
  cleanupDir(root);
  cleanupDir(outside);
});

test('工作区：大小上限/文件数上限显式失败，坏配置回退默认值', () => {
  const root = tmpRoot();
  const ws = open(root, 'run-cap', { maxBytes: 10, maxFiles: 2 });
  assert.equal(ws.write('a.txt', '12345').ok, true);
  assert.equal(ws.write('b.txt', '12345').ok, true);
  assert.equal(ws.write('c.txt', '1').code, 'workspace.too_large', '新文件超总上限');
  assert.equal(ws.write('a.txt', '123456').code, 'workspace.too_large', '覆盖变大超上限');
  assert.equal(ws.write('a.txt', '1234').ok, true, '覆盖变小可以');
  assert.equal(ws.write('b.txt', '1234567').code, 'workspace.too_large');
  assert.equal(ws.size().bytes, 9);
  ws.cleanup();

  const ws2 = open(root, 'run-files', { maxFiles: 1, maxBytes: 1024 });
  assert.equal(ws2.write('one.txt', 'x').ok, true);
  assert.equal(ws2.write('two.txt', 'x').code, 'workspace.too_many_files');
  ws2.cleanup();

  const limits = taskWorkspaceLimits({});
  assert.equal(limits.maxBytes, TASK_WORKSPACE_DEFAULT_MAX_BYTES);
  assert.equal(taskWorkspaceLimits({ TOMORROW_TASK_WORKSPACE_MAX_BYTES: '2048' }).maxBytes, 2048);
  assert.equal(taskWorkspaceLimits({ TOMORROW_TASK_WORKSPACE_MAX_BYTES: '0' }).maxBytes, TASK_WORKSPACE_DEFAULT_MAX_BYTES, '非法值回退');
  assert.equal(taskWorkspaceLimits({ TOMORROW_TASK_WORKSPACE_RETAIN_MS: 'abc' }).retainMs, 60 * 60 * 1000);
  cleanupDir(root);
});

test('工作区：关闭开关不建目录；清理幂等，清理后写入/读取显式失败', () => {
  const root = tmpRoot();
  const off = createTaskWorkspace({ taskId: 't', env: { TOMORROW_TASK_WORKSPACE: '0', TOMORROW_TASK_WORKSPACE_DIR: root } });
  assert.equal(off.ok, false);
  assert.equal(off.code, 'workspace.disabled');
  assert.deepEqual(fs.readdirSync(root), [], '关着时一个目录都不建');

  const ws = open(root, 'run-close');
  assert.equal(ws.write('x.txt', 'x').ok, true);
  const first = ws.cleanup();
  assert.equal(first.ok, true);
  assert.equal(first.removed, true);
  const second = ws.cleanup();
  assert.equal(second.ok, true);
  assert.equal(second.already, true);
  assert.equal(ws.write('x.txt', 'x').code, 'workspace.closed');
  assert.equal(ws.read('x.txt').code, 'workspace.closed');
  assert.equal(ws.list().code, 'workspace.closed');
  assert.deepEqual(ws.size(), { ok: true, bytes: 0, files: 0, closed: true });
  cleanupDir(root);
});

test('工作区：并发各自一个目录、同名文件互不串；同一运行重复打开被拒', () => {
  const root = tmpRoot();
  const a = open(root, 'run-a');
  const b = open(root, 'run-b');
  assert.notEqual(a.dir, b.dir);
  assert.equal(a.write('same.txt', 'A').ok, true);
  assert.equal(b.write('same.txt', 'B').ok, true);
  assert.equal(a.read('same.txt').text, 'A');
  assert.equal(b.read('same.txt').text, 'B');
  const busy = createTaskWorkspace({ taskId: 'at-test', env: envFor(root), runId: 'run-a' });
  assert.equal(busy.ok, false);
  assert.equal(busy.code, 'workspace.busy', '同 runId 正在用不许覆盖');
  a.cleanup();
  assert.equal(fs.existsSync(a.dir), false);
  assert.equal(b.read('same.txt').text, 'B', '清一个不影响另一个');
  b.cleanup();
  cleanupDir(root);
});

test('清扫：只删超过保留期的目录；active / keep / 非目录不动；run.json 坏了按 mtime 判', () => {
  const root = tmpRoot();
  const now = Date.now();
  const oldAt = new Date(now - 120000).toISOString();
  const mk = (id, startedAt) => {
    const dir = path.join(root, id);
    fs.mkdirSync(path.join(dir, 'work'), { recursive: true });
    if (startedAt) fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ version: 1, runId: id, startedAt }));
    return dir;
  };
  const stale = mk('stale', oldAt);
  const fresh = mk('fresh', new Date(now).toISOString());
  const kept = mk('kept', oldAt);
  const broken = mk('broken', null);
  fs.utimesSync(broken, new Date(now - 120000), new Date(now - 120000));
  fs.writeFileSync(path.join(root, 'loose.txt'), 'x');
  const live = createTaskWorkspace({ taskId: 'at-test', actor: 'o', env: envFor(root), runId: 'live', now: () => now - 120000 });
  assert.equal(live.ok, true);

  const swept = sweepTaskWorkspaces({ root, maxAgeMs: 60000, now, keep: ['kept'] });
  assert.equal(swept.ok, true);
  assert.equal(swept.failed, 0);
  assert.equal(fs.existsSync(stale), false, '过期删');
  assert.equal(fs.existsSync(broken), false, 'run.json 坏了按目录 mtime');
  assert.ok(fs.existsSync(fresh), '没过期不动');
  assert.ok(fs.existsSync(kept), 'keep 不动');
  assert.ok(fs.existsSync(live.workspace.dir), '本进程在跑的不动（断线不丢）');
  assert.equal(swept.removed, 2);
  live.workspace.cleanup();
  assert.equal(sweepTaskWorkspaces({ root: path.join(root, 'missing'), now }).removed, 0, '根目录不存在也算成功');
  cleanupDir(root);
});

test('工作区：第一次建目录顺带懒清扫崩溃遗留（10 分钟内不重复扫）', () => {
  const root = tmpRoot();
  const now = Date.now();
  const stale = path.join(root, 'old-run');
  fs.mkdirSync(path.join(stale, 'work'), { recursive: true });
  fs.writeFileSync(path.join(stale, 'run.json'), JSON.stringify({ version: 1, runId: 'old-run', startedAt: new Date(now - 3600000).toISOString() }));
  const ws = open(root, 'new-run');
  assert.equal(fs.existsSync(stale), false, '建新工作区时清掉过期遗留');
  assert.ok(fs.existsSync(ws.dir));
  const another = path.join(root, 'older-run');
  fs.mkdirSync(path.join(another, 'work'), { recursive: true });
  fs.writeFileSync(path.join(another, 'run.json'), JSON.stringify({ version: 1, runId: 'older-run', startedAt: new Date(now - 7200000).toISOString() }));
  open(root, 'new-run-2');
  assert.ok(fs.existsSync(another), '懒清扫节流：10 分钟内不重复扫');
  ws.cleanup();
  cleanupDir(root);
});

test('执行者：读网页与交卷产物落 work/（pages、result.json、report.md）；失败留 error.json', async () => {
  const root = tmpRoot();
  const ws = open(root, 'run-exec');
  const task = { taskId: 'at-exec', name: '查资料', kind: 'research', brief: '查 https://example.com/a' };
  const okComplete = async ({ messages }) => (messages.some((m) => m.role === 'tool')
    ? { content: '', toolCalls: [call('f', 'finish', { summary: '结论', report: '正文 [1]', sources: [{ title: 'T', url: 'https://example.com/a' }] })] }
    : { content: '先读原文', toolCalls: [call('w', 'web_fetch', { url: 'https://example.com/a' })] });
  const tools = { web_fetch: async () => ({ ok: true, url: 'https://example.com/a', title: 'T', text: '页面正文' }) };
  const out = await runAgentTask({ task, actor: 'owner-1', complete: okComplete, tools, workspace: ws });
  assert.equal(out.status, 'succeeded');
  const files = ws.list().files.map((f) => f.path).sort();
  assert.deepEqual(files, ['pages/01-example.com.txt', 'report.md', 'result.json']);
  assert.match(ws.read('pages/01-example.com.txt').text, /页面正文/);
  assert.equal(JSON.parse(ws.read('result.json').text).summary, '结论');
  assert.match(ws.read('report.md').text, /正文 \[1\]/);

  const ws2 = open(root, 'run-fail');
  const failed = await runAgentTask({ task: { ...task, taskId: 'at-fail' }, actor: 'owner-1', complete: async () => ({ ok: false, code: 'upstream_500', message: '模型炸了' }), tools, workspace: ws2 });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error.code, 'upstream_500');
  assert.equal(JSON.parse(ws2.read('error.json').text).code, 'upstream_500');
  ws.cleanup();
  ws2.cleanup();
  cleanupDir(root);
});

test('服务：任务跑完工作区必清（成功）；建不了工作区也不挡任务（fail-open）', async () => {
  const root = tmpRoot();
  let seen = null;
  const tools = { web_search: async (_args, ctx) => { seen = ctx.workspace; assert.ok(seen, '工具拿到本次运行的工作区'); seen.write('probe.txt', 'mid-run'); return { ok: true, sources: [{ title: 'T', url: 'https://example.com/x' }] }; } };
  const complete = async ({ messages }) => (messages.some((m) => m.role === 'tool')
    ? { content: '', toolCalls: [call('f', 'finish', { summary: 's', report: 'r', sources: [{ url: 'https://example.com/x' }] })] }
    : { content: '', toolCalls: [call('w', 'web_search', { query: 'x' })] });
  const { svc, store, dir } = setupService({ root, complete, tools });
  const r = svc.create({ actor: 'owner-1', name: '调研', brief: '查一下公开资料' });
  await r.job;
  assert.equal(store.get({ actor: 'owner-1', taskId: r.task.taskId }).task.status, 'succeeded');
  assert.ok(seen, '运行中确实建了工作区');
  assert.equal(fs.existsSync(seen.dir), false, '结束后清理');

  // 工作区建不出来（根路径是个文件）：任务照常跑、照常交卷
  const blocked = tmpRoot();
  const asFile = path.join(blocked, 'not-a-dir');
  fs.writeFileSync(asFile, 'x');
  let ran = false;
  const { svc: svc2, store: store2, dir: dir2 } = setupService({
    root: asFile,
    complete: async () => { ran = true; return { content: '', toolCalls: [call('f', 'finish', { summary: 's', report: 'r', sources: [] })] }; },
    tools: {},
  });
  const r2 = svc2.create({ actor: 'owner-1', name: '仍然要跑', brief: '说明说明' });
  await r2.job;
  assert.equal(ran, true, '没有工作区也照常执行');
  assert.equal(store2.get({ actor: 'owner-1', taskId: r2.task.taskId }).task.status, 'succeeded');
  cleanupDir(root);
  cleanupDir(dir);
  cleanupDir(dir2);
  cleanupDir(blocked);
});

test('服务：失败/异常/停下来等他回答，工作区都清理（断线也不留垃圾）', async () => {
  const root = tmpRoot();
  // a) 执行者抛错 → job_error
  const thrown = setupService({ root, complete: async () => { throw new Error('boom'); }, tools: {} });
  const a = thrown.svc.create({ actor: 'owner-1', name: '抛错', brief: '说明说明' });
  await a.job;
  assert.equal(thrown.store.get({ actor: 'owner-1', taskId: a.task.taskId }).task.status, 'failed');
  // b) 停下来等他回答（pending_user_answer）→ 本次 run 结束就清
  const asking = setupService({ root, complete: async () => ({ content: '', toolCalls: [call('q', 'ask_user', { question: '预算多少？' })] }), tools: {} });
  const b = asking.svc.create({ actor: 'owner-1', name: '要问', brief: '说明说明' });
  await b.job;
  assert.equal(asking.store.get({ actor: 'owner-1', taskId: b.task.taskId }).task.status, 'pending_user_answer');
  await sleep(20);
  const leftovers = fs.existsSync(root) ? fs.readdirSync(root) : [];
  assert.deepEqual(leftovers, [], '三种收尾都不留工作区目录');
  cleanupDir(root);
  cleanupDir(thrown.dir);
  cleanupDir(asking.dir);
});

test('服务：断线不丢——运行中换一个服务实例（重连）仍能看到在跑，跑完结果照常回报', async () => {
  const root = tmpRoot();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let released = false;
  let entered = false;
  const tools = { web_search: async () => { entered = true; await gate; return { ok: true, sources: [{ title: 'T', url: 'https://example.com/r' }] }; } };
  const complete = async ({ messages }) => (messages.some((m) => m.role === 'tool')
    ? { content: '', toolCalls: [call('f', 'finish', { summary: 's', report: 'r', sources: [{ url: 'https://example.com/r' }] })] }
    : { content: '', toolCalls: [call('w', 'web_search', { query: 'x' })] });
  const first = setupService({ root, complete, tools });
  const r = first.svc.create({ actor: 'owner-1', name: '长任务', brief: '说明说明' });
  try {
    assert.equal(await waitFor(() => entered), true, '任务已经开始跑');
    // 模拟客户端断开后重连：另一个服务实例（同一份存储/消息）读到的仍是在跑，不是丢/不是中断
    const second = createAgentTaskService({ store: first.store, messages: first.messages, env: envFor(root), executorDeps: { complete, tools } });
    const list = second.list({ actor: 'owner-1' });
    assert.equal(list.ok, true);
    assert.equal(list.items.find((t) => t.taskId === r.task.taskId).status, 'running');
    const workDirs = fs.readdirSync(root);
    assert.equal(workDirs.length, 1, '运行中工作区还在');
    released = true;
    release();
    await r.job;
    assert.equal(first.store.get({ actor: 'owner-1', taskId: r.task.taskId }).task.status, 'succeeded');
    const delivered = first.messages.list({ actor: 'owner-1' }).items;
    assert.ok(delivered.some((m) => /后台任务「长任务」做完了/.test(m.text)), '结果照常回到对话（断线不丢）');
    assert.deepEqual(fs.readdirSync(root), [], '跑完清理');
  } finally {
    if (!released) { released = true; release(); }
    await r.job.catch(() => {});
    cleanupDir(root);
    cleanupDir(first.dir);
  }
});

test('服务：两个任务并发各自独立工作区、互不串；都跑完都清', async () => {
  const root = tmpRoot();
  const seen = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const tools = {
    web_search: async (_args, ctx) => {
      seen.push({ runId: ctx.workspace.runId, dir: ctx.workspace.dir });
      ctx.workspace.write('probe.txt', ctx.workspace.runId);
      await gate;
      return { ok: true, sources: [{ title: 'T', url: 'https://example.com/c' }] };
    },
  };
  const complete = async ({ messages }) => (messages.some((m) => m.role === 'tool')
    ? { content: '', toolCalls: [call('f', 'finish', { summary: 's', report: 'r', sources: [{ url: 'https://example.com/c' }] })] }
    : { content: '', toolCalls: [call('w', 'web_search', { query: 'x' })] });
  const { svc, store, dir } = setupService({ root, complete, tools });
  const a = svc.create({ actor: 'owner-1', name: '并行一', brief: '说明说明一' });
  const b = svc.create({ actor: 'owner-1', name: '并行二', brief: '说明说明二' });
  let released = false;
  try {
    assert.equal(await waitFor(() => seen.length >= 2), true, '两个任务真的并发在跑');
    assert.equal(new Set(seen.map((s) => s.dir)).size, 2, '各一个目录');
    assert.equal(new Set(seen.map((s) => s.runId)).size, 2);
    for (const item of seen) {
      assert.equal(fs.readFileSync(path.join(item.dir, 'work', 'probe.txt'), 'utf8'), item.runId, '各写各的');
    }
  } finally {
    if (!released) { released = true; release(); }
    await Promise.all([a.job.catch(() => {}), b.job.catch(() => {})]);
  }
  assert.equal(store.get({ actor: 'owner-1', taskId: a.task.taskId }).task.status, 'succeeded');
  assert.equal(store.get({ actor: 'owner-1', taskId: b.task.taskId }).task.status, 'succeeded');
  assert.deepEqual(fs.readdirSync(root), [], '两个都清干净');
  cleanupDir(root);
  cleanupDir(dir);
});
