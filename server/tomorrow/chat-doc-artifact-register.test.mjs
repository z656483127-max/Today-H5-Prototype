// P0-1 R3（第六轮 · 2026-12-15）聊天 generate_document / generate_visual_page → work-artifacts 登记测试。
// 覆盖（真实 /api/chat POST + 真实 SQLite/owner authn + 脚本化模型 HTTP 替身，不联网、不写主仓 data/生产）：
//   ① 带任务上下文聊天生成文档（generate_document）→ 可下载；work-artifacts 新增 1 条：taskId/projectId/basis 按 resolveWorkLink 口径，
//      docId/docVersion/requestKey/origin/sources/sections 落盘；不存 markdown 正文；回执/下载卡/SSE 不变。
//   ② 读口：/api/tomorrow/artifacts?taskId、taskWork.artifacts/memoryRefs、/work/trace?taskId（artifacts/sources[].artifacts/doc）、
//      projectWork.artifacts、memory anchors.workRefs 均可见；无来源 fact 不误挂。
//   ③ 同轮重复调用 / 重试（新 turn 同参）→ 不堆条目、不改写既有条目；helper 按 hash/docId 幂等。
//   ④ 独立对话生成文档 → 也登记为 artifact（无 task/project，仍进产物列表），不误挂任务/项目，不进 taskWork/projectWork。
//   ⑤ visual（generate_visual_page，任务上下文）→ kind=visual 登记、预览/下载链接不变；重试 hash 会变但输入内容指纹幂等 → 只 1 条。
//   ⑥ 任务面板 POST /artifacts（规则产物）回归 + 不双写：同 requestKey duplicate；聊天同标题新版本按 docId 只留 1 条；规则分支仍 auto 登记。
//   ⑦ owner 隔离：B 的聊天产物独立（文本含 A 任务标题也不挂 A 任务）；B 读 A 的 artifact/taskWork/trace/anchors 均 404；显式越权 id 被忽略。
//   ⑧ fail-open：work-artifacts 不可读时聊天文档仍成功、可下载、下载卡不变（仅 console.warn）；登记失败不阻断原流。
//   ⑨ helper 单测：入参校验、脱敏/有界、显式 id 优先、项目名唯一命中、歧义/短标题不猜、visual 指纹幂等。
// 运行（仓库根）：node --test server/tomorrow/chat-doc-artifact-register.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r3-chat-doc-artifact-'));
const dataDir = path.join(dir, 'store');
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: dataDir,
  LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  TOMORROW_SQLITE_PATH: path.join(dataDir, 'tomorrow.sqlite'),
  TOMORROW_AUTHN_ENABLED: '1',
  TOMORROW_AUTHN_DB: path.join(dir, 'authn.sqlite'),
  TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK: '1',
  TOMORROW_DEMO_SESSION: '0',
  P5_SESSION_SECRET: 'r3-chat-doc-artifact-test-secret',
  TOMORROW_STATE_PATH: path.join(dir, 'state.json'),
  TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
  TOMORROW_MESSAGES_PATH: path.join(dir, 'messages.json'),
  TOMORROW_MEMORY_TOPICS: '0', TOMORROW_MEMORY_CHANGES: '0', TOMORROW_MEMORY_FTS: '0',
  TOMORROW_MEMORY_CONCEPT: '0', TOMORROW_MEMORY_CONFLICT: '0', TOMORROW_MEMORY_TASK_LINK: '0',
  TOMORROW_CALENDAR_EVENTS: '1', TOMORROW_VERIFIER: '0',
  TOMORROW_CHAT_CONTEXT_WINDOW: '16000', TOMORROW_CHAT_TOOL_LOOP: '1',
  TOMORROW_CHAT_RATE_MAX: '0', TOMORROW_CHAT_DAILY_TOKEN_BUDGET: '0', RATE_LIMIT_MAX: '1000',
  TOMORROW_CHAT_NATIVE_STREAM: '0', TOMORROW_PROMPT_PREFIX_CACHE: '0',
  REAL_MODEL_ENABLED: '1', DEEPSEEK_BASE_URL: 'https://provider.invalid', DEEPSEEK_API_KEY: 'sk-r3-chat-doc-stub',
  TOMORROW_EXTRACT_MODEL: '0', REAL_OBSERVATION_ENABLED: '0',
  SCHEDULER_ENABLED: '0', ROUTINES_TICK: '0', TASK_REAPER_TICK: '0',
  GENERATE_BYPASS: '1',
});
for (const k of ['TOMORROW_DEMO_ACTOR', 'TOMORROW_CANDIDATE_PIPELINE_ENABLED', 'TOMORROW_BILLING_ENABLED', 'TOMORROW_CHAT_HANDOFF', 'TOMORROW_WORK_ARTIFACTS_PATH']) delete process.env[k];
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
const projectStore = await imp('server/tomorrow/projects/projectStore.js');
const taskGraph = await imp('server/tomorrow/projects/taskGraphStore.js');
const ownerStore = await imp('server/tomorrow/authn/ownerStore.js');
const memoryMod = await imp('server/tomorrow/memory.js');
const tasksApp = await imp('server/tomorrow/application/tasks.js');
const links = await imp('server/tomorrow/application/workMemoryLinks.js');
const artifactStore = await imp('server/tomorrow/workArtifactStore.js');
const registry = await imp('server/tomorrow/application/chatArtifactRegistry.js');
const chatRoute = await imp('app/api/chat/route.js');
const artifactsRoute = await imp('app/api/tomorrow/artifacts/route.js');
const taskWorkRoute = await imp('app/api/tomorrow/tasks/[taskId]/work/route.js');
const projectWorkRoute = await imp('app/api/tomorrow/projects/[projectId]/work/route.js');
const traceRoute = await imp('app/api/tomorrow/work/trace/route.js');
const anchorsRoute = await imp('app/api/tomorrow/memory/[id]/anchors/route.js');
const downloadRoute = await imp('app/api/generate/v1/artifacts/[hash]/route.js');

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

// ---------------- 夹具：两账号 + 记忆 + 项目 + 任务（同 chat createTask/settleChatTask 原语） ----------------
const PASSWORD = 'r3-doc-fixture-pass-2026';
const accA = await authn.provisionAccount({ username: 'r3-doc-owner-a', password: PASSWORD });
const accB = await authn.provisionAccount({ username: 'r3-doc-owner-b', password: PASSWORD });
assert.equal(accA.ok, true, 'provision A');
assert.equal(accB.ok, true, 'provision B');
const ownerA = accA.ownerId;
const ownerB = accB.ownerId;
const projA = projectStore.createProject(ownerA, { name: '豆包照护计划', color: '#2f6fed' });
const projB = projectStore.createProject(ownerB, { name: 'B 的私密豆包项目', color: '#ff8800' });
const mem = memoryMod.createMemoryStore();
function saveFact(actor, text, extra = {}) {
  const r = mem.save(actor, { text, scope: 'global', type: 'fact', certainty: 'stated', source: '测试夹具 · 用户说', ...extra });
  assert.equal(r.ok, true, 'saveFact: ' + JSON.stringify(r && r.code));
  return r.fact.factId;
}
const F_DOG1 = saveFact(ownerA, '用户养的柯基犬豆包很粘人。', { topic: '居住生活' });
const F_DOG2 = saveFact(ownerA, '我叫周远，在杭州做产品经理，养了一只柯基叫豆包', { topic: '其他' });
const F_DOG3 = saveFact(ownerA, '周末要带豆包去宠物店洗澡', { topic: '日程安排' });
const F_RUN = saveFact(ownerA, '我每周三晚上去跑步', { topic: '健康运动' });
const F_B = saveFact(ownerB, 'B 的私密记忆：豆包的蓝色文件夹在抽屉里');

const storeA = ownerStore.storeForOwner(ownerA);
const storeB = ownerStore.storeForOwner(ownerB);
const TASK_TITLE = '带豆包去洗澡';
const TASK_ID = 'task-r3-dog';
const created = storeA.tasks.create({ id: TASK_ID, taskId: TASK_ID, name: TASK_TITLE, title: TASK_TITLE, status: 'queued', taskType: 'plan', conversationId: 'conv-r3-a', createdAt: new Date().toISOString() });
assert.equal(created.ok, true, 'create task: ' + JSON.stringify(created));
const org = taskGraph.updateTaskOrganization(ownerA, TASK_ID, { projectId: projA.id });
assert.ok(org && org.ok !== false, 'task → project: ' + JSON.stringify(org));
const taskLinks = links.selectRelevantMemoryRefs(ownerA, { query: '带豆包去洗澡 照护清单', now: Date.now() });
const taskLinkIds = taskLinks.map((x) => x.factId);
assert.ok(taskLinkIds.length >= 1 && taskLinkIds.length <= 3, '任务 memoryRefs 1..3');
assert.equal(taskLinkIds.includes(F_RUN), false, '无关记忆不进任务 memoryRefs');
await tasksApp.settleChatTask(storeA, TASK_ID, TASK_TITLE, { memoryRefs: taskLinkIds, memoryLinks: taskLinks });
const createdB = storeB.tasks.create({ id: 'task-r3-b', name: 'B 的豆包任务', status: 'pending', taskType: 'plan', createdAt: new Date().toISOString() });
assert.equal(createdB.ok, true, 'create B task');

async function login(username) {
  const req = new Request('http://127.0.0.1:3820/api/tomorrow/authn/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch', origin: 'http://127.0.0.1:3820' },
    body: JSON.stringify({ username, password: PASSWORD }),
  });
  const res = await loginRoute.POST(req);
  const raw = await res.text();
  assert.equal(res.status, 200, 'login ' + username + ': ' + raw);
  const cookie = (res.headers.get('set-cookie') || '').split(';', 1)[0];
  assert.match(cookie, /^tomorrow_session=/);
  return cookie;
}
const cookieA = await login('r3-doc-owner-a');
const cookieB = await login('r3-doc-owner-b');

// ---------------- 模型替身（只拦截 provider.invalid；不出网） ----------------
const MODEL_URL = 'https://provider.invalid/chat/completions';
let modelCalls = 0;
let modelResponder = null;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  const u = String(url);
  if (u === MODEL_URL) {
    const body = options && typeof options.body === 'string' ? JSON.parse(options.body) : null;
    modelCalls += 1;
    const r = modelResponder ? modelResponder(modelCalls, body) : finalText('好的。');
    if (r instanceof Response) return r;
    return Response.json(r);
  }
  assert.fail('不得真联网：' + u);
};
test.after(() => { globalThis.fetch = realFetch; });
const toolCallObj = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const toolCall = (id, name, args) => ({ choices: [{ message: { tool_calls: [toolCallObj(id, name, args)] } }] });
const toolCalls = (...calls) => ({ choices: [{ message: { tool_calls: calls } }] });
const finalText = (content) => ({ choices: [{ message: { content } }] });

function parseSse(raw) {
  const events = [];
  for (const chunk of String(raw).split('\n\n')) {
    if (!chunk.trim()) continue;
    const lines = chunk.split('\n');
    const eventLine = lines.find((l) => l.startsWith('event: '));
    const dataLine = lines.find((l) => l.startsWith('data: '));
    let data;
    try { data = dataLine === undefined ? undefined : JSON.parse(dataLine.slice('data: '.length)); } catch { data = { __unparsed: dataLine }; }
    events.push({ event: eventLine === undefined ? null : eventLine.slice(7), data });
  }
  return events;
}
async function chat(text, { cookie = cookieA, conversationId, turnId, handler } = {}) {
  modelCalls = 0;
  modelResponder = handler || (() => finalText('好的。'));
  const res = await chatRoute.POST(new Request('http://127.0.0.1:3820/api/chat', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json', 'x-requested-with': 'fetch', origin: 'http://127.0.0.1:3820' },
    body: JSON.stringify({ text, conversationId, turnId }),
  }));
  const raw = await res.text();
  const events = parseSse(raw);
  return {
    status: res.status, raw, events,
    text: events.filter((e) => e.event === 'message.delta').map((e) => (e.data && e.data.delta) || '').join(''),
    modelCalls,
  };
}
async function callRoute(route, { url, params = {}, cookie = cookieA } = {}) {
  const res = await route.GET(new Request('http://127.0.0.1:3820' + url, { method: 'GET', headers: { cookie } }), { params: Promise.resolve(params) });
  const raw = await res.text();
  let json = null;
  try { json = JSON.parse(raw); } catch { /* ignore */ }
  return { status: res.status, json, raw };
}
async function postJson(route, url, body, cookie = cookieA) {
  const res = await route.POST(new Request('http://127.0.0.1:3820' + url, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json', 'x-requested-with': 'fetch', origin: 'http://127.0.0.1:3820' },
    body: JSON.stringify(body),
  }));
  const raw = await res.text();
  let json = null;
  try { json = JSON.parse(raw); } catch { /* ignore */ }
  return { status: res.status, json, raw };
}
const taskWork = (taskId, cookie = cookieA) => callRoute(taskWorkRoute, { url: '/api/tomorrow/tasks/' + encodeURIComponent(taskId) + '/work', params: { taskId }, cookie });
const projectWork = (projectId, cookie = cookieA) => callRoute(projectWorkRoute, { url: '/api/tomorrow/projects/' + encodeURIComponent(projectId) + '/work', params: { projectId }, cookie });
const trace = (query, cookie = cookieA) => callRoute(traceRoute, { url: '/api/tomorrow/work/trace?' + new URLSearchParams(query).toString(), cookie });
const anchors = (factId, cookie = cookieA) => callRoute(anchorsRoute, { url: '/api/tomorrow/memory/' + encodeURIComponent(factId) + '/anchors', params: { id: factId }, cookie });
const artifactList = (query = {}, cookie = cookieA) => callRoute(artifactsRoute, { url: '/api/tomorrow/artifacts?' + new URLSearchParams(query).toString(), cookie });
async function download(hash, cookie = cookieA) {
  const res = await downloadRoute.GET(new Request('http://127.0.0.1:3820/api/generate/v1/artifacts/' + hash + '?dl=1', { headers: cookie ? { cookie } : {} }), { params: Promise.resolve({ hash }) });
  const buf = Buffer.from(await res.arrayBuffer());
  return { status: res.status, bytes: buf.length, contentType: res.headers.get('content-type') || '' };
}
const allEntries = (actor = ownerA) => artifactStore.listWorkArtifacts(actor, { limit: 200 }).items;
const entryOf = (hash, actor = ownerA) => artifactStore.getWorkArtifact(actor, hash).entry;
const urlOfHash = (hash) => '/api/generate/v1/artifacts/' + hash + '?dl=1';
const HASH_RE = /^[A-Za-z0-9_-]{64}$/;
const hashFromText = (text) => { const m = /\/api\/generate\/v1\/artifacts\/([A-Za-z0-9_-]{64})/.exec(String(text || '')); return m ? m[1] : null; };
const eventNamesOf = (r) => r.events.filter((e) => e.event !== 'heartbeat').map((e) => e.event);
const toolResultOf = (r) => r.events.find((e) => e.event === 'tool.result');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 场景共享（测试按文件顺序串行执行）
const state = {};

// ============================================================================
// ① 带任务上下文的聊天文档（generate_document）→ 可下载 + 登记 1 条 + 关联/来源/不存正文 + SSE/回执保持
// ============================================================================
test('① 带任务上下文聊天生成文档（generate_document）：work-artifacts 新增 1 条并关联任务/项目，回执/下载/SSE 保持', async () => {
  const before = allEntries().length;
  const r = await chat('给任务『带豆包去洗澡』做一份照护清单', {
    conversationId: 'conv-r3-a', turnId: 'r3-turn-doc-1',
    handler: (i) => i === 1
      ? toolCall('doc-1', 'generate_document', { format: 'docx', title: '豆包照护清单', markdown: '# 豆包照护清单\n\n- 带豆包去洗澡\n- 带上毛巾和梳子\n- 洗完吹干' })
      : finalText('照护清单做好了，下面的下载卡点开就能拿到文件。'),
  });
  assert.equal(r.status, 200, 'chat 200: ' + r.raw.slice(0, 300));
  // SSE：仍走真实工具链；tool.result ok；不改事件集合（只增登记，无新事件/无顺序变化）。
  const names = eventNamesOf(r);
  assert.deepEqual(names.slice(0, 4), ['turn.started', 'intent.route', 'loop.round', 'tool.started']);
  assert.ok(names.includes('tool.result') && names.includes('message.delta') && names.includes('turn.completed'), 'SSE 事件集合: ' + names.join(','));
  assert.ok(!names.includes('artifact.created'), 'generate_document 不新增 artifact.created 事件（SSE 字段/顺序不动）');
  const tr = toolResultOf(r);
  assert.equal(tr && tr.data.tool, 'generate_document');
  assert.equal(tr && tr.data.ok, true, 'tool.result ok: ' + JSON.stringify(tr));
  assert.match(String(tr.data.preview), /文档已生成：豆包照护清单\.docx/, '工具回执文案不变');
  // 下载卡标记照旧（【文件】filename｜downloadUrl?dl=1）
  const hash = hashFromText(r.text);
  assert.ok(hash && HASH_RE.test(hash), '回执含 64 位产物 hash: ' + r.text);
  assert.ok(r.text.includes('【文件】豆包照护清单.docx｜' + urlOfHash(hash)), '回执下载卡不变');
  assert.match(r.raw, /event: turn\.completed/, 'SSE 收尾事件仍在');

  // 登记：新增 1 条
  assert.equal(allEntries().length, before + 1, 'work-artifacts 只新增 1 条');
  const entry = entryOf(hash);
  assert.ok(entry, '按 hash 可读到登记条目');
  assert.equal(entry.owner, ownerA);
  assert.equal(entry.kind, 'document');
  assert.equal(entry.template, null, '聊天文档不冒充工作模板');
  assert.equal(entry.origin, 'chat.document');
  assert.equal(entry.title, '豆包照护清单');
  assert.equal(entry.filename, '豆包照护清单.docx');
  assert.equal(entry.hash, hash);
  assert.equal(entry.downloadUrl, urlOfHash(hash));
  assert.equal(entry.previewUrl, null, 'docx 无内联预览（原样保留）');
  assert.equal(entry.taskId, TASK_ID, '文本唯一完整任务标题 → 挂任务');
  assert.equal(entry.projectId, projA.id, '任务所属项目一并带出');
  assert.equal(entry.taskLinkBasis, 'task_title_match');
  assert.equal(entry.projectLinkBasis, 'task');
  assert.equal(entry.conversationId, 'conv-r3-a');
  assert.equal(entry.turnId, 'r3-turn-doc-1');
  assert.match(entry.docId, /^doc-[0-9a-f-]{36}$/, '文档实体 docId 落盘');
  assert.equal(entry.docVersion, 1);
  assert.equal(entry.requestKey, 'chat-doc:doc:' + entry.docId + ':v1', '确定性 requestKey（docId + 版本；R7.1 D6 新版本各自登记）');
  assert.equal(entry.sourcesCount, entry.sources.length);
  assert.ok(entry.sources.length >= 3 && entry.sources.length <= artifactStore.MAX_ARTIFACT_SOURCES, 'sources 有界: ' + entry.sources.length);
  const memIds = entry.sources.filter((s) => s.type === 'memory').map((s) => s.factId);
  for (const id of taskLinkIds) assert.ok(memIds.includes(id), '任务已落盘 memoryLinks 并入 sources: ' + id);
  assert.ok(entry.sources.some((s) => s.type === 'task' && s.id === TASK_ID), 'sources 含任务来源');
  assert.ok(entry.sources.some((s) => s.type === 'project' && s.id === projA.id), 'sources 含项目来源');
  for (const s of entry.sources) {
    assert.ok(!String(s.id).includes(ownerB) && !String(s.label || '').includes('B 的私密'), '不含他人/他人私有内容');
    if (s.type === 'memory') { assert.equal(s.factId, s.id); assert.equal(s.memoryId, s.id); }
    if (s.excerpt) assert.ok(s.excerpt.length <= artifactStore.MAX_SOURCE_EXCERPT);
    if (s.label) assert.ok(s.label.length <= artifactStore.MAX_SOURCE_LABEL);
  }
  assert.equal(new Set(entry.sources.map((s) => s.type + ':' + s.id)).size, entry.sources.length, 'sources 去重');
  assert.equal(entry.sections.length, 1);
  assert.equal(entry.sections[0].id, 'body');
  const refs = entry.sections[0].sourceRefs;
  assert.ok(refs.includes(projA.id) && refs.includes(TASK_ID), 'sections[].sourceRefs 含项目/任务');
  for (const id of memIds) assert.ok(refs.includes(id), 'sections[].sourceRefs 含 fact-*: ' + id);
  assert.equal(new Set(refs).size, refs.length, 'sourceRefs 去重');
  // 不存正文：entry 及整张登记表都不含 markdown/正文/HTML/buffer 字段
  const rawTable = fs.readFileSync(artifactStore.workArtifactsPath(process.env), 'utf8');
  for (const body of ['带上毛巾和梳子', '洗完吹干', '# 豆包照护清单']) assert.ok(!rawTable.includes(body), '不得把 markdown 正文写进 work-artifacts: ' + body);
  for (const key of ['markdown', 'content', 'buffer', 'html', 'body']) assert.ok(!(key in entry), 'entry 不存大正文字段: ' + key);
  assert.ok(JSON.stringify(entry).length < 4000, '登记条目保持小元数据: ' + JSON.stringify(entry).length);

  // 下载/预览：owner 可下载真文件；他人/匿名被拒
  const dl = await download(hash, cookieA);
  assert.equal(dl.status, 200, 'owner 下载 200');
  assert.ok(dl.bytes > 500, '下载字节数 > 500: ' + dl.bytes);
  assert.match(dl.contentType, /wordprocessingml/, '下载仍是 docx');
  assert.equal((await download(hash, cookieB)).status, 404, '他人下载 404');
  assert.equal((await download(hash, '')).status, 401, '匿名下载 401');

  state.docHash = hash;
  state.docEntry = entry;
  state.docEntrySnapshot = JSON.stringify(entry);
});

// ============================================================================
// ② 读口：/artifacts?taskId / taskWork / trace / projectWork / anchors.workRefs
// ============================================================================
test('② 读口可见：/artifacts?taskId、taskWork.artifacts/memoryRefs、trace.artifacts+sources、projectWork、anchors.workRefs', async () => {
  const hash = state.docHash;
  const docId = state.docEntry.docId;

  // GET /api/tomorrow/artifacts?taskId=
  const aq = await artifactList({ taskId: TASK_ID });
  assert.equal(aq.status, 200, aq.raw.slice(0, 200));
  const listed = aq.json.items.find((x) => x.hash === hash);
  assert.ok(listed, '/artifacts?taskId= 含聊天文档');
  assert.equal(listed.taskId, TASK_ID);
  assert.equal(listed.projectId, projA.id);
  assert.equal(listed.taskLinkBasis, 'task_title_match');
  assert.equal(listed.projectLinkBasis, 'task');
  assert.equal(listed.kind, 'document');
  assert.equal(listed.title, '豆包照护清单');
  assert.equal(listed.filename, '豆包照护清单.docx');
  assert.equal(listed.downloadUrl, urlOfHash(hash));
  assert.equal(listed.docId, docId);
  assert.equal(listed.docVersion, 1);
  assert.equal(listed.sourcesCount, state.docEntry.sourcesCount);
  assert.equal(listed.sources.length, state.docEntry.sources.length, '列表带 sources 明细（脱敏后同形）');
  assert.equal(listed.template, null);
  assert.ok(!aq.json.items.some((x) => x.title === '年度总结'), '独立项目尚未创建，不在任务材料内');

  // taskWork
  const tw = await taskWork(TASK_ID);
  assert.equal(tw.status, 200, tw.raw.slice(0, 200));
  const twArt = tw.json.artifacts.find((x) => x.hash === hash);
  assert.ok(twArt, 'taskWork.artifacts 含聊天文档');
  assert.equal(twArt.kind, 'document');
  assert.equal(twArt.docId, docId);
  assert.equal(twArt.docVersion, 1);
  assert.equal(twArt.taskId, TASK_ID);
  assert.equal(twArt.taskLinkBasis, 'task_title_match');
  assert.equal(twArt.downloadUrl, urlOfHash(hash));
  assert.equal(twArt.sourcesCount, state.docEntry.sourcesCount);
  assert.equal(twArt.sourceDetailsCount, state.docEntry.sources.length, 'taskWork 直接可读 sourceDetails');
  assert.ok(Array.isArray(twArt.sourceDetails) && twArt.sourceDetails.some((s) => s.type === 'memory'), 'sourceDetails 含记忆明细');
  const twMemIds = tw.json.memoryRefs.map((m) => m.factId);
  for (const id of taskLinkIds) assert.ok(twMemIds.includes(id), 'taskWork.memoryRefs 含来源 fact: ' + id);
  assert.ok(tw.json.trace.artifactIds.includes(hash), 'taskWork.trace.artifactIds 含聊天文档');
  assert.match(tw.json.trace.href, /work\/trace\?taskId=/);

  // trace?taskId=
  const tr = await trace({ taskId: TASK_ID });
  assert.equal(tr.status, 200, tr.raw.slice(0, 200));
  const trArt = tr.json.artifacts.find((x) => x.hash === hash);
  assert.ok(trArt, 'trace.artifacts 含聊天文档');
  assert.equal(trArt.kind, 'document');
  assert.equal(trArt.template, null);
  assert.equal(trArt.taskId, TASK_ID);
  assert.equal(trArt.sources.detailsStored, true);
  assert.ok(trArt.sources.items.some((s) => s.ref === TASK_ID && s.type === 'task' && s.available === true), 'trace 产物 sources 含可用任务来源');
  assert.ok(trArt.sources.items.some((s) => s.type === 'memory' && s.available === true), 'trace 产物 sources 含可用记忆来源');
  const trDoc = tr.json.documents.find((d) => d.docId === docId);
  assert.ok(trDoc && trDoc.available === true, 'trace.documents 含文档实体');
  assert.ok(trDoc.currentVersion >= 1);
  for (const ref of [TASK_ID, F_DOG1]) {
    const s = tr.json.sources.find((x) => x.ref === ref);
    assert.ok(s, 'trace.sources 含来源 ' + ref);
    assert.ok(s.artifacts.includes(hash), 'trace.sources[].artifacts 含聊天文档 hash: ' + ref);
  }
  for (const id of taskLinkIds) assert.ok(tr.json.memoryRefs.some((m) => m.factId === id), 'trace.memoryRefs 含来源 fact: ' + id);
  // 以产物为锚点追溯
  const trA = await trace({ artifactId: hash });
  assert.equal(trA.status, 200, trA.raw.slice(0, 200));
  assert.equal(trA.json.scope.kind, 'artifact');
  assert.equal(trA.json.scope.artifactId, hash);
  assert.equal(trA.json.scope.taskId, TASK_ID);
  assert.deepEqual(trA.json.artifacts.map((x) => x.hash), [hash]);
  assert.ok(trA.json.sources.some((s) => s.ref === TASK_ID));

  // projectWork
  const pw = await projectWork(projA.id);
  assert.equal(pw.status, 200, pw.raw.slice(0, 200));
  assert.ok(pw.json.artifacts.some((x) => x.hash === hash), 'projectWork.artifacts 含聊天文档');
  assert.ok(pw.json.stats.artifacts >= 1);
  const pwTimeline = (pw.json.timeline || []).filter((e) => e.type === 'artifact').map((e) => e.refs && e.refs.artifactId);
  assert.ok(pwTimeline.includes(hash), 'projectWork.timeline 含材料事件');

  // anchors.workRefs（P1-D 读口）
  const an = await anchors(F_DOG1);
  assert.equal(an.status, 200, an.raw.slice(0, 200));
  const aref = an.json.anchors.workRefs.find((x) => x.kind === 'artifact' && x.id === hash);
  assert.ok(aref, 'anchors.workRefs 出现聊天文档 artifact');
  assert.equal(aref.via, 'artifact.sourceRefs');
  assert.equal(aref.title, '豆包照护清单');
  assert.equal(an.json.coverage.workRefs, 'complete');
  const keys = an.json.anchors.workRefs.map((x) => x.kind + ':' + x.id);
  assert.equal(new Set(keys).size, keys.length, 'anchors.workRefs 不重复');
  assert.ok(an.json.anchors.workRefs.some((x) => x.kind === 'project' && x.id === projA.id), 'anchors.workRefs 含项目（artifact.projectId）');
  // 无关事实不误挂
  const anRun = await anchors(F_RUN);
  assert.equal(anRun.status, 200);
  assert.ok(!anRun.json.anchors.workRefs.some((x) => x.kind === 'artifact' && x.id === hash), '无关 fact 不挂该 artifact');
});

// ============================================================================
// ③ 同轮重复 / 重试不重复；既有条目不被覆盖/不堆 sources
// ============================================================================
test('③ 同轮重复调用 + 重试（新 turn 同参）不堆两条；helper 按 hash/docId 幂等且不改写既有条目', async () => {
  const hash = state.docHash;
  const before = allEntries().length;

  // 同轮：模型一次给两个同参 generate_document 调用（真实工具循环 same_tool_repeat 复用；即便都执行，登记 hash 幂等兜底）
  const sameTurn = await chat('给任务『带豆包去洗澡』做一份照护清单', {
    conversationId: 'conv-r3-a', turnId: 'r3-turn-doc-dup',
    handler: (i) => i === 1
      ? toolCalls(
        toolCallObj('dup-1', 'generate_document', { format: 'docx', title: '豆包照护清单', markdown: '# 豆包照护清单\n\n- 带豆包去洗澡\n- 带上毛巾和梳子\n- 洗完吹干' }),
        toolCallObj('dup-2', 'generate_document', { format: 'docx', title: '豆包照护清单', markdown: '# 豆包照护清单\n\n- 带豆包去洗澡\n- 带上毛巾和梳子\n- 洗完吹干' }),
      )
      : finalText('照护清单已经做好了。'),
  });
  assert.equal(sameTurn.status, 200, sameTurn.raw.slice(0, 200));
  assert.equal(hashFromText(sameTurn.text), hash, '同轮重复生成同 hash');
  assert.equal(allEntries().length, before, '同轮重复调用不新增条目');

  // 重试：新 turn 同参（同 title/markdown → 同 bytes/hash）
  const retry = await chat('给任务『带豆包去洗澡』做一份照护清单', {
    conversationId: 'conv-r3-a', turnId: 'r3-turn-doc-2',
    handler: (i) => i === 1
      ? toolCall('doc-2', 'generate_document', { format: 'docx', title: '豆包照护清单', markdown: '# 豆包照护清单\n\n- 带豆包去洗澡\n- 带上毛巾和梳子\n- 洗完吹干' })
      : finalText('照护清单又生成了一遍。'),
  });
  assert.equal(retry.status, 200, retry.raw.slice(0, 200));
  const tr = toolResultOf(retry);
  assert.equal(tr && tr.data.ok, true);
  assert.equal(hashFromText(retry.text), hash, '重试回执 hash 不变');
  assert.ok(retry.text.includes('【文件】豆包照护清单.docx｜' + urlOfHash(hash)), '重试下载卡仍可用');
  assert.equal(allEntries().length, before, '重试不堆第二条');
  assert.equal(JSON.stringify(entryOf(hash)), state.docEntrySnapshot, '重试不改写既有条目（sources/sections 不堆叠）');
  assert.equal((await download(hash, cookieA)).status, 200, '重试后仍可下载');

  // helper 幂等：同 hash（不同 turnId）→ duplicate hash；同 docId（不同 hash）→ duplicate docId，均不新增/不覆盖
  const dupHash = registry.registerChatArtifact({
    actor: ownerA, kind: 'document', hash, title: '豆包照护清单', filename: '豆包照护清单.docx', downloadUrl: urlOfHash(hash),
    turnId: 'r3-turn-doc-helper', conversationId: 'conv-r3-a', userText: '给任务『带豆包去洗澡』做一份照护清单',
  });
  assert.equal(dupHash.ok, true);
  assert.equal(dupHash.duplicate, true);
  assert.equal(dupHash.dedupe, 'hash');
  assert.equal(dupHash.entry.hash, hash);
  assert.equal(allEntries().length, before);
  // R7.1 D6（修订 R3 限制）：同一 docId 的**新版本**（不同 hash/docVersion）必须登记为新行（旧行保留、旧 hash 仍可下载）；
  // 幂等仍按 hash 与 (docId+version) requestKey 保证重放不堆行。
  const docId = state.docEntry.docId;
  const fakeNewHash = 'D'.repeat(64);
  const newVer = registry.registerChatArtifact({
    actor: ownerA, kind: 'document', hash: fakeNewHash, title: '豆包照护清单', filename: '豆包照护清单.docx',
    downloadUrl: urlOfHash(fakeNewHash), docId, docVersion: 2, conversationId: 'conv-r3-a', userText: '给任务『带豆包去洗澡』做一份照护清单',
  });
  assert.equal(newVer.ok, true);
  assert.equal(newVer.duplicate, false, '同 docId 新版本不再按 docId 丢弃');
  assert.equal(newVer.registered, true);
  assert.equal(newVer.entry.hash, fakeNewHash);
  assert.equal(newVer.entry.docId, docId);
  assert.equal(newVer.entry.docVersion, 2);
  assert.equal(newVer.entry.requestKey, 'chat-doc:doc:' + docId + ':v2', '新版本 requestKey 带版本号');
  assert.equal(allEntries().length, before + 1, '新版本新增 1 行');
  assert.equal(entryOf(fakeNewHash).hash, fakeNewHash, '新版本 hash 可查');
  assert.equal(JSON.stringify(entryOf(hash)), state.docEntrySnapshot, '旧版本条目未被改写');
  // 同 docId+version 重放（不同 hash 也命中 requestKey）→ duplicate，不堆行
  const replayVer = registry.registerChatArtifact({
    actor: ownerA, kind: 'document', hash: 'E'.repeat(64), title: '豆包照护清单', filename: '豆包照护清单.docx',
    downloadUrl: urlOfHash('E'.repeat(64)), docId, docVersion: 2, conversationId: 'conv-r3-a', userText: '给任务『带豆包去洗澡』做一份照护清单',
  });
  assert.equal(replayVer.ok, true);
  assert.equal(replayVer.duplicate, true);
  assert.equal(replayVer.dedupe, 'requestKey');
  assert.equal(replayVer.entry.hash, fakeNewHash);
  assert.equal(allEntries().length, before + 1, '同 docId+version 重放不新增');
});

// ============================================================================
// ④ 独立对话：也登记，但无 task/project、不误挂
// ============================================================================
test('④ 独立对话生成文档：也登记为 artifact（无 task/project，仍进产物列表），不误挂任务/项目', async () => {
  const before = allEntries().length;
  const r = await chat('帮我做一份年度总结文档', {
    conversationId: 'conv-r3-ind', turnId: 'r3-turn-doc-ind',
    handler: (i) => i === 1
      ? toolCall('doc-ind-1', 'generate_document', { format: 'docx', title: '年度总结', markdown: '# 年度总结\n\n- 今年做了很多事\n- 明年继续努力' })
      : finalText('年度总结做好了，点下面下载。'),
  });
  assert.equal(r.status, 200, r.raw.slice(0, 200));
  assert.equal(toolResultOf(r).data.ok, true);
  const hash = hashFromText(r.text);
  assert.ok(hash && HASH_RE.test(hash), '回执含 hash');
  assert.ok(r.text.includes('【文件】年度总结.docx｜' + urlOfHash(hash)), '回执下载卡不变');
  assert.equal(allEntries().length, before + 1, '独立对话也登记 1 条');
  const entry = entryOf(hash);
  assert.ok(entry, '独立 artifact 可按 hash 读到');
  assert.equal(entry.kind, 'document');
  assert.equal(entry.origin, 'chat.document');
  assert.equal(entry.title, '年度总结');
  assert.equal(entry.taskId, null, '无任务上下文 → taskId 为空（不硬挂）');
  assert.equal(entry.projectId, null, '无项目上下文 → projectId 为空');
  assert.equal(entry.taskLinkBasis, undefined, '无关联依据字段（不伪造）');
  assert.equal(entry.projectLinkBasis, undefined);
  assert.equal(entry.sourcesCount, 0, '无命中记忆/任务/项目 → 0 来源');
  assert.equal(entry.sources, undefined, '无来源不写空 sources 明细');
  assert.deepEqual(entry.sections[0].sourceRefs, [], 'sourceRefs 为空');
  assert.match(entry.docId, /^doc-[0-9a-f-]{36}$/);
  assert.equal(entry.requestKey, 'chat-doc:doc:' + entry.docId + ':v1');
  assert.equal(entry.conversationId, 'conv-r3-ind');
  assert.ok((await download(hash, cookieA)).status === 200, '独立产物可下载');
  // 不在任务/项目读口；在 owner 产物列表
  const aqTask = await artifactList({ taskId: TASK_ID });
  assert.ok(!aqTask.json.items.some((x) => x.hash === hash), '不在 dog 任务材料内');
  const aqProj = await artifactList({ projectId: projA.id });
  assert.ok(!aqProj.json.items.some((x) => x.hash === hash), '不在 dog 项目材料内');
  const aqAll = await artifactList({});
  assert.ok(aqAll.json.items.some((x) => x.hash === hash), '独立产物仍在 owner 产物列表（/artifacts 无过滤）');
  const tw = await taskWork(TASK_ID);
  assert.ok(!tw.json.artifacts.some((x) => x.hash === hash), '不混入 taskWork.artifacts');
  const pw = await projectWork(projA.id);
  assert.ok(!pw.json.artifacts.some((x) => x.hash === hash), '不混入 projectWork.artifacts');
  const tr = await trace({ artifactId: hash });
  assert.equal(tr.status, 200, tr.raw.slice(0, 200));
  assert.equal(tr.json.scope.kind, 'artifact');
  assert.equal(tr.json.scope.taskId, null);
  assert.equal(tr.json.scope.projectId, null);
  assert.deepEqual(tr.json.artifacts.map((x) => x.hash), [hash]);
  state.indHash = hash;
});

// ============================================================================
// ⑤ visual（generate_visual_page）：任务上下文 → 登记；预览/下载不变；重试 hash 变但内容指纹幂等 → 只 1 条
// ============================================================================
test('⑤ visual 任务上下文登记：预览/下载/页面卡不变；重试 HTML hash 会变但内容指纹幂等只保留 1 条', async () => {
  const before = allEntries().length;
  const visArgs = { title: '带豆包去洗澡安排', markdown: '# 带豆包去洗澡\n\n- 洗澡\n- 吹干' };
  const r = await chat('带豆包去洗澡这件事帮我排个可视化看看', {
    conversationId: 'conv-r3-vis', turnId: 'r3-turn-vis-1',
    handler: (i) => i === 1 ? toolCall('vis-1', 'generate_visual_page', visArgs) : finalText('页面做好了，点开就能看。'),
  });
  assert.equal(r.status, 200, r.raw.slice(0, 300));
  const tr = toolResultOf(r);
  assert.equal(tr && tr.data.tool, 'generate_visual_page');
  assert.equal(tr && tr.data.ok, true, 'tool.result ok: ' + JSON.stringify(tr));
  const hash = hashFromText(r.text);
  assert.ok(hash && HASH_RE.test(hash), '回执含 64 位 hash');
  assert.ok(r.text.includes('【页面】'), '页面卡标记仍由服务端补（【页面】）');
  assert.ok(r.text.includes('/api/generate/v1/artifacts/' + hash), '页面卡链接含 inline 预览 URL');
  assert.equal(allEntries().length, before + 1, 'visual 登记 1 条');
  const entry = entryOf(hash);
  assert.ok(entry, '按 hash 可读到 visual 条目');
  assert.equal(entry.kind, 'visual');
  assert.equal(entry.template, null);
  assert.equal(entry.origin, 'chat.visual');
  assert.equal(entry.title, '带豆包去洗澡安排');
  assert.match(entry.filename, /\.html$/);
  assert.equal(entry.downloadUrl, urlOfHash(hash));
  assert.equal(entry.previewUrl, '/api/generate/v1/artifacts/' + hash, 'visual 内联预览 URL（打开即看，不带 dl=1）');
  assert.equal(entry.taskId, TASK_ID, '文本唯一完整任务标题 → 挂任务');
  assert.equal(entry.projectId, projA.id);
  assert.equal(entry.taskLinkBasis, 'task_title_match');
  assert.equal(entry.projectLinkBasis, 'task');
  assert.equal(entry.conversationId, 'conv-r3-vis');
  assert.equal(entry.turnId, 'r3-turn-vis-1');
  assert.equal(entry.docId, undefined, 'visual 不归并文档实体（无 docId）');
  assert.match(entry.requestKey, /^chat-visual:[0-9a-f]{64}$/, 'visual 幂等键 = 输入内容指纹');
  assert.equal(entry.requestKey, 'chat-visual:' + registry.visualContentFingerprint(visArgs));
  assert.ok(entry.sources.length >= 3 && entry.sources.some((s) => s.type === 'memory') && entry.sources.some((s) => s.id === TASK_ID));
  assert.ok(!JSON.stringify(entry).includes('洗澡\n'), '不存 markdown 正文');
  // 读口可见（taskWork / trace / artifacts / anchors）
  const tw = await taskWork(TASK_ID);
  const twArt = tw.json.artifacts.find((x) => x.hash === hash);
  assert.ok(twArt, 'taskWork.artifacts 含 visual 条目');
  assert.equal(twArt.kind, 'visual');
  assert.equal(twArt.previewUrl, '/api/generate/v1/artifacts/' + hash);
  assert.equal(twArt.downloadUrl, urlOfHash(hash));
  const aq = await artifactList({ taskId: TASK_ID });
  assert.ok(aq.json.items.some((x) => x.hash === hash && x.kind === 'visual'));
  const trTask = await trace({ taskId: TASK_ID });
  assert.ok(trTask.json.artifacts.some((x) => x.hash === hash && x.kind === 'visual'));
  const an = await anchors(F_DOG1);
  assert.ok(an.json.anchors.workRefs.some((x) => x.kind === 'artifact' && x.id === hash), 'anchors.workRefs 含 visual artifact');
  assert.equal((await download(hash, cookieA)).status, 200, 'visual 可下载');
  state.visHash = hash;
  state.visArgs = visArgs;

  // 重试：隔 >1s 让 HTML 内嵌时间变化 → 新 hash；但内容指纹相同 → 仍只 1 条（保留首次登记条目）
  await sleep(1200);
  const beforeRetry = allEntries().length;
  const r2 = await chat('带豆包去洗澡这件事帮我排个可视化看看', {
    conversationId: 'conv-r3-vis', turnId: 'r3-turn-vis-2',
    handler: (i) => i === 1 ? toolCall('vis-2', 'generate_visual_page', visArgs) : finalText('页面又生成了一遍，点开就能看。'),
  });
  assert.equal(r2.status, 200, r2.raw.slice(0, 300));
  assert.equal(toolResultOf(r2).data.ok, true);
  const hash2 = hashFromText(r2.text);
  assert.ok(hash2 && HASH_RE.test(hash2), '重试回执含新 hash');
  assert.notEqual(hash2, hash, 'visual 重新渲染 hash 不同（HTML 含生成时间/文件名随机）');
  assert.equal(allEntries().length, beforeRetry, 'visual 重试不堆第二条');
  assert.equal(entryOf(hash2), null, '重试新 hash 不重复登记（同内容指纹指回首次条目）');
  assert.ok(entryOf(hash), '首次 visual 条目仍在');
  assert.equal(entryOf(hash).hash, hash, '首次条目未被覆盖');
  assert.equal((await download(hash2, cookieA)).status, 200, '重试生成的新页面仍可下载（回执/下载不变）');

  // helper 级确定性验证：即使时间戳碰巧相同/不同，指纹幂等不依赖 hash
  const beforeFp = allEntries().length;
  const fpDup = registry.registerChatArtifact({
    actor: ownerA, kind: 'visual', hash: 'V'.repeat(64), title: visArgs.title, filename: 'visual-x.html',
    downloadUrl: urlOfHash('V'.repeat(64)), previewUrl: '/api/generate/v1/artifacts/' + 'V'.repeat(64),
    conversationId: 'conv-r3-vis', userText: '带豆包去洗澡这件事帮我排个可视化看看', content: visArgs,
  });
  assert.equal(fpDup.ok, true);
  assert.equal(fpDup.duplicate, true);
  assert.equal(fpDup.dedupe, 'requestKey', '同内容指纹 → requestKey 幂等');
  assert.equal(fpDup.entry.hash, hash, '返回首次登记条目');
  assert.equal(allEntries().length, beforeFp, '指纹幂等不新增');
});

// ============================================================================
// ⑥ 任务面板材料 / 规则 artifact 分支不双写；同 docId 的聊天新版本不新增行
// ============================================================================
test('⑥ 任务面板 POST /artifacts 与规则 artifact 分支回归；R7.1 D6：同 docId 聊天新版本进列表/任务材料/trace（保留旧版本）', async () => {
  // 任务面板生成材料（走 workPipeline，既有链）
  const body = { kind: 'document', template: 'weekly', title: '面板专项周报', taskId: TASK_ID, projectId: projA.id, requestKey: 'task:' + TASK_ID + ':weekly:r3-test' };
  const before = allEntries().length;
  const panel = await postJson(artifactsRoute, '/api/tomorrow/artifacts', body, cookieA);
  assert.equal(panel.status, 201, '面板生成 201: ' + panel.raw.slice(0, 300));
  assert.equal(panel.json.ok, true);
  assert.equal(panel.json.template, 'weekly');
  assert.equal(panel.json.taskId, TASK_ID);
  assert.equal(panel.json.projectId, projA.id);
  assert.match(panel.json.hash, HASH_RE);
  assert.ok(panel.json.docId, '面板产物也有 docId');
  assert.equal(allEntries().length, before + 1, '面板生成新增 1 条');
  const panelHash = panel.json.hash;
  const panelDocId = panel.json.docId;
  const panelEntry = entryOf(panelHash);
  assert.ok(panelEntry);
  assert.equal(panelEntry.template, 'weekly');
  assert.equal(panelEntry.origin, undefined, '面板产物不是 chat origin（旧口径不变）');
  assert.ok(String(panelEntry.requestKey).startsWith('task:'), '面板 requestKey 原样保留');
  // 重复同一 requestKey → duplicate，不重复渲染/不新增
  const panelDup = await postJson(artifactsRoute, '/api/tomorrow/artifacts', body, cookieA);
  assert.equal(panelDup.status, 200, '面板重复请求 200: ' + panelDup.raw.slice(0, 200));
  assert.equal(panelDup.json.duplicate, true);
  assert.equal(panelDup.json.hash, panelHash);
  assert.equal(allEntries().length, before + 1, '面板重复不新增材料');
  assert.deepEqual(entryOf(panelHash), panelEntry, '面板重复不改写既有条目');

  // 聊天 generate_document 同标题（= 面板文档实体同 docId）新版本 → R7.1 D6：实体版本前进 + 新版本登记进列表（旧版本行保留）
  const beforeChatSame = allEntries().length;
  const r = await chat('给任务『带豆包去洗澡』做一份照护清单', {
    conversationId: 'conv-r3-a', turnId: 'r3-turn-doc-panel-same-doc',
    handler: (i) => i === 1
      ? toolCall('doc-panel-1', 'generate_document', { format: 'docx', title: '面板专项周报', markdown: '# 面板专项周报\n\n- 新版本要点\n- 另一条要点' })
      : finalText('周报的新版本做好了，下面可以下载。'),
  });
  assert.equal(r.status, 200, r.raw.slice(0, 300));
  assert.equal(toolResultOf(r).data.ok, true);
  const newHash = hashFromText(r.text);
  assert.ok(newHash && HASH_RE.test(newHash), '聊天新版本回执含新 hash');
  assert.notEqual(newHash, panelHash, '新版本内容不同 → 新 hash');
  assert.ok(r.text.includes('【文件】面板专项周报.docx｜' + urlOfHash(newHash)), '聊天回执/下载卡不变（返回新 hash）');
  assert.equal(allEntries().length, beforeChatSame + 1, 'D6：同 docId 新版本新增 1 行登记（不再只留首次版本）');
  assert.equal(entryOf(panelHash).hash, panelHash, '面板既有条目保留原 hash（不被覆盖）');
  const newEntry = entryOf(newHash);
  assert.ok(newEntry, '新版本 hash 已登记可查');
  assert.equal(newEntry.docId, panelDocId, '新版本同 docId');
  assert.ok(Number(newEntry.docVersion) >= 2, '新版本 docVersion 前进: ' + newEntry.docVersion);
  assert.equal(newEntry.origin, 'chat.document');
  assert.deepEqual(entryOf(panelHash), panelEntry, '面板既有条目内容不变');
  assert.equal((await download(newHash, cookieA)).status, 200, '聊天新版本文件仍可下载');
  assert.equal((await download(panelHash, cookieA)).status, 200, '旧 hash 仍可下载（版本历史可回溯）');
  // 新版本进 /api/tomorrow/artifacts?taskId（任务材料列表，最新在前）；旧版本保留
  const listAfterVer = await artifactList({ taskId: TASK_ID });
  const listedVerHashes = listAfterVer.json.items.map((x) => x.hash);
  assert.ok(listedVerHashes.includes(newHash), '新版本进入 /api/tomorrow/artifacts?taskId');
  assert.ok(listedVerHashes.includes(panelHash), '旧版本仍在任务材料列表（历史可查）');
  assert.equal(listAfterVer.json.items[0].hash, newHash, '任务材料最新一项=新版本（最新 artifactHash）');
  assert.equal(Number(listAfterVer.json.items[0].docVersion), Number(newEntry.docVersion), '最新 docVersion 与登记一致');
  // 新版本进 taskWork/W6（最新在前）+ trace 版本历史
  const twVer = await taskWork(TASK_ID);
  assert.ok(twVer.json.artifacts.some((x) => x.hash === newHash), 'taskWork.artifacts 含新版本');
  assert.equal(twVer.json.artifacts[0].hash, newHash, 'taskWork.artifacts 最新一项=新版本');
  const tr = await trace({ taskId: TASK_ID });
  const docTr = tr.json.documents.find((d) => d.docId === panelDocId);
  assert.ok(docTr && docTr.available === true, 'trace.documents 可查该文档实体');
  assert.ok(docTr.currentVersion >= 2, '文档实体版本前进（既有 entity 行为不变）: ' + docTr.currentVersion);
  assert.ok(Array.isArray(docTr.versions) && docTr.versions.length >= 2, 'trace 保留版本历史（>=2 版）');
  const trArtifacts = tr.json.artifacts.map((a) => a.hash);
  assert.ok(trArtifacts.includes(newHash) && trArtifacts.includes(panelHash), 'trace.artifacts 同时含新旧版本');
  assert.equal(tr.json.artifacts[0].hash, newHash, 'trace.artifacts 最新一项=新版本（最新 artifactHash）');

  // 规则 artifact 分支（周报 → workPipeline）：仍走原 auto requestKey 登记 1 条，不被聊天 helper 二次登记
  const beforeRule = allEntries().length;
  // R7 P1-A：常见关键词默认走模型；规则 artifact 分支只由显式模板/脚手架触发（此处显式「用周报模板」）。
  const rule = await chat('用周报模板给任务带豆包去洗澡做一份周报', {
    conversationId: 'conv-r3-a', turnId: 'r3-turn-rule-1',
    handler: () => finalText('不应调用模型'),
  });
  assert.equal(rule.status, 200, rule.raw.slice(0, 300));
  assert.equal(rule.modelCalls, 0, '规则 artifact 分支不调模型（走 workAction）');
  const ev = rule.events.find((e) => e.event === 'artifact.created');
  assert.ok(ev, '规则分支仍发 artifact.created 事件');
  assert.equal(ev.data.template, 'weekly');
  assert.equal(ev.data.kind, 'document');
  assert.match(ev.data.hash, HASH_RE);
  assert.equal(allEntries().length, beforeRule + 1, '规则分支只新增 1 条（不双写）');
  const ruleEntry = entryOf(ev.data.hash);
  assert.ok(ruleEntry);
  assert.equal(ruleEntry.template, 'weekly');
  assert.equal(ruleEntry.origin, undefined, '规则产物不是 chat origin（旧口径不变）');
  assert.ok(String(ruleEntry.requestKey).startsWith('auto:'), '规则产物仍用 auto requestKey');
  assert.equal(ruleEntry.taskId, TASK_ID, '规则产物按标题关联任务（既有口径）');
  assert.equal(ruleEntry.projectId, projA.id);
  // 任务面板/规则/聊天文档/visual 都在任务材料里，独立文档不在
  const taskHashes = (await artifactList({ taskId: TASK_ID })).json.items.map((x) => x.hash);
  for (const h of [state.docHash, state.visHash, panelHash, newHash, ev.data.hash]) assert.ok(taskHashes.includes(h), '任务材料含 ' + h);
  assert.ok(!taskHashes.includes(state.indHash), '任务材料不含独立文档');
  const tw = await taskWork(TASK_ID);
  for (const h of [state.docHash, state.visHash, panelHash, newHash, ev.data.hash]) assert.ok(tw.json.artifacts.some((x) => x.hash === h), 'taskWork.artifacts 含 ' + h);
  assert.ok(!tw.json.artifacts.some((x) => x.hash === state.indHash));
  state.panelHash = panelHash;
  state.panelDocId = panelDocId;
  state.ruleHash = ev.data.hash;
});

// ============================================================================
// ⑦ owner 隔离：B 聊天不挂 A 任务；B 读不到 A 的 artifact/taskWork/trace/anchors；显式越权 id 被忽略
// ============================================================================
test('⑦ owner 隔离：B 的聊天产物独立不挂 A 任务；A/B 读口互不可见；显式越权 taskId/projectId 不被接受', async () => {
  const bBefore = allEntries(ownerB).length;
  // B 的原文里出现 A 的任务标题「带豆包去洗澡」——B 没有任何同名任务 → 不猜、不挂 A 任务
  const r = await chat('给任务『带豆包去洗澡』做一份照护清单', {
    cookie: cookieB, conversationId: 'conv-r3-b', turnId: 'r3-turn-b-doc',
    handler: (i) => i === 1
      ? toolCall('doc-b-1', 'generate_document', { format: 'docx', title: 'B 的照护清单', markdown: '# B 的照护清单\n\n- B 自己的内容' })
      : finalText('B 的清单做好了。'),
  });
  assert.equal(r.status, 200, r.raw.slice(0, 300));
  assert.equal(toolResultOf(r).data.ok, true);
  const bHash = hashFromText(r.text);
  assert.ok(bHash && HASH_RE.test(bHash), 'B 回执含 hash');
  assert.equal(allEntries(ownerB).length, bBefore + 1, 'B 自己的 artifact 登记 1 条（owner=B）');
  const bEntry = entryOf(bHash, ownerB);
  assert.ok(bEntry);
  assert.equal(bEntry.owner, ownerB);
  assert.equal(bEntry.taskId, null, '不挂 A 的任务（不越权/不猜）');
  assert.equal(bEntry.projectId, null, '不挂 A 的项目');
  assert.equal(bEntry.taskLinkBasis, undefined);
  assert.equal(bEntry.projectLinkBasis, undefined);
  assert.equal(entryOf(bHash, ownerA), null, 'A 的登记表读不到 B 的条目');
  assert.ok(!allEntries(ownerA).some((x) => x.hash === bHash), 'A 的产物列表不含 B 产物');
  assert.ok(allEntries(ownerB).every((x) => x.owner === ownerB), 'B 的产物列表只含本人');
  assert.equal(artifactStore.findWorkArtifactByDocId(ownerB, state.docEntry.docId).entry, null, '按 docId 查询也按 owner 隔离');
  assert.equal(artifactStore.findWorkArtifactByDocId(ownerA, state.docEntry.docId).entry.hash, state.docHash);
  assert.equal((await download(bHash, cookieB)).status, 200, 'B 可下载自己的产物');
  assert.equal((await download(bHash, cookieA)).status, 404, 'A 不能下载 B 的产物');
  assert.equal((await download(state.docHash, cookieB)).status, 404, 'B 不能下载 A 的产物');

  // B 读 A 的对象：taskWork/trace/anchors → 404 不泄漏
  assert.equal((await taskWork(TASK_ID, cookieB)).status, 404, 'B 读 A 任务 work → 404');
  assert.equal((await projectWork(projA.id, cookieB)).status, 404, 'B 读 A 项目 work → 404');
  assert.equal((await trace({ taskId: TASK_ID }, cookieB)).status, 404, 'B 读 A 任务 trace → 404');
  assert.equal((await trace({ artifactId: state.docHash }, cookieB)).status, 404, 'B 读 A artifact trace → 404');
  assert.equal((await trace({ artifactId: state.visHash }, cookieB)).status, 404, 'B 读 A visual trace → 404');
  assert.equal((await anchors(F_DOG1, cookieB)).status, 404, 'B 读 A 记忆 anchors → 404');
  const bList = await artifactList({}, cookieB);
  assert.equal(bList.status, 200);
  assert.ok(!bList.json.items.some((x) => x.hash === state.docHash), 'B 的 /artifacts 不含 A 条目');
  const bListTask = await artifactList({ taskId: TASK_ID }, cookieB);
  assert.equal(bListTask.status, 200);
  assert.equal(bListTask.json.count, 0, 'B 按 A 的 taskId 过滤得不到 A 的任务材料');

  // A 读 B：trace?artifactId → 404；A 的读取不混入 B
  assert.equal((await trace({ artifactId: bHash }, cookieA)).status, 404, 'A 读 B artifact trace → 404');
  const aList = await artifactList({}, cookieA);
  assert.ok(!aList.json.items.some((x) => x.hash === bHash), 'A 列表不含 B 项');
  const aTaskHashes = (await artifactList({ taskId: TASK_ID })).json.items.map((x) => x.hash);
  assert.ok(!aTaskHashes.includes(bHash), 'A 任务材料不含 B 项');
  const twA = await taskWork(TASK_ID);
  assert.ok(!twA.json.artifacts.some((x) => x.hash === bHash), 'A taskWork 不含 B 项');
  const trA = await trace({ taskId: TASK_ID });
  assert.ok(!trA.raw.includes(bHash), 'A trace 不泄漏 B hash');
  for (const s of trA.json.sources) assert.ok(!(s.artifacts || []).includes(bHash), 'A trace.sources 不混入 B');
  const anA = await anchors(F_DOG1);
  assert.ok(!anA.json.anchors.workRefs.some((x) => x.kind === 'artifact' && x.id === bHash), 'A anchors 不混入 B artifact');
  assert.ok(!anA.raw.includes('B 的照护清单') && !anA.raw.includes('B 自己的内容'), 'A anchors 不泄漏 B 正文/标题');
  // B 自己的读口：taskWork(task-r3-b) 无产物；anchors(B 的事实) workRefs 无 A 对象
  const twB = await taskWork('task-r3-b', cookieB);
  assert.equal(twB.status, 200);
  assert.deepEqual(twB.json.artifacts, [], 'B 任务材料不含 A 的产物');
  const anB = await anchors(F_B, cookieB);
  assert.equal(anB.status, 200, anB.raw.slice(0, 200));
  assert.ok(!anB.json.anchors.workRefs.some((x) => x.id === state.docHash || x.id === TASK_ID || x.id === projA.id), 'B 的 anchors 不混入 A 的任务/项目/产物');
  assert.ok(!anB.raw.includes('豆包照护清单'), 'B anchors 不泄漏 A 内容');

  // helper 层：B 显式传 A 的 taskId/projectId（越权）→ 忽略，登记为独立 artifact；来源只用 B 自己的记忆
  const bCount = allEntries(ownerB).length;
  const crossHash = 'C'.repeat(64);
  const cross = registry.registerChatArtifact({
    actor: ownerB, kind: 'document', hash: crossHash, title: '越权关联测试', filename: '越权关联测试.docx',
    downloadUrl: urlOfHash(crossHash), userText: '带豆包去洗澡', taskId: TASK_ID, projectId: projA.id,
    conversationId: 'conv-r3-b', turnId: 'r3-turn-b-cross',
  });
  assert.equal(cross.ok, true, JSON.stringify(cross));
  assert.equal(cross.registered, true);
  assert.equal(cross.entry.taskId, null, '显式越权 taskId 不被接受（不硬挂）');
  assert.equal(cross.entry.projectId, null, '显式越权 projectId 不被接受');
  assert.equal(cross.entry.taskLinkBasis, undefined);
  assert.equal(cross.entry.projectLinkBasis, undefined);
  assert.equal(allEntries(ownerB).length, bCount + 1, '仍登记为 B 的独立 artifact');
  const crossSources = cross.entry.sources || [];
  assert.ok(!crossSources.some((s) => s.type === 'task' || s.type === 'project'), '越权关联失败不编 task/project 来源');
  for (const bad of [F_DOG1, F_DOG2, F_DOG3, F_RUN]) assert.ok(!crossSources.some((s) => s.factId === bad || s.id === bad), '不引用 A 的记忆: ' + bad);
  assert.ok(crossSources.every((s) => !s.excerpt || !String(s.excerpt).includes('柯基犬豆包很粘人')), '不泄漏 A 记忆原文');
  assert.ok(!allEntries(ownerA).some((x) => x.hash === crossHash), 'A 列表不含 B 的越权测试条目');
});

// ============================================================================
// ⑧ fail-open：登记表不可读时聊天文档仍成功/可下载/回执不变；仅 console.warn；不阻断原流
// ============================================================================
test('⑧ fail-open：work-artifacts 不可读时 generate_document 仍成功、可下载、回执不变（登记失败不阻断）', async () => {
  const before = allEntries().length;
  const warns = [];
  const origWarn = console.warn;
  console.warn = (...args) => { warns.push(args.map((x) => String(x)).join(' ')); };
  const prevPath = process.env.TOMORROW_WORK_ARTIFACTS_PATH;
  // 指向一个目录（readStore 读文件会抛 EISDIR → 登记表不可读）
  process.env.TOMORROW_WORK_ARTIFACTS_PATH = dataDir;
  try {
    // helper 自身不抛错，返回 ok:false
    let helper;
    try {
      helper = registry.registerChatArtifact({
        actor: ownerA, kind: 'document', hash: 'F'.repeat(64), title: '降级 helper', filename: 'x.docx',
        downloadUrl: urlOfHash('F'.repeat(64)), userText: '随便', conversationId: 'conv-r3-failopen',
      });
    } catch (e) { assert.fail('helper 不应抛错: ' + String(e && e.message || e)); }
    assert.equal(helper.ok, false, '登记表不可读 → helper 返回 ok:false');
    assert.equal(typeof helper.code, 'string');

    const r = await chat('帮我做一份降级验证文档', {
      conversationId: 'conv-r3-failopen', turnId: 'r3-turn-failopen',
      handler: (i) => i === 1
        ? toolCall('doc-fail-1', 'generate_document', { format: 'docx', title: '降级验证清单', markdown: '# 降级验证清单\n\n- 登记表不可读时也要能下载' })
        : finalText('文档已生成，下载卡在下面。'),
    });
    assert.equal(r.status, 200, '登记失败仍 200: ' + r.raw.slice(0, 300));
    const tr = toolResultOf(r);
    assert.equal(tr && tr.data.ok, true, 'tool.result 仍 ok');
    assert.match(String(tr.data.preview), /文档已生成：降级验证清单\.docx/, '工具回执不变');
    const hash = hashFromText(r.text);
    assert.ok(hash && HASH_RE.test(hash), '下载卡仍带真实 hash');
    assert.ok(r.text.includes('【文件】降级验证清单.docx｜' + urlOfHash(hash)), '下载卡标记不变');
    const dl = await download(hash, cookieA);
    assert.equal(dl.status, 200, '登记失败不阻断下载');
    assert.ok(dl.bytes > 500);
    assert.ok(warns.some((w) => w.includes('[chat] artifact.register_failed')), 'console.warn 记录登记失败: ' + JSON.stringify(warns.slice(-3)));
  } finally {
    console.warn = origWarn;
    if (prevPath === undefined) delete process.env.TOMORROW_WORK_ARTIFACTS_PATH;
    else process.env.TOMORROW_WORK_ARTIFACTS_PATH = prevPath;
  }
  assert.equal(allEntries().length, before, '登记表恢复后也没有多出条目（失败不回填）');
});

// ============================================================================
// ⑨ helper 单测：入参校验 / 脱敏 / 显式 id 优先 / 项目名唯一 / 歧义不猜 / visual 指纹幂等
// ============================================================================
test('⑨ helper：入参校验、显式 id 优先、项目名唯一命中、歧义/短标题不猜、sources 脱敏有界、visual 指纹幂等', async () => {
  // 入参校验：不合法返回 ok:false，不抛错、不写表
  const n0 = allEntries().length;
  for (const bad of [
    {},
    { actor: ownerA, kind: 'pdf', hash: 'A'.repeat(64), downloadUrl: urlOfHash('A'.repeat(64)) },
    { actor: ownerA, kind: 'document', hash: 'short', downloadUrl: urlOfHash('A'.repeat(64)) },
    { actor: ownerA, kind: 'document', hash: 'A'.repeat(64), downloadUrl: 'https://evil.example/x' },
    { actor: '', kind: 'document', hash: 'A'.repeat(64), downloadUrl: urlOfHash('A'.repeat(64)) },
  ]) {
    let res;
    try { res = registry.registerChatArtifact(bad); } catch (e) { assert.fail('不应抛错: ' + String(e && e.message || e)); }
    assert.equal(res.ok, false, '非法入参 ok:false: ' + JSON.stringify(bad).slice(0, 120));
  }
  assert.equal(allEntries().length, n0, '非法入参不写登记表');

  // 显式 taskId 优先（原文没有任务标题）→ explicit + task 派生项目
  const exHash = 'X'.repeat(64);
  const ex = registry.registerChatArtifact({
    actor: ownerA, kind: 'document', hash: exHash, title: '显式关联测试', filename: '显式关联测试.docx',
    downloadUrl: urlOfHash(exHash), userText: '随便做一份说明', taskId: TASK_ID, conversationId: 'conv-r3-explicit',
  });
  assert.equal(ex.ok, true, JSON.stringify(ex));
  assert.equal(ex.entry.taskId, TASK_ID);
  assert.equal(ex.entry.taskLinkBasis, 'explicit');
  assert.equal(ex.entry.projectId, projA.id);
  assert.equal(ex.entry.projectLinkBasis, 'task');

  // 唯一项目名命中（原文没有任务标题）→ 只挂项目，不强行挂任务
  const pjHash = 'Y'.repeat(64);
  const pj = registry.registerChatArtifact({
    actor: ownerA, kind: 'document', hash: pjHash, title: '项目说明', filename: '项目说明.docx',
    downloadUrl: urlOfHash(pjHash), userText: '给豆包照护计划做一份说明', conversationId: 'conv-r3-proj',
  });
  assert.equal(pj.ok, true, JSON.stringify(pj));
  assert.equal(pj.entry.projectId, projA.id);
  assert.equal(pj.entry.projectLinkBasis, 'project_name_match');
  assert.equal(pj.entry.taskId, null, '项目名命中不猜任务');
  assert.equal(pj.entry.taskLinkBasis, undefined);

  // 歧义（两个等长任务标题同时出现）/ 短标题（<3 字）/ 他人任务标题 → 不猜，独立 artifact
  storeA.tasks.create({ id: 'task-r3-amb-1', name: '带豆包散步哦', status: 'pending', taskType: 'plan', createdAt: new Date().toISOString() });
  storeA.tasks.create({ id: 'task-r3-amb-2', name: '给豆包洗澡哦', status: 'pending', taskType: 'plan', createdAt: new Date().toISOString() });
  storeA.tasks.create({ id: 'task-r3-short', name: '开会', status: 'pending', taskType: 'plan', createdAt: new Date().toISOString() });
  const amb = registry.registerChatArtifact({
    actor: ownerA, kind: 'document', hash: 'Z'.repeat(64), title: '歧义文本', filename: '歧义文本.docx',
    downloadUrl: urlOfHash('Z'.repeat(64)), userText: '带豆包散步哦和给豆包洗澡哦都安排一下', conversationId: 'conv-r3-amb',
  });
  assert.equal(amb.ok, true, JSON.stringify(amb));
  assert.equal(amb.entry.taskId, null, '歧义不猜任务');
  const short = registry.registerChatArtifact({
    actor: ownerA, kind: 'document', hash: 'S'.repeat(64), title: '短标题文本', filename: '短标题文本.docx',
    downloadUrl: urlOfHash('S'.repeat(64)), userText: '明天开会讨论一下', conversationId: 'conv-r3-short',
  });
  assert.equal(short.ok, true, JSON.stringify(short));
  assert.equal(short.entry.taskId, null, '短标题（<3 字）不参与匹配');
  const foreign = registry.registerChatArtifact({
    actor: ownerB, kind: 'document', hash: 'T'.repeat(64), title: '他人标题文本', filename: '他人标题文本.docx',
    downloadUrl: urlOfHash('T'.repeat(64)), userText: '我每周三晚上去跑步', conversationId: 'conv-r3-b-foreign',
  });
  assert.equal(foreign.ok, true, JSON.stringify(foreign));
  assert.equal(foreign.entry.taskId, null, 'A 的任务对 B 不可见');
  assert.equal(foreign.entry.projectId, null);

  // sources 脱敏/有界：新记忆含手机号/邮箱/身份证 → 落在 label/excerpt 里必须脱敏，原文不落盘
  const F_SENS = saveFact(ownerA, '豆包洗澡预约电话 13812345678，邮箱 doubao@example.test，身份证 330106199001011234', { topic: '其他' });
  const mHash = 'M'.repeat(64);
  const masked = registry.registerChatArtifact({
    actor: ownerA, kind: 'document', hash: mHash, title: '预约信息清单', filename: '预约信息清单.docx',
    downloadUrl: urlOfHash(mHash), userText: '豆包洗澡预约电话 13812345678 邮箱 doubao@example.test 身份证 330106199001011234',
    conversationId: 'conv-r3-mask',
  });
  assert.equal(masked.ok, true, JSON.stringify(masked));
  assert.equal(masked.entry.taskId, null, '预约信息原文不含完整任务标题 → 独立 artifact');
  const sens = (masked.entry.sources || []).find((s) => s.type === 'memory' && s.factId === F_SENS);
  assert.ok(sens, '命中的敏感记忆进入 sources: ' + JSON.stringify((masked.entry.sources || []).map((s) => s.id)));
  const sensJson = JSON.stringify(masked.entry.sources);
  assert.ok(!sensJson.includes('13812345678'), '手机号原文不落盘');
  assert.ok(sensJson.includes('138****5678'), '手机号打码保留可读');
  assert.ok(!sensJson.includes('doubao@example.test') || sensJson.includes('d***@example.test'), '邮箱脱敏');
  assert.ok(!sensJson.includes('330106199001011234'), '身份证脱敏');
  assert.ok(masked.entry.sources.length <= artifactStore.MAX_ARTIFACT_SOURCES, 'sources ≤20');
  assert.equal(masked.entry.sourcesCount, masked.entry.sources.length);
  for (const s of masked.entry.sources) {
    if (s.label) assert.ok(s.label.length <= artifactStore.MAX_SOURCE_LABEL, 'label ≤ limit');
    if (s.excerpt) assert.ok(s.excerpt.length <= artifactStore.MAX_SOURCE_EXCERPT, 'excerpt ≤ limit');
    assert.ok(['memory', 'task', 'project', 'event', 'metric', 'unknown'].includes(s.type));
  }
  assert.equal(new Set(masked.entry.sources.map((s) => s.type + ':' + s.id)).size, masked.entry.sources.length, 'sources 去重');
  // 登记表文件里不应出现敏感原文（sources 已脱敏）
  const tableNow = fs.readFileSync(artifactStore.workArtifactsPath(process.env), 'utf8');
  assert.ok(!tableNow.includes('13812345678') && !tableNow.includes('330106199001011234'), '登记表不落敏感原文');
  assert.ok(!tableNow.includes('带上毛巾和梳子') && !tableNow.includes('今年做了很多事'), '登记表不落正文');
  assert.ok(!/<html/i.test(tableNow), '登记表不落 visual HTML');

  // visual 内容指纹：同输入同指纹；换 markdown/title 则不同
  const fp1 = registry.visualContentFingerprint({ title: 'A', subtitle: 's', markdown: '# m' });
  assert.equal(registry.visualContentFingerprint({ title: 'A', subtitle: 's', markdown: '# m' }), fp1);
  assert.equal(registry.visualContentFingerprint({ title: 'A', subtitle: 's', markdown: '# m' }).length, 64);
  assert.notEqual(registry.visualContentFingerprint({ title: 'B', subtitle: 's', markdown: '# m' }), fp1);
  assert.notEqual(registry.visualContentFingerprint({ title: 'A', subtitle: 's', markdown: '# m2' }), fp1);
  // visual 指纹幂等（B）：不同 hash、同内容 → 第二次 duplicate requestKey，不新增
  const vContent = { title: '指纹测试页面', subtitle: '', markdown: '# 指纹\n\n- 一\n- 二' };
  const vb = allEntries(ownerB).length;
  const v1 = registry.registerChatArtifact({
    actor: ownerB, kind: 'visual', hash: 'P'.repeat(64), title: vContent.title, filename: 'visual-a.html',
    downloadUrl: urlOfHash('P'.repeat(64)), previewUrl: '/api/generate/v1/artifacts/' + 'P'.repeat(64), content: vContent,
    conversationId: 'conv-r3-b-vis', userText: 'B 的指纹测试',
  });
  assert.equal(v1.ok, true, JSON.stringify(v1));
  assert.equal(v1.registered, true);
  const v2 = registry.registerChatArtifact({
    actor: ownerB, kind: 'visual', hash: 'Q'.repeat(64), title: vContent.title, filename: 'visual-b.html',
    downloadUrl: urlOfHash('Q'.repeat(64)), previewUrl: '/api/generate/v1/artifacts/' + 'Q'.repeat(64), content: vContent,
    conversationId: 'conv-r3-b-vis', userText: 'B 的指纹测试',
  });
  assert.equal(v2.ok, true, JSON.stringify(v2));
  assert.equal(v2.duplicate, true);
  assert.equal(v2.dedupe, 'requestKey');
  assert.equal(v2.entry.hash, 'P'.repeat(64), '保留首次登记条目');
  assert.equal(allEntries(ownerB).length, vb + 1, '指纹幂等只 1 条');
});
