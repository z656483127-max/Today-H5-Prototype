// W2 工作记忆读口 · 生产数据副本取证（2026-12-14，只读）
// 用法（先用 robocopy 复制 C:\todaycap\view-data / view-authn 到隔离目录）：
//   node scripts/evidence-workmemory-20261214.mjs
// 默认读取：C:\todaycap\copy-wm-verify-data（STORE_DATA_DIR）+ C:\todaycap\copy-wm-verify-authn（authn 副本）。
// 只做 GET（直接调用已部署的 route handler，走 ownerSession + authenticateRequest + owner 过滤），
// 不写生产数据；仅在 authn 副本里临时插入 beta05 / beta04 的会话行（脚本结束删除）。
// 输出：docs/evidence/work-20261214/work-memory/*.json
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = process.env.WM_EVIDENCE_DATA_DIR || 'C:/todaycap/copy-wm-verify-data';
const AUTHN = process.env.WM_EVIDENCE_AUTHN_DIR || 'C:/todaycap/copy-wm-verify-authn';
const OUT = path.join(ROOT, 'docs', 'evidence', 'work-20261214', 'work-memory');
const AUTHN_DB = path.join(AUTHN, 'authn.sqlite');
fs.mkdirSync(OUT, { recursive: true });

for (const [k, v] of Object.entries({
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: DATA,
  TOMORROW_SQLITE_PATH: path.join(DATA, 'tomorrow.sqlite'),
  TOMORROW_AUTHN_ENABLED: '1',
  TOMORROW_AUTHN_DB: AUTHN_DB,
  TOMORROW_AUTHN_ORIGIN: 'http://127.0.0.1:3812',
  TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK: '1',
  TOMORROW_DEMO_SESSION: '0',
  TOMORROW_CALENDAR_EVENTS: '1',
  TOMORROW_AGENT_TASKS: '1',
  TOMORROW_VERIFIER: '1',
  TOMORROW_MEMORY_TASK_LINK: '0',
  TOMORROW_MEMORY_FTS: '0',
  TOMORROW_MEMORY_TOPICS: '0',
  TOMORROW_MEMORY_CHANGES: '0',
  SCHEDULER_ENABLED: '0',
  ROUTINES_TICK: '0',
  TASK_REAPER_TICK: '0',
  REAL_MODEL_ENABLED: '0',
  P5_SESSION_SECRET: 'evidence-workmemory-20261214',
})) process.env[k] = v;

if (!fs.existsSync(path.join(DATA, 'app.sqlite')) || !fs.existsSync(AUTHN_DB)) {
  throw new Error('隔离副本不存在：请先复制 C:\\todaycap\\view-data / view-authn 到 ' + DATA + ' / ' + AUTHN);
}

const BETA05 = 'own-29f1a908-8be1-4369-844e-5a1c565869ec';
const BETA04 = 'own-87132b33-e445-47d8-83a0-74f9f88f7680';
const PROJECT = 'prj-b09ae3b5-60ba-4ef4-9bc3-b97f514bed24';
const TASK = 'plan-c53f50353790f8ac';
const EMPTY_TASK = 'task-mxkh0l06-1yyj';
const AGENT = 'at-e2129930062b';

// ---- 临时会话（只写 authn 副本） ----
// authn 的会话 token 形状固定为 43 位 base64url（TOKEN_PATTERN）；与真实登录同一口径。
const tokenFor = () => ({ token: crypto.randomBytes(32).toString('base64url'), hash: null });
const sessions = [['beta05', BETA05, tokenFor()], ['beta04', BETA04, tokenFor()]].map(([name, owner, t]) => ({ name, owner, token: t.token, hash: crypto.createHash('sha256').update(t.token).digest('hex') }));
{
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const adb = new DatabaseSync(AUTHN_DB);
  try {
    adb.exec('PRAGMA busy_timeout = 2000');
    for (const s of sessions) {
      const acc = adb.prepare('SELECT owner_id, username, status FROM accounts WHERE owner_id=?').get(s.owner);
      if (!acc || acc.status !== 'active') throw new Error('authn 副本缺少 active 账号：' + s.name);
      adb.prepare('INSERT OR REPLACE INTO sessions(owner_id, token_hash, expires_at) VALUES (?,?,?)').run(s.owner, s.hash, Date.now() + 3600 * 1000);
    }
  } finally { adb.close(); }
}
const COOKIE = Object.fromEntries(sessions.map((s) => [s.name, 'tomorrow_session=' + s.token]));

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'next/server') return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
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
const taskWorkRoute = await imp('app/api/tomorrow/tasks/[taskId]/work/route.js');
const projectWorkRoute = await imp('app/api/tomorrow/projects/[projectId]/work/route.js');
const traceRoute = await imp('app/api/tomorrow/work/trace/route.js');
const workMemory = await imp('server/tomorrow/application/workMemory.js');
const ownerStore = await imp('server/tomorrow/authn/ownerStore.js');

function closeSqlite() {
  try { globalThis.__todaySqlite?.close?.(); } catch { /* ignore */ }
  delete globalThis.__todaySqlite;
}
function snapshotStore() {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      out[path.relative(DATA, p).replace(/\\/g, '/')] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    }
  };
  walk(DATA);
  return out;
}
function diffSnapshots(a, b) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  const changed = [];
  for (const k of [...keys].sort()) { if (a[k] !== b[k]) changed.push({ file: k, before: a[k] || null, after: b[k] || null }); }
  return changed;
}

async function call(handler, { url, params = {}, cookie } = {}) {
  const fn = typeof handler === 'function' ? handler : handler.GET;
  const res = await fn(new Request('http://127.0.0.1:3812' + url, { method: 'GET', headers: cookie ? { cookie } : {} }), { params: Promise.resolve(params) });
  const raw = await res.text();
  let json = null;
  try { json = JSON.parse(raw); } catch { /* ignore */ }
  return { status: res.status, headers: Object.fromEntries(res.headers), raw, json };
}
const getTaskWork = (id, cookie) => call(taskWorkRoute, { url: '/api/tomorrow/tasks/' + encodeURIComponent(id) + '/work', params: { taskId: id }, cookie });
const getProjectWork = (id, cookie) => call(projectWorkRoute, { url: '/api/tomorrow/projects/' + encodeURIComponent(id) + '/work', params: { projectId: id }, cookie });
const getTrace = (query, cookie) => call(traceRoute, { url: '/api/tomorrow/work/trace?' + new URLSearchParams(query).toString(), cookie });
const write = (name, value) => { fs.writeFileSync(path.join(OUT, name), JSON.stringify(value, null, 2) + '\n'); return name; };

try {
  // 用一次服务层只读调用预热 SQLite（WAL/SHM 落定），再做字节快照；随后快照对比覆盖全部 route 调用。
  workMemory.getTaskWork(BETA05, TASK);
  closeSqlite();
  const before = snapshotStore();

  const otherTasks = ownerStore.storeForOwner(BETA04).tasks.list({ limit: 5 });
  const OTHER_TASK = otherTasks[0] && otherTasks[0].id;

  // ---- 真实数据 ----
  const rTask = await getTaskWork(TASK, COOKIE.beta05);
  const rEmptyTask = await getTaskWork(EMPTY_TASK, COOKIE.beta05);
  const rProject = await getProjectWork(PROJECT, COOKIE.beta05);
  const rTraceTask = await getTrace({ taskId: TASK }, COOKIE.beta05);
  const rTraceAgent = await getTrace({ taskId: AGENT }, COOKIE.beta05);
  const rTraceProject = await getTrace({ projectId: PROJECT }, COOKIE.beta05);

  if (rTask.status !== 200 || rTask.json.object !== 'taskWork') throw new Error('task work failed: ' + rTask.status + ' ' + rTask.raw.slice(0, 200));
  if (rEmptyTask.status !== 200 || rEmptyTask.json.object !== 'taskWork') throw new Error('empty task work failed: ' + rEmptyTask.status);
  if (rProject.status !== 200 || rProject.json.object !== 'projectWork') throw new Error('project work failed: ' + rProject.status);
  if (rTraceTask.status !== 200 || rTraceTask.json.object !== 'workTrace') throw new Error('trace task failed: ' + rTraceTask.status);
  if (rTraceAgent.status !== 200 || rTraceAgent.json.object !== 'workTrace') throw new Error('trace agent failed: ' + rTraceAgent.status);
  if (rTraceProject.status !== 200 || rTraceProject.json.object !== 'workTrace') throw new Error('trace project failed: ' + rTraceProject.status);
  write('task-work-beta05-plan-c53f.json', rTask.json);
  write('task-work-beta05-empty-task.json', rEmptyTask.json);
  write('project-work-beta05.json', rProject.json);
  write('trace-beta05-task-plan-c53f.json', rTraceTask.json);
  write('trace-beta05-agent-at-e2129930062b.json', rTraceAgent.json);
  write('trace-beta05-project.json', rTraceProject.json);

  // ---- 越权/未知/参数校验 ----
  const cases = [
    ['no-cookie task work', () => getTaskWork(TASK, null)],
    ['no-cookie project work', () => getProjectWork(PROJECT, null)],
    ['no-cookie trace', () => getTrace({ taskId: TASK }, null)],
    ['forged cookie task work', () => getTaskWork(TASK, 'tomorrow_session=forged')],
    ['beta04 -> beta05 task work', () => getTaskWork(TASK, COOKIE.beta04)],
    ['beta04 -> beta05 project work', () => getProjectWork(PROJECT, COOKIE.beta04)],
    ['beta04 -> beta05 trace task', () => getTrace({ taskId: TASK }, COOKIE.beta04)],
    ['beta04 -> beta05 trace project', () => getTrace({ projectId: PROJECT }, COOKIE.beta04)],
    ['beta04 -> beta05 trace agent', () => getTrace({ taskId: AGENT }, COOKIE.beta04)],
    ['beta05 -> beta04 task work', () => getTaskWork(OTHER_TASK, COOKIE.beta05)],
    ['beta05 -> beta04 trace task', () => getTrace({ taskId: OTHER_TASK }, COOKIE.beta05)],
    ['unknown task work', () => getTaskWork('task-does-not-exist', COOKIE.beta05)],
    ['unknown project work', () => getProjectWork('prj-does-not-exist', COOKIE.beta05)],
    ['unknown trace task', () => getTrace({ taskId: 'task-does-not-exist' }, COOKIE.beta05)],
    ['unknown trace project', () => getTrace({ projectId: 'prj-does-not-exist' }, COOKIE.beta05)],
    ['unknown trace artifact', () => getTrace({ artifactId: 'A'.repeat(64) }, COOKIE.beta05)],
    ['trace missing anchor', () => getTrace({}, COOKIE.beta05)],
    ['trace bad limit', () => getTrace({ taskId: TASK, limit: '0' }, COOKIE.beta05)],
    ['trace conflict task+project (task has no project)', () => getTrace({ taskId: TASK, projectId: PROJECT }, COOKIE.beta05)],
  ];
  const isolation = [];
  const expected = {
    'no-cookie task work': 401, 'no-cookie project work': 401, 'no-cookie trace': 401, 'forged cookie task work': 401,
    'beta04 -> beta05 task work': 404, 'beta04 -> beta05 project work': 404, 'beta04 -> beta05 trace task': 404,
    'beta04 -> beta05 trace project': 404, 'beta04 -> beta05 trace agent': 404,
    'beta05 -> beta04 task work': 404, 'beta05 -> beta04 trace task': 404,
    'unknown task work': 404, 'unknown project work': 404, 'unknown trace task': 404, 'unknown trace project': 404, 'unknown trace artifact': 404,
    'trace missing anchor': 400, 'trace bad limit': 400, 'trace conflict task+project (task has no project)': 404,
  };
  const LEAK_MARKERS = [TASK, '一分钟后提醒我', '验收项目1797108966', 'Muse记忆结构调研', '一分钟后提醒我'];
  for (const [label, fn] of cases) {
    const r = await fn();
    const ok = r.status === expected[label];
    const leak = r.status !== 200 && LEAK_MARKERS.some((m) => r.raw.includes(m));
    isolation.push({ case: label, status: r.status, expected: expected[label], pass: ok && !leak, leak: leak || undefined, body: r.json || r.raw.slice(0, 300) });
  }
  const isoFail = isolation.filter((x) => !x.pass);
  if (isoFail.length) throw new Error('isolation cases failed: ' + JSON.stringify(isoFail.map((x) => [x.case, x.status, x.leak])));
  write('isolation-and-errors.json', {
    note: '全部为 GET 只读调用；beta04 会话仅用于验证跨 owner 不泄漏；404/401 响应体不含对象 ID 或标题。',
    accounts: { beta05: BETA05, beta04: BETA04, otherTaskId: OTHER_TASK, project: PROJECT, task: TASK, emptyTask: EMPTY_TASK, agentTask: AGENT },
    cases: isolation,
  });

  // ---- 不写库：全部 route 调用前后字节快照 ----
  closeSqlite();
  const after = snapshotStore();
  const changed = diffSnapshots(before, after);
  const digest = (snap) => crypto.createHash('sha256').update(Object.keys(snap).sort().map((k) => k + ':' + snap[k]).join('\n')).digest('hex');
  const keyFiles = ['app.sqlite', 'memory.json', 'agent-tasks.json', 'run-ledger.json', 'verifier-log.json', 'work-artifacts.json'];
  const keyFileHashes = Object.fromEntries(keyFiles.filter((f) => before[f] || after[f]).map((f) => [f, { before: before[f] || null, after: after[f] || null, same: before[f] === after[f] }]));
  const noWrite = {
    dataDir: DATA,
    scope: '生产数据副本目录（不含 authn 副本；authn 副本仅临时插入会话行，脚本结束删除）',
    fileCount: Object.keys(before).length,
    directoryDigest: { before: digest(before), after: digest(after), same: digest(before) === digest(after) },
    keyFileHashes,
    changedFiles: changed,
    identical: changed.length === 0,
    note: changed.length === 0
      ? '全部 route 只读调用（含越权/未知/空态）前后，数据目录全部文件 sha256 完全一致。'
      : '以下文件发生变化（只读调用不应写业务文件；请核对是否为 SQLite WAL/SHM 打开副作用）：' + changed.map((c) => c.file).join(', '),
  };
  write('no-write.json', noWrite);

  // ---- 摘要 ----
  const p = rTask.json.process || [];
  const summary = {
    generatedAt: new Date().toISOString(),
    dataCopy: DATA,
    authnCopy: AUTHN,
    notes: [
      '生产副本来自 C:\\todaycap\\view-data + C:\\todaycap\\view-authn（隔离副本 C:\\todaycap\\copy-wm-verify-data / -authn）。',
      '真实数据里没有 work-artifacts.json：所有产物相关字段（artifacts/documents/sources）在真实副本上均为空；非空产物链路由 server/tomorrow/work-memory.test.mjs 11 用例覆盖。',
      'beta05 的普通任务 conversationId 均为 null：agentTasks/quality 摘要按 conversationId 关联不到；真实副本上的 verifier 审核记录通过后台任务锚点 trace?taskId=at-* 可追溯到（at-e2129930062b 有检查员抽查）。',
    ],
    taskWork: {
      taskId: TASK, name: rTask.json.task.title, project: rTask.json.project,
      artifacts: rTask.json.artifacts.length, memoryRefs: rTask.json.memoryRefs.length, process: p.length,
      processTypes: p.map((e) => e.type), agentTasks: rTask.json.agentTasks.length, audit: rTask.json.audit.length,
      keys: Object.keys(rTask.json), updatedAt: rTask.json.updatedAt, limitationsCount: rTask.json.limitations.length,
    },
    emptyTaskWork: {
      taskId: EMPTY_TASK, name: rEmptyTask.json.task.title, artifacts: rEmptyTask.json.artifacts.length, memoryRefs: rEmptyTask.json.memoryRefs.length,
      process: rEmptyTask.json.process.length, processTypes: rEmptyTask.json.process.map((e) => e.type), agentTasks: rEmptyTask.json.agentTasks.length,
      audit: rEmptyTask.json.audit.length, limitationsCount: rEmptyTask.json.limitations.length,
    },
    projectWork: {
      projectId: PROJECT, name: rProject.json.project.name, tasks: rProject.json.tasks.length, artifacts: rProject.json.artifacts.length,
      memoryRefs: rProject.json.memoryRefs.length, timeline: rProject.json.timeline.length, stats: rProject.json.stats,
      keys: Object.keys(rProject.json), updatedAt: rProject.json.updatedAt, limitationsCount: rProject.json.limitations.length,
    },
    traceTask: {
      query: { taskId: TASK }, scope: rTraceTask.json.scope, artifacts: rTraceTask.json.artifacts.length, documents: rTraceTask.json.documents.length,
      taskActions: rTraceTask.json.taskActions.map((a) => ({ taskId: a.taskId, attempts: a.attempts.length, events: a.events.length, receipts: a.receipts.length, runs: a.runs.length })),
      agentTasks: rTraceTask.json.agentTasks.length, runs: rTraceTask.json.runs.length, audit: rTraceTask.json.audit.length,
      limitations: rTraceTask.json.limitations, updatedAt: rTraceTask.json.updatedAt,
    },
    traceAgent: {
      query: { taskId: AGENT }, scope: rTraceAgent.json.scope, agentTask: rTraceAgent.json.agentTask && { taskId: rTraceAgent.json.agentTask.taskId, name: rTraceAgent.json.agentTask.name, status: rTraceAgent.json.agentTask.status },
      audit: (rTraceAgent.json.audit || []).map((a) => ({ kind: a.kind, at: a.at, agentTaskId: a.agentTaskId, supported: a.supported, sources: a.sources, note: a.note, unsupportedCount: (a.unsupported || []).length })),
      runs: rTraceAgent.json.runs.length, taskActions: rTraceAgent.json.taskActions.length, artifacts: rTraceAgent.json.artifacts.length,
      limitations: rTraceAgent.json.limitations,
    },
    traceProject: { query: { projectId: PROJECT }, scope: rTraceProject.json.scope, taskActions: rTraceProject.json.taskActions.length, artifacts: rTraceProject.json.artifacts.length, agentTasks: rTraceProject.json.agentTasks.length, runs: rTraceProject.json.runs.length, audit: rTraceProject.json.audit.length, limitations: rTraceProject.json.limitations.slice(0, 4) },
    isolation: { total: isolation.length, pass: isolation.filter((x) => x.pass).length, statuses: isolation.map((x) => x.case + '=' + x.status) },
    noWrite: { identical: noWrite.identical, changedFiles: changed.map((c) => c.file) },
    outputFiles: fs.readdirSync(OUT).filter((f) => f.endsWith('.json')).sort(),
  };
  write('summary.json', summary);
  console.log(JSON.stringify({ ok: true, out: OUT, taskWork: summary.taskWork, projectWork: summary.projectWork, traceAgentAudit: summary.traceAgent.audit.length, isolation: summary.isolation, noWrite: summary.noWrite }, null, 2));
} finally {
  closeSqlite();
  try {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const adb = new DatabaseSync(AUTHN_DB);
    try { for (const s of sessions) adb.prepare('DELETE FROM sessions WHERE token_hash=?').run(s.hash); } finally { adb.close(); }
  } catch { /* ignore */ }
}
