// R7 P1-A（A3 活材料）验收测试：去固定模板截胡 → 默认模型 + 真实来源；模板显式脚手架仍可用；任务面板/版本/质量。
// 覆盖（真实 /api/chat POST + 真实 SQLite/owner authn + 脚本化模型替身，不联网、不写主仓 data/生产）：
//   ① workArtifactSpec 探针（audit materials_quality 同口径）：提案/周报/方案/评审/复盘/可视化一律不再截胡；显式模板短语命中。
//   ② materialIntentOf / V2 红队 before 探针（`给这件事列个待办计划` 不落 task；`帮我写一份周报模板` 不再误走固定模板/暴露内部口径）。
//   ③ 默认模型材料（`给带豆包去洗澡写份周报`）：模型收到「活材料规则 + 材料真实来源 brief（本人任务/相关记忆，不含无关记忆，脱敏、有界）」；
//      产物经 generate_document 登记：template=null / origin=chat.document / 来源真且相关 / manifest 一致 / 下载卡与 SSE 保持。
//   ④ 材料 markdown 后处理：重复行只留一次 / 空节删除 / 待补充占位 ≤3 / 连续空行收敛；干净输入逐字不变（R3 hash 不回归）。
//   ⑤ 更新：同主题第二轮带 docId 出新版本（文档实体版本前进）；任务面板 POST /artifacts 默认 auto key：来源没变 duplicate、
//      任务状态/新记忆变化后同标题出新版本（同 docId 版本 +1，同天不再只能一份）。
//   ⑥ 模板质量（A1 audit 口径）：非 metric 来源不在多节复用 / 无未声明空节 / gaps≤3 / manifest 一致 / 无关源=0。
// 运行（仓库根）：node --test server/tomorrow/active-materials.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r7-active-materials-'));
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
  P5_SESSION_SECRET: 'r7-active-materials-test-secret',
  TOMORROW_STATE_PATH: path.join(dir, 'state.json'),
  TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
  TOMORROW_MESSAGES_PATH: path.join(dir, 'messages.json'),
  TOMORROW_MEMORY_TOPICS: '0', TOMORROW_MEMORY_CHANGES: '0', TOMORROW_MEMORY_FTS: '0',
  TOMORROW_MEMORY_CONCEPT: '0', TOMORROW_MEMORY_CONFLICT: '0', TOMORROW_MEMORY_TASK_LINK: '0',
  TOMORROW_CALENDAR_EVENTS: '1', TOMORROW_VERIFIER: '0',
  TOMORROW_CHAT_CONTEXT_WINDOW: '16000', TOMORROW_CHAT_TOOL_LOOP: '1',
  TOMORROW_CHAT_RATE_MAX: '0', TOMORROW_CHAT_DAILY_TOKEN_BUDGET: '0', RATE_LIMIT_MAX: '1000',
  TOMORROW_CHAT_NATIVE_STREAM: '0', TOMORROW_PROMPT_PREFIX_CACHE: '0',
  REAL_MODEL_ENABLED: '1', DEEPSEEK_BASE_URL: 'https://provider.invalid', DEEPSEEK_API_KEY: 'sk-r7-active-materials-stub',
  TOMORROW_EXTRACT_MODEL: '0', REAL_OBSERVATION_ENABLED: '0',
  SCHEDULER_ENABLED: '0', ROUTINES_TICK: '0', TASK_REAPER_TICK: '0',
  GENERATE_BYPASS: '1',
});
for (const k of ['TOMORROW_DEMO_ACTOR', 'TOMORROW_CANDIDATE_PIPELINE_ENABLED', 'TOMORROW_BILLING_ENABLED', 'TOMORROW_CHAT_HANDOFF', 'TOMORROW_WORK_ARTIFACTS_PATH']) delete process.env[k];
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(process.env.LEGACY_STORE_DIR, { recursive: true });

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
const authn = await imp('server/tomorrow/authn/index.js');
const loginRoute = await imp('app/api/tomorrow/authn/login/route.js');
const projectStore = await imp('server/tomorrow/projects/projectStore.js');
const taskGraph = await imp('server/tomorrow/projects/taskGraphStore.js');
const ownerStore = await imp('server/tomorrow/authn/ownerStore.js');
const memoryMod = await imp('server/tomorrow/memory.js');
const tasksApp = await imp('server/tomorrow/application/tasks.js');
const links = await imp('server/tomorrow/application/workMemoryLinks.js');
const artifactStore = await imp('server/tomorrow/workArtifactStore.js');
const chatRoute = await imp('app/api/chat/route.js');
const artifactsRoute = await imp('app/api/tomorrow/artifacts/route.js');
const downloadRoute = await imp('app/api/generate/v1/artifacts/[hash]/route.js');
const pipeline = await imp('server/tomorrow/generate/workPipeline.js');
const replyMod = await imp('server/tomorrow/chat/reply.js');
const workActions = await imp('server/tomorrow/application/workActions.js');
const entity = await imp('server/tomorrow/documents/entityService.js');
const { readZipEntries } = await imp('server/tomorrow/documents/zip.js');
const { routeIntent, composerRoute, workArtifactSpec, materialIntentOf } = await imp('server/tomorrow/intentRouter.js');

const PASSWORD = 'r7-active-materials-pass';
const OWNER_A_USER = 'r7-a3-owner-a';
const accA = await authn.provisionAccount({ username: OWNER_A_USER, password: PASSWORD });
const accB = await authn.provisionAccount({ username: 'r7-a3-owner-b', password: PASSWORD });
assert.equal(accA.ok, true, 'provision A');
assert.equal(accB.ok, true, 'provision B');
const ownerA = accA.ownerId;
const ownerB = accB.ownerId;
const projA = projectStore.createProject(ownerA, { name: '豆包照护计划', color: '#2f6fed' });
projectStore.createProject(ownerB, { name: 'B 的私密豆包项目', color: '#ff8800' });
const mem = memoryMod.createMemoryStore();
function saveFact(actor, text, extra = {}) {
  const r = mem.save(actor, { text, scope: 'global', type: 'fact', certainty: 'stated', source: '测试夹具 · 用户说', ...extra });
  assert.equal(r.ok, true, 'saveFact: ' + JSON.stringify(r && r.code));
  return r.fact.factId;
}
const F_DOG1 = saveFact(ownerA, '豆包是只柯基，出门前 2 小时别喂太多。', { topic: '居住生活' });
const F_DOG2 = saveFact(ownerA, '带豆包去洗澡要带旧毛巾、牵引绳和疫苗本，提前 1 天预约。', { topic: '日程安排' });
const F_DOG3 = saveFact(ownerA, '豆包洗完澡要吹干，回家路上带点小零食。', { topic: '健康运动' });
const F_PHONE = saveFact(ownerA, '豆包洗澡预约电话 13812345678。', { topic: '其他' });
const F_IRREL = saveFact(ownerA, '我周五要交方案，客户催了。', { topic: '工作' });
const F_NAME = saveFact(ownerA, '我叫周远，在杭州做产品经理。', { topic: '其他' });
const F_PLAIN = saveFact(ownerA, '我喜欢喝美式不加糖。', { topic: '饮食' });
const F_B = saveFact(ownerB, 'B 的私密记忆：豆包洗澡的蓝色文件夹在抽屉里。', { topic: '其他' });

const storeA = ownerStore.storeForOwner(ownerA);
const TASK_TITLE = '带豆包去洗澡';
const TASK_ID = 'task-r7-a3-dog';
const created = storeA.tasks.create({ id: TASK_ID, taskId: TASK_ID, name: TASK_TITLE, title: TASK_TITLE, status: 'pending', taskType: 'plan', conversationId: 'conv-r7-a', createdAt: new Date().toISOString() });
assert.equal(created.ok, true, 'create task: ' + JSON.stringify(created));
const org = taskGraph.updateTaskOrganization(ownerA, TASK_ID, { projectId: projA.id });
assert.ok(org && org.ok !== false, 'task → project');
const taskLinks = links.selectRelevantMemoryRefs(ownerA, { query: '带豆包去洗澡 照护清单', now: Date.now() });
const taskLinkIds = taskLinks.map((x) => x.factId);
assert.ok(taskLinkIds.length >= 1 && taskLinkIds.length <= 3, '任务 memoryRefs 1..3');
assert.equal(taskLinkIds.includes(F_IRREL), false, '无关记忆不进任务 memoryRefs');
assert.equal(taskLinkIds.includes(F_NAME), false, '无关记忆不进任务 memoryRefs');
await tasksApp.settleChatTask(storeA, TASK_ID, TASK_TITLE, { memoryRefs: taskLinkIds, memoryLinks: taskLinks });

async function login(username) {
  const req = new Request('http://127.0.0.1:3820/api/tomorrow/authn/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch', origin: 'http://127.0.0.1:3820' },
    body: JSON.stringify({ username, password: PASSWORD }),
  });
  const res = await loginRoute.POST(req);
  const raw = await res.text();
  assert.equal(res.status, 200, 'login ' + username + ': ' + raw);
  return (res.headers.get('set-cookie') || '').split(';', 1)[0];
}
const cookieA = await login(OWNER_A_USER);

// ---------------- 模型替身（只拦截 provider.invalid；不出网） ----------------
const MODEL_URL = 'https://provider.invalid/chat/completions';
let modelCalls = 0;
let modelResponder = null;
const modelBodies = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  const u = String(url);
  if (u === MODEL_URL) {
    const body = options && typeof options.body === 'string' ? JSON.parse(options.body) : null;
    modelCalls += 1;
    modelBodies.push(body);
    // 只把“聊天轮（带 tools 的请求）”交给脚本化 responder；背景记忆维护/画像等调用回一份安全的空 JSON。
    const isChatCall = !!(body && Array.isArray(body.tools) && body.tools.length > 0);
    const r = isChatCall && modelResponder ? modelResponder(body) : finalText('{"outdated":[],"labels":[],"sections":[]}');
    if (r instanceof Response) return r;
    return Response.json(r);
  }
  assert.fail('不得真联网：' + u);
};
test.after(() => {
  globalThis.fetch = realFetch;
  try { globalThis.__todaySqlite?.close?.(); } catch { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});
const toolCallObj = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const toolCall = (id, name, args) => ({ choices: [{ message: { tool_calls: [toolCallObj(id, name, args)] } }] });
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
async function chat(text, { cookie = cookieA, conversationId = 'conv-r7-a', turnId, handler } = {}) {
  modelCalls = 0;
  modelBodies.length = 0;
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
    modelCalls, bodies: modelBodies.filter((b) => b && Array.isArray(b.tools) && b.tools.length > 0),
  };
}
// 从本轮聊天模型请求（带 tools）里取系统提示文本（排除背景记忆维护调用）。
function chatPromptOf(bodies, needle = '') {
  return (bodies || [])
    .filter((b) => !needle || JSON.stringify(b.messages || []).includes(needle))
    .map((b) => (Array.isArray(b.messages) ? b.messages : []).map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n'))
    .join('\n');
}
async function postArtifact(body) {
  const res = await artifactsRoute.POST(new Request('http://127.0.0.1:3820/api/tomorrow/artifacts', {
    method: 'POST',
    headers: { cookie: cookieA, 'content-type': 'application/json', 'x-requested-with': 'fetch', origin: 'http://127.0.0.1:3820' },
    body: JSON.stringify(body),
  }));
  const raw = await res.text();
  let json = null; try { json = JSON.parse(raw); } catch { /* ignore */ }
  return { status: res.status, json, raw };
}
async function download(hash) {
  const res = await downloadRoute.GET(new Request('http://127.0.0.1:3820/api/generate/v1/artifacts/' + hash + '?dl=1', { headers: { cookie: cookieA } }), { params: Promise.resolve({ hash }) });
  return { status: res.status, buf: Buffer.from(await res.arrayBuffer()), contentType: res.headers.get('content-type') || '' };
}
const entryOf = (hash, actor = ownerA) => artifactStore.getWorkArtifact(actor, hash).entry;
const allEntries = (actor = ownerA) => artifactStore.listWorkArtifacts(actor, { limit: 200 }).items;
const hashFromText = (text) => { const m = /\/api\/generate\/v1\/artifacts\/([A-Za-z0-9_-]{64})/.exec(String(text || '')); return m ? m[1] : null; };
const docxXml = (buf) => { const e = readZipEntries(buf).find((x) => x.name === 'word/document.xml'); return e ? e.content.toString('utf8') : ''; };

// ---------------- A1 audit 口径复算（materials_quality；只算本测试生成的产物） ----------------
const AUDIT_BLACK = /GA26|验收|测试|我替你办成了|虚构事实|开发者|回归测试/u;
const BIGRAM_STOP = new Set(['的', '了', '是', '我', '你', '他', '在', '和', '与', '及', '把', '被', '给', '带', '去', '要', '会', '有', '就', '都', '很', '还', '也', '这', '那', '个', '件']);
function bigrams(text) {
  const out = new Set();
  for (const run of String(text || '').match(/[\u4e00-\u9fa5A-Za-z0-9]+/g) || []) {
    if (run.length < 2) continue;
    for (let i = 0; i + 1 < run.length; i += 1) {
      const g = run.slice(i, i + 2);
      if (!BIGRAM_STOP.has(g)) out.add(g);
    }
  }
  return out;
}
function auditMaterialsEntry(entry, { taskTitle = null } = {}) {
  const v = [];
  const sections = Array.isArray(entry.sections) ? entry.sections : [];
  if (!sections.length) v.push('no_sections');
  const gaps = Array.isArray(entry.gaps) ? entry.gaps : [];
  if (gaps.length > 3) v.push('gap_overflow:' + gaps.length);
  // 2) 重复来源（忽略 metric:）
  const seen = new Map();
  for (const s of sections) for (const r of s.sourceRefs || []) {
    const id = String(r);
    if (id.startsWith('metric:')) continue;
    if (!seen.has(id)) seen.set(id, []);
    if (!seen.get(id).includes(s.id)) seen.get(id).push(s.id);
  }
  for (const [id, secs] of seen) if (secs.length > 1) v.push('duplicate_source:' + id + ':' + secs.join(','));
  // 3) 空节：sourceRefs 空且未声明 gap
  for (const s of sections) {
    if ((s.sourceRefs || []).length === 0 && !gaps.some((g) => g && g.sectionId === s.id)) v.push('empty_section:' + s.id);
  }
  // 6) manifest 一致
  const stored = Array.isArray(entry.sources) ? entry.sources : [];
  if (typeof entry.sourcesCount === 'number' && entry.sourcesCount !== stored.length) v.push('source_manifest_mismatch:' + entry.sourcesCount + '!=' + stored.length);
  const sourceIds = new Set();
  for (const s of stored) { for (const k of [s.id, s.factId, s.memoryId]) if (k) sourceIds.add(String(k)); }
  for (const s of sections) for (const r of s.sourceRefs || []) if (!sourceIds.has(String(r))) v.push('unlisted_source_ref:' + r);
  // 5) 无关源（A1 口径）：标题 + 关联任务标题 的 bigram 与 source.label 重合；task 额外看 id==taskId；metric 忽略；黑名单直接红
  const titleGrams = bigrams([entry.title || '', taskTitle || ''].join(' '));
  for (const s of stored) {
    const type = String(s.type || '');
    if (type === 'metric' || type === 'project' || type === 'event') continue;
    const label = String(s.label || s.excerpt || '');
    if (AUDIT_BLACK.test(label)) { v.push('unrelated_source:blacklist:' + s.id); continue; }
    if (type === 'task') {
      if (s.id === entry.taskId) continue;
      const g = bigrams(label);
      if (![...g].some((x) => titleGrams.has(x))) v.push('unrelated_source:task:' + s.id);
      continue;
    }
    const g = bigrams(label);
    if (![...g].some((x) => titleGrams.has(x))) v.push('unrelated_source:' + type + ':' + s.id);
  }
  return v;
}

// ============================================================================
// ① 单位：workArtifactSpec 探针 / 显式模板 / materialIntentOf（纯函数）
// ============================================================================
test('① workArtifactSpec：常见关键词探针全部 null（不再截胡）；显式模板/脚手架才命中', () => {
  const probes = [
    '做一份客户提案', '写本周周报', '做个方案', '评审一下这个方案', '复盘一下这周', '做一个可视化页',
    '把今天的安排做成可视化页', '生成一份客户提案文档',
    // 更贴近真实说法的探针
    '给客户提案生成一份提案文档', '给带豆包去洗澡写份周报', '给带豆包去洗澡做一份给家人看的照护安排',
    '把下周三评审做成可视化报告页', '做一份方案', '生成一份提案文档', '帮我写一份周报模板',
  ];
  for (const p of probes) assert.equal(workArtifactSpec(p), null, '关键词探针不应命中旧固定模板：' + p);
  // 显式模板（脚手架）仍命中
  assert.deepEqual(workArtifactSpec('用提案模板生成一份提案文档'), { kind: 'document', template: 'proposal' });
  assert.deepEqual(workArtifactSpec('按周报模板写一份周报'), { kind: 'document', template: 'weekly' });
  assert.deepEqual(workArtifactSpec('套固定模板做周报'), { kind: 'document', template: 'weekly' });
  assert.deepEqual(workArtifactSpec('模板：提案'), { kind: 'document', template: 'proposal' });
  assert.deepEqual(workArtifactSpec('用可视化模板把下周三评审做成可视化报告页'), { kind: 'visual', template: 'project-status' });
  assert.deepEqual(workArtifactSpec('用时间线模板做一张日程页'), { kind: 'visual', template: 'timeline' });
  assert.equal(workArtifactSpec('帮我写一份周报模板'), null, '“写一份周报模板”是把模板当交付物 → 默认模型，不套固定模板');
  // 路由正确性不回退：visual / 整理 / 复盘 → chat 或 document(page)，不是 plan/task
  assert.deepEqual([composerRoute('把今天的安排做成可视化页').route, routeIntent('把今天的安排做成可视化页').intent, routeIntent('把今天的安排做成可视化页').formatHint], ['chat', 'document', 'page']);
  assert.equal(routeIntent('做一个可视化页').intent, 'document');
  assert.equal(routeIntent('整理今天的安排').intent, 'chat');
  assert.equal(routeIntent('复盘一下这周').intent, 'chat');
  assert.equal(composerRoute('明天下午三点提醒我开会').route, 'plan');
});

test('② materialIntentOf：常见材料请求 → 默认模型材料；纯咨询/复盘/任务路由不误判', () => {
  const yes = ['做一份客户提案', '写本周周报', '做个方案', '做一个可视化页', '把今天的安排做成可视化页', '生成一份客户提案文档',
    '给带豆包去洗澡写份周报', '给带豆包去洗澡做一份给家人看的照护安排', '把下周三评审做成可视化报告页', '给这件事列个待办计划', '帮我写一份周报模板'];
  for (const t of yes) {
    const r = materialIntentOf(t, routeIntent(t));
    assert.ok(r && r.material === true, '应识别为材料请求：' + t);
    assert.equal(r.explicitTemplate || null, null, '默认不指定模板：' + t);
  }
  assert.equal(materialIntentOf('把今天的安排做成可视化页', routeIntent('把今天的安排做成可视化页')).format, 'page');
  assert.equal(materialIntentOf('评审一下这个方案', routeIntent('评审一下这个方案')), null, '审阅咨询不是生成');
  assert.equal(materialIntentOf('复盘一下这周', routeIntent('复盘一下这周')), null, '口头复盘走普通聊天，不截胡');
  assert.equal(materialIntentOf('明天下午三点提醒我开会', routeIntent('明天下午三点提醒我开会')), null, '任务/日程路由不被材料抢走');
  // 显式模板仍能被识别为 explicitTemplate（规则脚手架路径）
  assert.equal(materialIntentOf('用提案模板生成一份提案文档', routeIntent('用提案模板生成一份提案文档')).explicitTemplate, 'proposal');
});

test('③ V2 红队 before 探针：`给这件事列个待办计划` 不落 task；`帮我写一份周报模板` 不暴露内部错误/不套固定模板', async () => {
  const p1 = '给这件事列个待办计划';
  assert.equal(composerRoute(p1).route, 'chat', 'composer chat');
  assert.equal(routeIntent(p1).intent, 'chat', 'routeIntent chat');
  assert.equal(replyMod.deterministicTaskEligible(p1), false, '不再被确定性规则抢建任务（无对象）');
  const r1 = replyMod.prepareReply({ history: [{ role: 'user', content: p1 }], workMeta: { actor: 'v2-u1', turnId: 'v2-t1', conversationId: 'c1' }, toolContext: { runWorkAction: async () => ({ ok: true }) }, noTools: true });
  assert.notEqual(r1.intent.intent, 'task', '不判 task');
  assert.equal(r1.workAction, undefined, '无确定性建任务 workAction');
  assert.notEqual(r1.model.requestMode, 'rule', '不静默规则建任务');
  assert.equal(replyMod.deterministicTaskEligible('帮我记一件待办：周末带豆包去洗澡'), true, '正常显式待办仍确定性建任务');

  const p2 = '帮我写一份周报模板';
  assert.equal(workArtifactSpec(p2), null, '写一份模板 ≠ 套模板');
  const r2 = replyMod.prepareReply({ history: [{ role: 'user', content: p2 }], workMeta: { actor: 'v2-u1', turnId: 'v2-t2', conversationId: 'c1' }, toolContext: { runWorkAction: async () => ({ ok: true }) }, noTools: true });
  assert.notEqual(r2.model.requestMode, 'rule', '默认模型成文，不走固定模板管线');
  assert.equal(r2.workAction, undefined, '无规则 artifact workAction');
  assert.ok((r2.tools || []).some((t) => t && t.function && t.function.name === 'generate_document'), '给模型产物工具');
  assert.ok(r2.messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n').includes('活材料'), '注入活材料规则');
  // 空账号显式模板：失败文案要人话，不暴露 projectId/taskId/sources 等内部口径
  const r3 = await workActions.performArtifactFromText({ actor: 'r7-empty-owner', text: '用提案模板生成一份提案文档', nowMs: Date.now() });
  assert.equal(r3.ok, false);
  assert.equal(r3.code, 'artifact.no_source');
  assert.doesNotMatch(String(r3.message), /projectId|taskId|sources|artifact\.no_source/, '不暴露内部口径: ' + r3.message);
  assert.match(String(r3.message), /先记几条|短版/, '给可执行替代: ' + r3.message);
});

test('④ tidyMaterialMarkdown / materialQualityReport：只在重复/空节/缺口超限/多余空白时改；干净输入逐字不变', () => {
  const clean = '# 豆包照护清单\n\n## 出门前\n- 提前 1 天预约\n- 出门前 2 小时别喂太多\n\n## 要带的\n- 旧毛巾\n- 牵引绳\n- 疫苗本';
  assert.equal(pipeline.tidyMaterialMarkdown(clean), clean, '干净输入逐字返回（R3 hash 不回归）');
  assert.equal(pipeline.tidyMaterialMarkdown(''), '');
  const dirty = [
    '# 带豆包去洗澡 · 周报', '', '本周带豆包去洗澡。', '', '', '', '## 完成', '- 已预约周六下午', '- 已预约周六下午', '- 准备了旧毛巾',
    '', '## 卡点', '', '', '## 下周', '- 带牵引绳', '- 待补充：下周计划A', '- 待补充：下周计划B', '- 待补充：下周计划C', '- 待补充：下周计划D', '', '## 空节', '',
  ].join('\n');
  const before = pipeline.materialQualityReport(dirty, { title: '带豆包去洗澡 · 周报' });
  assert.ok(before.duplicateLines >= 1, 'before 有重复行');
  assert.ok(before.emptySections >= 1, 'before 有空节（卡点/空节）');
  assert.ok(before.gapLines >= 4, 'before 待补充 ≥4');
  const tidy = pipeline.tidyMaterialMarkdown(dirty);
  const after = pipeline.materialQualityReport(tidy, { title: '带豆包去洗澡 · 周报' });
  assert.equal(after.duplicateLines, 0, '重复行只留一次');
  assert.equal(after.emptySections, 0, '空节删除');
  assert.ok(after.gapLines <= 3, '待补充 ≤3: ' + after.gapLines);
  assert.equal((tidy.match(/已预约周六下午/g) || []).length, 1);
  assert.equal(/## 卡点/.test(tidy), false, '只有标题的空节整节去掉');
  assert.equal(/## 空节/.test(tidy), false);
  assert.ok(!/\n{4,}/.test(tidy), '连续空行收敛到 ≤2 个空行');
  assert.ok(tidy.includes('# 带豆包去洗澡 · 周报') && tidy.includes('## 完成') && tidy.includes('## 下周'));
});

test('⑤ 任务面板（public/js/tomorrow-tasks.js 材料片段）：主按钮生成合适材料 + 推荐 + 更多形态 + 版本更新（不再按天锁死）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'public/js/tomorrow-tasks.js'), 'utf8');
  assert.match(src, /生成合适材料/, '主按钮「生成合适材料」');
  assert.match(src, /id="taskMatAuto"/, '主按钮 id');
  assert.match(src, /更多形态（可选模板脚手架）/, '固定模板收进更多形态（可选脚手架）');
  assert.match(src, /推荐形态：/, '推荐形态文案');
  assert.match(src, /照护清单 \/ 行程时间线/, '带豆包类任务推荐照护清单/行程时间线');
  assert.match(src, /askChatForMaterial/, '主按钮走对话默认模型路径');
  assert.match(src, /form\.requestSubmit\(\)/, '自动提交到对话（模型 + 真实来源）');
  assert.doesNotMatch(src, /requestKey:\s*"task:"/, '不再按天写死 requestKey（同任务同日可更新版本）');
  assert.doesNotMatch(src, /MAT_TEMPLATE_LABEL\[it\.template\] \|\| it\.template \|\| ""/, '模板 null 显示为 AI 现写（不冒充模板）');
  assert.match(src, /AI 现写/, '模板 null 显示 AI 现写');
  assert.match(src, /来源没变，还是下面同一份/, 'duplicate 新语义：来源没变复用同一份');
  assert.ok(src.includes("'<div class=\"mat-tpls\">' + tplBtns + '</div></details>'"), '模板按钮只在 details（更多形态）里出现');
});

// ============================================================================
// ② 真实 /api/chat（脚本化模型）：默认模型 + 真实来源 + 后处理 + 登记/下载/SSE
// ============================================================================
const BAD_MD = [
  '# 带豆包去洗澡 · 周报', '', '本周带豆包去洗澡，已预约周六下午。', '', '', '',
  '## 完成', '- 已预约周六下午洗澡', '- 已预约周六下午洗澡', '- 提前 1 天预约', '- 准备了旧毛巾和牵引绳',
  '', '## 卡点', '', '', '## 下周', '- 带疫苗本', '- 待补充：下周计划A', '- 待补充：下周计划B', '- 待补充：下周计划C', '- 待补充：下周计划D', '', '## 空节', '',
].join('\n');
let state = {};

test('⑥ 默认模型材料链路（真实 /api/chat）：不再 rule 模板；模型收到活材料规则+真实来源 brief；登记/来源/后处理/下载/SSE', async () => {
  state.beforeEntries = allEntries().length;
  let chatSteps = 0;
  const r = await chat('给带豆包去洗澡写份周报', {
    conversationId: 'conv-r7-a', turnId: 'r7-turn-dog-1',
    handler: () => {
      chatSteps += 1;
      return chatSteps === 1
        ? toolCall('doc-w1', 'generate_document', { format: 'docx', title: '带豆包去洗澡 · 周报', markdown: BAD_MD })
        : finalText('周报做好了，下面的下载卡点开就能拿到文件。');
    },
  });
  assert.equal(r.status, 200, 'chat 200: ' + r.raw.slice(0, 300));
  assert.ok(r.modelCalls >= 1, '走了模型（不再规则模板截胡）');
  const names = r.events.map((e) => e.event).filter((n) => n !== 'heartbeat');
  assert.ok(names.includes('tool.started') && names.includes('tool.result') && names.includes('message.delta') && names.includes('turn.completed'), 'SSE 事件集合: ' + names.join(','));
  assert.ok(!names.includes('artifact.created'), '聊天 generate_document 不新增 artifact.created（R3 契约）');
  const tr = r.events.find((e) => e.event === 'tool.result');
  assert.equal(tr.data.tool, 'generate_document');
  assert.equal(tr.data.ok, true);
  // 模型提示：活材料规则 + 材料真实来源 brief（本人数据、相关、脱敏、有界）
  const prompt = chatPromptOf(r.bodies, '给带豆包去洗澡写份周报');
  assert.match(prompt, /活材料·为这件事现写/, '注入活材料规则');
  assert.match(prompt, /不套满固定章节/, '结构跟数据走');
  assert.match(prompt, /同一事实只写一次/, '去复读规则');
  assert.match(prompt, /需要你确认.*最多 3 条|最多 3 条/, '缺口集中≤3');
  const briefStart = prompt.indexOf('【材料真实来源');
  assert.ok(briefStart >= 0, '注入材料真实来源 brief');
  const brief = prompt.slice(briefStart, prompt.indexOf('【已有材料/文档', briefStart) >= 0 ? prompt.indexOf('【已有材料/文档', briefStart) : briefStart + 1800);
  assert.match(brief, /\[任务\].*带豆包去洗澡/, 'brief 含本人任务来源');
  assert.match(brief, /\[记忆\].*豆包/, 'brief 含相关记忆（主题词重合）');
  assert.match(brief, /138\*\*\*\*5678/, 'brief 脱敏手机号');
  assert.equal(brief.includes('13812345678'), false, 'brief 不含敏感原文');
  assert.equal(/周五要交方案|我叫周远|美式/.test(brief), false, 'brief 不含无关记忆（周五交方案/周远/美式）: ' + brief.slice(0, 300));
  assert.equal(coreTextOf(prompt).includes('B 的私密'), false, '不含他人账号记忆');
  // 下载卡 + 真实可下载 docx
  const hash = hashFromText(r.text);
  assert.ok(hash && /^[A-Za-z0-9_-]{64}$/.test(hash), '回执含真实 hash: ' + r.text);
  assert.ok(r.text.includes('【文件】带豆包去洗澡 · 周报.docx｜/api/generate/v1/artifacts/' + hash), '下载卡标记不变');
  const dl = await download(hash);
  assert.equal(dl.status, 200, '下载可打开');
  assert.match(dl.contentType, /wordprocessingml/, 'docx mime');
  const xml = docxXml(dl.buf);
  for (const keep of ['带豆包去洗澡', '已预约周六下午', '提前 1 天预约', '疫苗本']) assert.ok(xml.includes(keep), '真实来源内容进文档: ' + keep);
  // 后处理生效：重复行 1 次 / 待补充 ≤3 / 空节删除 / 无无关源复读
  assert.equal((xml.match(/已预约周六下午洗澡/g) || []).length, 1, '重复行只留一次');
  assert.ok((xml.match(/待补充/g) || []).length <= 3, '待补充 ≤3: ' + (xml.match(/待补充/g) || []).length);
  assert.ok(!xml.includes('下周计划D'), '超额待补充被删');
  assert.equal(xml.includes('空节'), false, '只有标题的空节删除');
  assert.equal(/周五要交方案|我叫周远/.test(xml), false, '文档不含无关记忆');
  // 登记：template=null / origin=chat.document / 来源相关 / manifest 一致 / R3 契约字段
  const entry = entryOf(hash);
  assert.ok(entry, 'work-artifacts 已登记');
  assert.equal(entry.origin, 'chat.document');
  assert.equal(entry.template, null, '默认模型材料不冒充固定模板');
  assert.equal(entry.taskId, TASK_ID, '按任务标题自动关联任务');
  assert.equal(entry.projectId, projA.id);
  assert.equal(entry.sourcesCount, entry.sources.length, 'sourcesCount == sources.length');
  assert.ok(entry.sources.length >= 2 && entry.sources.length <= artifactStore.MAX_ARTIFACT_SOURCES, '来源有界');
  const memIds = entry.sources.filter((s) => s.type === 'memory').map((s) => s.factId);
  assert.ok(memIds.length >= 1, '登记来源含真实记忆 factId');
  for (const id of [F_IRREL, F_NAME, F_PLAIN, F_B]) assert.equal(memIds.includes(id), false, '登记来源不含无关/他人记忆: ' + id);
  for (const s of entry.sources) {
    if (s.excerpt) assert.ok(s.excerpt.length <= artifactStore.MAX_SOURCE_EXCERPT);
    if (s.label) assert.ok(s.label.length <= artifactStore.MAX_SOURCE_LABEL);
  }
  const refs = entry.sections[0].sourceRefs;
  const sourceIds = new Set(entry.sources.map((s) => s.factId || s.id));
  for (const ref of refs) assert.ok(sourceIds.has(ref), 'sourceRefs 都能在 sources 里反查: ' + ref);
  assert.deepEqual(auditMaterialsEntry(entry, { taskTitle: TASK_TITLE }), [], '新模型产物满足 audit materials_quality 口径');
  state = { ...state, hash, title: '带豆包去洗澡 · 周报', docId: entry.docId };
  assert.ok(state.docId, '有文档实体 docId');
});

test('⑦ 更新版本：同主题第二轮带 docId 出新版本（实体版本前进，新 hash 可下载；R7.1 D6 新版本进列表/任务材料，旧 hash 仍可下载）', async () => {
  const beforeCount = allEntries().length;
  await new Promise((r) => setTimeout(r, 20)); // 时间戳前进：列表按 createdAt 倒序 → 最新在前
  let chatSteps = 0;
  const r = await chat('把带豆包去洗澡的周报更新一下，加上最新进展', {
    conversationId: 'conv-r7-a', turnId: 'r7-turn-dog-2',
    handler: (body) => {
      chatSteps += 1;
      if (chatSteps !== 1) return finalText('已按最新进展更新到第 2 版，下载卡在下面。');
      const prompt = (body && Array.isArray(body.messages) ? body.messages : []).map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n');
      const docIdMatch = /docId=(doc-[a-z0-9-]+)/.exec(prompt);
      assert.ok(docIdMatch, '更新轮 prompt 带已有材料 docId');
      assert.equal(docIdMatch[1], state.docId, 'prompt 里的 docId 是上一版同一文档');
      return toolCall('doc-w2', 'generate_document', {
        format: 'docx', title: state.title, docId: docIdMatch[1],
        markdown: '# 带豆包去洗澡 · 周报\n\n## 最新进展\n- 周六已到店洗澡，全程顺利\n- 回家路上带了小零食\n\n## 需要你确认\n- 下次洗澡时间要不要提前 1 天预约？',
      });
    },
  });
  assert.equal(r.status, 200, r.raw.slice(0, 300));
  assert.ok(r.modelCalls >= 1, '更新轮走模型');
  const prompt = chatPromptOf(r.bodies, '把带豆包去洗澡的周报更新一下');
  assert.match(prompt, /已有材料\/文档/, '更新轮 prompt 列出已有材料');
  assert.match(prompt, /活材料·更新\/换一版|更新\/换一版/, '更新轮注入更新规则');
  const newHash = hashFromText(r.text);
  assert.ok(newHash && newHash !== state.hash, '新版本新 hash');
  const dl = await download(newHash);
  assert.equal(dl.status, 200, '新版本可下载');
  assert.ok(docxXml(dl.buf).includes('最新进展'));
  const docs = entity.listDocuments({ owner: ownerA });
  const doc = docs.items.find((d) => d.docId === state.docId);
  assert.ok(doc, '文档实体存在');
  const docVersion = Number(doc.currentVersion || doc.version || doc.latestVersion || (Array.isArray(doc.versions) ? doc.versions.length : 0));
  assert.ok(docVersion >= 2, '实体版本前进: ' + JSON.stringify({ keys: Object.keys(doc), v: docVersion }));
  // R7.1 D6：新版本必须进登记表/列表/任务材料（不再“下载得到但不在列表”）；旧版本行保留、旧 hash 仍可下载。
  assert.equal(allEntries().length, beforeCount + 1, 'D6：同 docId 聊天新版本新增 1 行登记');
  const newEntry = entryOf(newHash);
  assert.ok(newEntry, '新版本 hash 已登记');
  assert.equal(newEntry.docId, state.docId, '新版本同 docId');
  assert.ok(Number(newEntry.docVersion) >= 2, '新版本 docVersion 前进');
  assert.equal(newEntry.taskId, TASK_ID, '新版本仍关联任务');
  assert.equal(entryOf(state.hash).hash, state.hash, '原登记条目 hash 不被覆盖（旧版本保留）');
  assert.equal((await download(state.hash)).status, 200, '旧 hash 仍可下载（版本历史可回溯）');
  const listed = pipeline.listOwnerArtifacts(ownerA, { taskId: TASK_ID, limit: 50 }).items;
  assert.ok(listed.some((x) => x.hash === newHash), '新版本进入任务材料列表');
  assert.equal(listed[0].hash, newHash, '任务材料最新一项=新版本');
  assert.ok(listed.some((x) => x.hash === state.hash), '旧版本仍在任务材料列表（历史可查）');
  const listedAll = pipeline.listOwnerArtifacts(ownerA, { limit: 100 }).items;
  assert.ok(listedAll.some((x) => x.hash === newHash), '新版本进入 /api/tomorrow/artifacts 列表');
});

test('⑧ 任务面板 POST /api/tomorrow/artifacts（模板脚手架）：默认 auto key——来源没变 duplicate；任务有新进展/新记忆后同标题出新版本（同天可多份）', async () => {
  const body = { kind: 'document', template: 'weekly', title: '带豆包去洗澡 · 周报', taskId: TASK_ID, projectId: projA.id };
  const first = await postArtifact(body);
  assert.equal(first.status, 201, '面板首次生成 201: ' + first.raw.slice(0, 240));
  assert.equal(first.json.template, 'weekly');
  assert.equal(first.json.taskId, TASK_ID);
  assert.equal(first.json.projectId, projA.id);
  assert.match(first.json.hash, /^[A-Za-z0-9_-]{64}$/);
  assert.ok(first.json.docId, '模板产物也有文档实体 docId');
  const firstHash = first.json.hash;
  const firstDocId = first.json.docId;
  const firstEntry = entryOf(firstHash);
  assert.equal(firstEntry.template, 'weekly');
  assert.equal(firstEntry.gaps.length, 0, '周报只有 1 个任务：短周报，无“待补充”硬凑');
  assert.equal(firstEntry.sourcesCount, firstEntry.sources.length);
  assert.deepEqual(auditMaterialsEntry(firstEntry, { taskTitle: TASK_TITLE }), [], '模板 weekly 产物满足 audit 口径');
  const firstXml = docxXml((await download(firstHash)).buf);
  assert.equal((firstXml.match(/待补充/g) || []).length, 0, '周报无待补充占位');
  assert.ok(!firstXml.includes('卡点'), '没卡点不硬列卡点');

  // 同请求、来源没变 → duplicate 复用同一份（幂等只用于相同请求+来源未变）
  const same = await postArtifact(body);
  assert.equal(same.status, 200, '重复请求 200 duplicate');
  assert.equal(same.json.duplicate, true);
  assert.equal(same.json.hash, firstHash);
  // beforeEntries +1（⑥模型首版）+1（⑦同 docId 新版本登记，D6）+1（⑧模板首次）；duplicate 不再新增
  assert.equal(allEntries().length, state.beforeEntries + 3, '无新增（模型首版 + 模型新版本 + 模板首次）');

  // 任务有了新进展（标完成）+ 新记忆 → 同标题再次生成 → 新版本（同 docId，版本前进；不再当天卡死）
  storeA.tasks.update(TASK_ID, { disposition: 'done' });
  saveFact(ownerA, '带豆包去洗澡回来已经吹干，下次记得提前 1 天预约。', { topic: '日程安排' });
  const beforeCount = allEntries().length;
  const updated = await postArtifact(body);
  assert.equal(updated.status, 201, '来源变化后再次生成 201: ' + updated.raw.slice(0, 240));
  assert.notEqual(updated.json.hash, firstHash, '来源变了 → 新 hash（新版本）');
  assert.equal(updated.json.docId, firstDocId, '同标题文档实体 → 同一 docId');
  assert.ok(Number(updated.json.docVersion) >= 2, '版本前进: ' + updated.json.docVersion);
  assert.equal(allEntries().length, beforeCount + 1, '新增 1 条新版本登记');
  const updatedEntry = entryOf(updated.json.hash);
  assert.equal(updatedEntry.template, 'weekly');
  assert.equal(updatedEntry.gaps.length, 0);
  assert.deepEqual(auditMaterialsEntry(updatedEntry, { taskTitle: TASK_TITLE }), [], '更新后的模板产物仍满足 audit 口径');
  const updatedXml = docxXml((await download(updated.json.hash)).buf);
  assert.ok(updatedXml.includes('已完成') && updatedXml.includes('带豆包去洗澡'), '新进展进新版本');
  assert.ok(!/周五要交方案|我叫周远/.test(updatedXml), '不含无关来源');
  assert.ok((updatedXml.match(/待补充/g) || []).length <= 3, '缺口 ≤3');

  // 可视化模板（project-status）在任务完成后：kpi/status 有内容、risks 缺口声明；满足 audit 口径
  const vis = await postArtifact({ kind: 'visual', template: 'project-status', title: '带豆包去洗澡 · 进展看板', taskId: TASK_ID, projectId: projA.id });
  assert.equal(vis.status, 201, '可视化模板 201: ' + vis.raw.slice(0, 240));
  const visEntry = entryOf(vis.json.hash);
  assert.equal(visEntry.kind, 'visual');
  assert.ok(visEntry.gaps.length <= 3);
  assert.deepEqual(auditMaterialsEntry(visEntry, { taskTitle: TASK_TITLE }), [], '模板 project-status 产物满足 audit 口径');
  const visHtml = (await download(vis.json.hash)).buf.toString('utf8');
  assert.ok(visHtml.includes('任务概况') && visHtml.includes('风险与缺口'), '真实区块仍在');
  assert.ok(visHtml.includes('带豆包去洗澡'), '真实任务进页面');
  assert.ok(!/周五要交方案|我叫周远/.test(visHtml), '可视化页不含无关来源');

  state = { ...state, firstHash, firstDocId };
});

test('⑨ 显式模板链路（rule artifact）仍可用且人话失败文案；普通聊天/任务不被截胡', async () => {
  // 显式模板仍走规则（不调模型）
  const r = await chat('用提案模板给带豆包去洗澡做一份提案文档', {
    conversationId: 'conv-r7-a', turnId: 'r7-turn-explicit-1',
    handler: () => finalText('不应调用模型'),
  });
  assert.equal(r.status, 200, r.raw.slice(0, 240));
  assert.equal(r.modelCalls, 0, '显式模板→规则管线不调模型');
  void docxXml;
  const ev = r.events.find((e) => e.event === 'artifact.created');
  assert.ok(ev, '规则分支仍发 artifact.created 事件');
  assert.equal(ev.data.template, 'proposal');
  assert.equal(ev.data.kind, 'document');
  const entry = entryOf(ev.data.hash);
  assert.equal(entry.template, 'proposal');
  assert.ok(entry.gaps.length <= 3, '缺口集中≤3');
  assert.deepEqual(auditMaterialsEntry(entry, { taskTitle: TASK_TITLE }), [], '显式模板产物满足 audit 口径');

  // 空账号显式模板：经聊天规则分支返回人话提示（不暴露内部口径、不落产物）
  const emptyRes = await workActions.performArtifactFromText({ actor: 'r7-empty-owner-2', text: '用提案模板生成一份提案文档', nowMs: Date.now() });
  assert.equal(emptyRes.ok, false);
  assert.equal(emptyRes.code, 'artifact.no_source');
  assert.doesNotMatch(emptyRes.message, /projectId|taskId|sources/);
  assert.match(emptyRes.message, /先记几条|短版/);
});

// ============================================================================
// ③ R7.1 B3：D5 客户版提案（gaps 一致 / 待补≤3 / 无空表 / 无数据短稿）+ 星期时区 + D6 新版本登记
// ============================================================================
const CLIENT_MD_HEAD = [
  '# 客户提案（客户版）· 12月15日（周一）', '',
  '## 一、问题', '此段待补', '',
  '## 二、方案与结果', '- 方案要点：待补', '- 预期结果：**待补**', '- 风险：待补', '',
  '## 三、报价表', '| 版本 | 报价 | 周期 |', '| --- | --- | --- |', '| 基础版 | 待补 | 待补 |', '| 标准版 | 待补 | 待补 |', '| 尊享版 | 待补 | 待补 |', '| 备注 | 待补 | 待补 |', '',
  '## 四、案例', '- 案例一：待补', '- 案例二：待补', '- 案例三：待补', '- 案例四：待补', '- 案例五：待补', '- 案例六：待补', '',
  '## 五、交付周期表', '| 阶段 | 时间 | 负责人 |', '| --- | --- | --- |', '| 启动 | 待补 | 待补 |', '| 设计 | 待补 | 待补 |', '| 开发 | 待补 | 待补 |', '| 验收 | 待补 | 待补 |', '| 上线 | 待补 | 待补 |', '| 维护 | 待补 | 待补 |', '',
  '## 六、下一步', '- 确认报价与案例', '',
].join('\n');

test('⑩ R7.1 D5：客户版提案 23 处「待补」→ 缺口 ≤3 集中「需要你确认」、无空表/逐格待补、gaps 与正文一致；全无数据→短稿', () => {
  const raw = CLIENT_MD_HEAD;
  const beforeMarkers = (raw.match(/待补/g) || []).length;
  assert.ok(beforeMarkers >= 20, 'fixture 至少 20+ 处待补: ' + beforeMarkers);
  const { markdown: tidy, gaps, gapCount } = pipeline.tidyMaterialMarkdownWithGaps(raw, { title: '客户提案（客户版）' });
  assert.equal((tidy.match(/待补/g) || []).length, 0, '处理后不再出现「待补」占位');
  const mainPart = tidy.split('## 需要你确认')[0];
  assert.ok(!/^\s*\|.*\|\s*$/m.test(mainPart), '无残留空表格/逐格待补表');
  assert.equal((tidy.match(/## 需要你确认/g) || []).length, 1, '唯一「需要你确认」节');
  const confirmBody = tidy.split('## 需要你确认')[1] || '';
  const bullets = confirmBody.split('\n').filter((l) => l.trim().startsWith('-'));
  assert.ok(bullets.length >= 1 && bullets.length <= 3, '需要确认 ≤3 条: ' + bullets.length);
  assert.equal(gapCount, bullets.length, 'gaps 与正文条数一致');
  assert.equal(gaps.length, bullets.length);
  assert.ok(gaps.every((g) => g.sectionId === 'needs-confirm' && /需你确认/.test(g.need)));
  const rep = pipeline.materialQualityReport(tidy, { title: '客户提案（客户版）' });
  assert.equal(rep.emptySections, 0, '无空节');
  assert.equal(rep.duplicateLines, 0, '无复读');
  assert.equal(rep.gapLines, bullets.length, '质量报表缺口数=实际缺口');
  assert.ok(tidy.includes('确认报价与案例'), '真实内容保留');
  // 干净输入逐字不变（D5 不破坏 R3 hash 恒等）
  const clean = '# 客户周报\n\n## 本周进展\n- 完成方案评审\n- 交付客户确认';
  assert.equal(pipeline.tidyMaterialMarkdown(clean), clean);
  // 全占位文档 → 精简诚实稿（不是空壳/空表/大片待补）
  const allGap = '# 客户提案（客户版）\n\n## 报价\n此段待补\n\n## 案例\n- 待补\n\n## 交付周期\n| 阶段 | 时间 |\n| --- | --- |\n| 启动 | 待补 |';
  const r2 = pipeline.tidyMaterialMarkdownWithGaps(allGap, { title: '客户提案（客户版）' });
  assert.ok(r2.gapCount >= 1 && r2.gapCount <= 3);
  assert.ok(r2.markdown.includes('需要你确认'));
  assert.ok(!/待补/.test(r2.markdown));
  assert.ok(!/^\s*\|/m.test(r2.markdown), '无表格残留');
  assert.ok(r2.markdown.includes('当前来源里还没有可直接引用的具体内容'), '全无数据→精简诚实稿');
  assert.equal(r2.gaps.length, r2.gapCount);
});

test('⑪ R7.1 星期时区：2026-12-15=周二；PST 环境下标题/正文/生成时间仍按 Asia/Shanghai', async () => {
  const t = Date.parse('2026-12-15T00:30:00+08:00');
  const cases = [
    ['今日安排 · 12月15日（周一）', '今日安排 · 12月15日（周二）'],
    ['今天的安排 · 12月15日 周一', '今天的安排 · 12月15日 周二'],
    ['周报 2026年12月15日（星期一）', '周报 2026年12月15日（星期二）'],
    ['排期 2026-12-15 周一', '排期 2026-12-15 周二'],
    ['12-15 周一', '12-15 周二'],
    ['12月16日（周三）', '12月16日（周三）'],
    ['12月19日（周六）', '12月19日（周六）'],
    ['2027年1月1日（周四）', '2027年1月1日（周五）'], // 跨年取最近年：2027-01-01 周五
  ];
  for (const [input, want] of cases) assert.equal(pipeline.correctShanghaiWeekdays(input, t), want, input);
  // 子进程强制 PST（本机测试环境）：机器本地日是 12-14，但生成端一律 Asia/Shanghai（12-15=周二）
  const script = [
    "const t=Date.parse('2026-12-15T00:30:00+08:00');",
    "const wp=await import('./server/tomorrow/generate/workPipeline.js');",
    "const wt=await import('./server/tomorrow/workTime.js');",
    "const bd=await import('./server/tomorrow/businessDay.js');",
    "console.log('__R__'+JSON.stringify({tz:Intl.DateTimeFormat().resolvedOptions().timeZone,localDay:new Date(t).getDate(),fixed:wp.correctShanghaiWeekdays('12月15日（周一）',t),when:wt.humanWhen('2026-12-15T09:00:00+08:00'),now:bd.modelNowText(t)}));",
  ].join('');
  const outRaw = execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: ROOT, env: { ...process.env, TZ: 'America/Los_Angeles' }, encoding: 'utf8' });
  const line = outRaw.split('\n').find((l) => l.startsWith('__R__'));
  assert.ok(line, 'child output: ' + outRaw.slice(0, 300));
  const out = JSON.parse(line.slice(5));
  assert.equal(out.tz, 'America/Los_Angeles');
  assert.equal(out.localDay, 14, 'PST 本地仍是 12-14（证明环境确实是 PST）');
  assert.equal(out.fixed, '12月15日（周二）', 'PST 下 12月15日 仍是周二');
  assert.match(out.when, /12月15日（周二）/);
  assert.match(out.now, /2026-12-15 00:30 周二/);
  // 模板产物：标题/正文/filename/生成时间按上海时区（当前测试进程即 PST 环境）
  const ev = await (await imp('server/tomorrow/calendar/eventStore.js')).insertScheduleEvent(ownerA, { title: '带豆包去洗澡', start: '2026-12-15T09:00:00+08:00', allDay: false, reminders: [] });
  assert.ok(ev && ev.id, 'seed event 12-15 09:00');
  const vis = await pipeline.generateWorkArtifact({ actor: ownerA, nowMs: t, request: { kind: 'visual', template: 'timeline', title: '今天的安排 · 12月15日 周一', projectId: projA.id, requestKey: 'r71-weekday-visual' } });
  assert.equal(vis.ok, true, 'timeline 生成: ' + JSON.stringify({ code: vis.code, message: vis.message }));
  assert.equal(vis.title, '今天的安排 · 12月15日 周二', '标题星期校正');
  const visHtml = (await download(vis.hash)).buf.toString('utf8');
  assert.ok(visHtml.includes('12月15日（周二）'), '正文日程按上海时区周二: ' + (visHtml.match(/12月15日[^<，。]{0,10}/) || [''])[0]);
  assert.ok(!/12月15日[^<]{0,8}(?:周一|星期一)/.test(visHtml), '页面无 12月15日 周一');
  assert.ok(visHtml.includes('2026-12-15 00:30（Asia/Shanghai）'), '生成时间按上海时区显示（非 UTC 12-14）');
  assert.ok(!visHtml.includes('2026-12-14T16:30'), '不显示 UTC 日期');
  const doc = await pipeline.generateWorkArtifact({ actor: ownerA, nowMs: t, request: { kind: 'document', template: 'weekly', title: '周报 · 12月15日（周一）', taskId: TASK_ID, projectId: projA.id, requestKey: 'r71-weekday-doc' } });
  assert.equal(doc.ok, true, 'weekly 生成: ' + JSON.stringify({ code: doc.code, message: doc.message }));
  assert.equal(doc.title, '周报 · 12月15日（周二）', 'docx 标题星期校正');
  assert.ok(String(doc.filename).includes('12月15日（周二）') && !String(doc.filename).includes('周一'), 'docx filename 按上海星期: ' + doc.filename);
  const docXml = docxXml((await download(doc.hash)).buf);
  assert.ok(!/12月15日[^<]{0,8}(?:周一|星期一)/.test(docXml), 'docx 正文无错误星期');
  assert.ok(docXml.includes('2026-12-15 00:30（Asia/Shanghai）'), 'docx 生成时间按上海时区显示');
});

test('⑫ R7.1 D5+D6 端到端（真实 /api/chat）：把客户提案改成给客户看的版本 → 缺口≤3/无待补/无空表；回复数字对账；星期二；新版本入列表', async () => {
  const beforeCount = allEntries().length;
  let steps = 0;
  const r = await chat('把客户提案改成给客户看的版本', {
    conversationId: 'conv-r7-a', turnId: 'r7-turn-client-ver',
    handler: () => {
      steps += 1;
      return steps === 1
        ? toolCall('doc-client-1', 'generate_document', { format: 'docx', title: '客户提案（客户版）· 12月15日（周一）', markdown: CLIENT_MD_HEAD })
        : finalText('客户版做好了：《客户提案（客户版）· 12月15日（周一）.docx》。还空着五处待补。');
    },
  });
  assert.equal(r.status, 200, r.raw.slice(0, 240));
  assert.ok(r.modelCalls >= 1, '改写说法走默认模型材料路径');
  const prompt = chatPromptOf(r.bodies, '把客户提案改成给客户看的版本');
  assert.match(prompt, /活材料/, '「改成/给客户看」也注入活材料规则（materialIntentOf 补动词）');
  const tr = r.events.find((e) => e.event === 'tool.result');
  assert.equal(tr && tr.data && tr.data.tool, 'generate_document');
  assert.equal(tr.data.ok, true);
  const hash = hashFromText(r.text);
  assert.ok(hash && /^[A-Za-z0-9_-]{64}$/.test(hash), '回执含真实 hash');
  // 回复数字对账：模型说「五处」，实际缺口 3 → 追加确定性更正
  assert.match(r.text, /更正：缺的信息共 3 处/, '回复数字与正文对账: ' + r.text.slice(-180));
  assert.match(r.text, /更正：12月15日是周二/, '回复里错误星期也被更正');
  const dl = await download(hash);
  assert.equal(dl.status, 200);
  const xml = docxXml(dl.buf);
  assert.equal((xml.match(/待补/g) || []).length, 0, '正文不再有「待补」');
  assert.equal((xml.match(/需要你确认/g) || []).length, 1, '唯一「需要你确认」节');
  assert.equal((xml.match(/需你确认（来源里没有可核对的内容）/g) || []).length, 3, '正文 3 条需你确认');
  assert.ok(!/12月15日[^<]{0,8}(?:周一|星期一)/.test(xml), '正文/标题无周一');
  assert.ok(xml.includes('12月15日（周二）'), '标题/正文星期二');
  const entry = entryOf(hash);
  assert.ok(entry, '客户版已登记');
  assert.equal(entry.title, '客户提案（客户版）· 12月15日（周二）', '登记标题星期已校正');
  assert.ok(String(entry.filename).includes('周二') && !String(entry.filename).includes('周一'), 'docx 文件名按上海星期: ' + entry.filename);
  assert.equal(entry.gaps.length, 3, 'entry.gaps = 实际缺口');
  assert.ok(entry.gaps.every((g) => g.sectionId === 'body' && /需你确认/.test(g.need)), 'gaps 集中在正文缺口（sectionId=body，与登记节一致）');
  assert.equal((xml.match(/需你确认（来源里没有可核对的内容）/g) || []).length, entry.gaps.length, 'gaps 条数=正文条数');
  assert.deepEqual(auditMaterialsEntry(entry, { taskTitle: '' }), [], '客户版满足 audit 口径（gaps≤3/无空节/无无关源）');
  assert.equal(allEntries().length, beforeCount + 1, '新客户版登记 1 条（D6 可追溯）');
  const listed = pipeline.listOwnerArtifacts(ownerA, { limit: 100 }).items;
  assert.ok(listed.some((x) => x.hash === hash), '客户版进 /api/tomorrow/artifacts 列表');
});

function coreTextOf(prompt) {
  // 只取材料 brief 段（避免把全局记忆画像里的其它事实误当成 brief 泄漏）
  const i = String(prompt || '').indexOf('【材料真实来源');
  return i >= 0 ? String(prompt).slice(i, i + 1800) : '';
}
