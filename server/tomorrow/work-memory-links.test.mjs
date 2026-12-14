// P1-D 记忆 ↔ 工作 写入侧链接测试（2026-12-14）
// 隔离：临时 STORE_DATA_DIR + 临时 authn.sqlite + 临时 sqlite（不碰主仓 data / 生产数据）；不调模型（REAL_MODEL_ENABLED=0）。
// 覆盖：
//   ① selectRelevantMemoryRefs：真实 factId 来源（词面命中）、topN 有界、仅本人 active fact（排除污染/失效/被取代/过期/taboo）、确定性/幂等；
//   ② 任务写入：createChatTask 同口径（tasks.create + settleChatTask）→ task.result.memoryRefs/memoryLinks 落盘 → taskWork/trace/anchors workRefs 可见；
//   ③ 产物写入：work-artifacts.sources 明细落盘（有界/脱敏/factId）；未被 section 引用的来源也能被 trace.sources 反查；sections[].sourceRefs 仍可用；
//   ④ chat 产物/任务上下文：完整唯一任务标题命中 → taskId/projectId 自动关联 + taskLinkBasis 留痕；歧义/短标题不猜；
//   ⑤ agentTask：显式 linkedTaskId/projectId 落盘 + 公开投影；taskWork/trace/project work/agentTask 锚点均接上（不再只靠 conversationId）；
//   ⑥ 幂等：同请求产物 duplicate 不重复登记/明细不重复堆；任务重复收口不重复；anchors workRefs 不重复；
//   ⑦ owner 隔离：检索/任务 work/产物/锚点/agentTask 全按本人过滤；跨 owner 404 且不泄漏。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-memory-links-'));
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
  P5_SESSION_SECRET: 'work-memory-links-test-secret',
  TOMORROW_MEMORY_TOPICS: '0',
  TOMORROW_MEMORY_CHANGES: '0',
  TOMORROW_MEMORY_FTS: '0',
  TOMORROW_MEMORY_CONCEPT: '0',
  TOMORROW_MEMORY_CONFLICT: '0',
  GENERATE_BYPASS: '1',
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
const artifactStore = await imp('server/tomorrow/workArtifactStore.js');
const workMemory = await imp('server/tomorrow/application/workMemory.js');
const tasksApp = await imp('server/tomorrow/application/tasks.js');
const links = await imp('server/tomorrow/application/workMemoryLinks.js');
const taskWorkRoute = await imp('app/api/tomorrow/tasks/[taskId]/work/route.js');
const projectWorkRoute = await imp('app/api/tomorrow/projects/[projectId]/work/route.js');
const traceRoute = await imp('app/api/tomorrow/work/trace/route.js');
const anchorsRoute = await imp('app/api/tomorrow/memory/[id]/anchors/route.js');

const A = 'p1d-owner-a';
const B = 'p1d-owner-b';
const PASSWORD = 'p1d-fixture-pass-2026';
const NOW = Date.parse('2026-12-14T10:00:00+08:00');
const must = (r, what) => assert.equal(r.ok, true, what + ': ' + JSON.stringify({ code: r && r.code, message: r && r.message, reason: r && r.reason }));

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

// ---------- 种子 ----------
const accA = await authn.provisionAccount({ username: A, password: PASSWORD });
const accB = await authn.provisionAccount({ username: B, password: PASSWORD });
assert.equal(accA.ok, true, 'provision A: ' + JSON.stringify(accA));
assert.equal(accB.ok, true, 'provision B');
const ownerA = accA.ownerId;
const ownerB = accB.ownerId;
const projA = projects.createProject(ownerA, { name: '豆包照护计划', color: '#2f6fed' });
const projB = projects.createProject(ownerB, { name: 'B 的私密豆包项目', color: '#ff8800' });
assert.ok(projA && projA.id && projB && projB.id, 'projects seeded');

const mem = memoryMod.createMemoryStore();
function saveFact(actor, text, extra = {}) {
  const r = mem.save(actor, { text, scope: 'global', type: 'fact', certainty: 'stated', source: '测试夹具 · 用户说', ...extra });
  must(r, 'saveFact: ' + text.slice(0, 20));
  return r.fact.factId;
}
const F_DOG1 = saveFact(ownerA, '用户养的柯基犬豆包很粘人。', { topic: '居住生活', source: '对话 · 你说的' });
const F_DOG2 = saveFact(ownerA, '我叫周远，在杭州做产品经理，养了一只柯基叫豆包', { topic: '其他' });
const F_DOG3 = saveFact(ownerA, '周末要带豆包去宠物店洗澡', { topic: '日程安排' });
const F_DOG4 = saveFact(ownerA, '豆包下个月要去打疫苗', { topic: '健康运动' });
const F_DOG5 = saveFact(ownerA, '豆包洗澡预约电话 13812345678，邮箱 doubao@example.test，身份证 330106199001011234', { topic: '其他' });
const F_RUN = saveFact(ownerA, '我每周三晚上去跑步', { topic: '健康运动' });
const F_PLAIN = saveFact(ownerA, '我喜欢喝美式不加糖', { topic: '饮食' });
const F_POLLUTION = saveFact(ownerA, '我替你办成了：已把豆包照护清单发到微信');
const F_TO_BE_SUPERSEDED = saveFact(ownerA, '豆包以前住在城西');
const F_SUPERSEDED = F_TO_BE_SUPERSEDED;
const sup = mem.supersedeByStatement(ownerA, [{ factId: F_TO_BE_SUPERSEDED, reason: '测试：被新说法取代' }], { text: '豆包现在住在城东', at: NOW });
must(sup, 'supersede fact');
const tabooSaved = mem.saveAs('chat', ownerA, { text: '别再提豆包洗澡的事', type: 'taboo', scope: 'global', certainty: 'stated', source: '测试夹具' });
assert.equal(tabooSaved.ok, true, 'save taboo: ' + JSON.stringify(tabooSaved));
const F_TABOO = tabooSaved.fact && tabooSaved.fact.factId;
const F_B = saveFact(ownerB, 'B 的私密记忆：豆包的蓝色文件夹在抽屉里');

const storeA = ownerStore.storeForOwner(ownerA);
const storeB = ownerStore.storeForOwner(ownerB);
const USER_TEXT = '提醒我周末带豆包去洗澡，另外帮我给豆包做一份照护清单';
const TASK_TITLE = '周末带豆包去洗澡';
const TASK_ID = 'task-p1d-a-1';

// ① 相关记忆（本轮原文检索命中）
const topLinks = links.selectRelevantMemoryRefs(ownerA, { query: USER_TEXT, now: NOW });
const topIds = topLinks.map((x) => x.factId);
assert.ok(topIds.length >= 1 && topIds.length <= 3, 'topN 1..3: ' + topIds.length);
for (const bad of [F_POLLUTION, F_SUPERSEDED, F_TABOO, F_B, F_PLAIN]) assert.ok(!topIds.includes(bad), '不得含污染/失效/被取代/taboo/无关/他人记忆: ' + bad);
for (const id of topIds) assert.ok([F_DOG1, F_DOG2, F_DOG3, F_DOG4, F_DOG5].includes(id), '只来自真实豆包事实: ' + id);
assert.equal(new Set(topIds).size, topIds.length, 'factId 去重');
for (const x of topLinks) {
  assert.ok(x.label && x.excerpt && x.excerpt.length <= 200 && x.label.length <= 80, '明细 label/excerpt 有界');
  assert.equal(x.matchedBy, 'memory_search_lexical');
}

// ② 任务写入（与 chat route createTask 相同原语：tasks.create + settleChatTask）→ result.memoryRefs/memoryLinks 落盘
const created = storeA.tasks.create({ id: TASK_ID, taskId: TASK_ID, name: TASK_TITLE, title: TASK_TITLE, status: 'queued', taskType: 'plan', conversationId: 'conv-p1d-a', createdAt: new Date(NOW - 5000).toISOString() });
must(created, 'create task');
const org = taskGraph.updateTaskOrganization(ownerA, TASK_ID, { projectId: projA.id });
assert.ok(org && org.ok !== false, 'task → project: ' + JSON.stringify(org));
await tasksApp.settleChatTask(storeA, TASK_ID, TASK_TITLE, { memoryRefs: topIds, memoryLinks: topLinks });
const taskAfter = storeA.tasks.get(TASK_ID);
assert.equal(taskAfter.result.memoryRefs.length, topIds.length, 'result.memoryRefs 落盘');
assert.deepEqual(taskAfter.result.memoryRefs, topIds, 'memoryRefs 保序');
assert.equal(taskAfter.result.memoryLinks.length, topIds.length, 'result.memoryLinks 明细落盘');
assert.equal(taskAfter.result.memoryLinks[0].factId, topIds[0]);
// 重复收口（同任务）→ 不重复堆、不改写既有 result
const beforeRerun = JSON.stringify(storeA.tasks.get(TASK_ID).result);
const rerun = await tasksApp.settleChatTask(storeA, TASK_ID, TASK_TITLE, { memoryRefs: topIds, memoryLinks: topLinks });
const afterRerun = JSON.stringify(storeA.tasks.get(TASK_ID).result);
assert.equal(afterRerun, beforeRerun, '重复 settleChatTask 不改写/不堆叠 result');
assert.equal(rerun.ok, true);

// 第二个任务：只用于 task.result.memoryRefs → anchors 的独立链路（跑步记忆）
const RUN_TASK_ID = 'task-p1d-a-run';
const runLinks = links.selectRelevantMemoryRefs(ownerA, { query: '提醒我每周三晚上跑步', now: NOW });
assert.ok(runLinks.some((x) => x.factId === F_RUN), '跑步记忆命中: ' + JSON.stringify(runLinks.map((x) => x.factId)));
const runTaskCreated = storeA.tasks.create({ id: RUN_TASK_ID, taskId: RUN_TASK_ID, name: '每周三晚上跑步', title: '每周三晚上跑步', status: 'queued', taskType: 'plan', conversationId: 'conv-p1d-run', createdAt: new Date(NOW - 4000).toISOString() });
must(runTaskCreated, 'create run task');
await tasksApp.settleChatTask(storeA, RUN_TASK_ID, '每周三晚上跑步', { memoryRefs: runLinks.map((x) => x.factId), memoryLinks: runLinks });

// ③ 产物：chat 产物上下文（本轮原文里完整出现唯一任务标题）→ 自动带 taskId/projectId + 落盘 sources 明细
const ART_USER_TEXT = '帮我给豆包做一份照护清单，就是「周末带豆包去洗澡」那件事';
const artReq = { kind: 'document', template: 'proposal', title: '豆包照护清单', userText: ART_USER_TEXT, conversationId: 'conv-p1d-a' };
const art = await pipeline.generateWorkArtifact({ actor: ownerA, nowMs: NOW, request: artReq });
must(art, 'generate proposal');
assert.equal(art.taskId, TASK_ID, 'chat 产物自动关联任务（唯一完整标题命中）');
assert.equal(art.projectId, projA.id, '任务所属项目一并带出');
assert.equal(art.taskLinkBasis, 'task_title_match');
const storedEntry = artifactStore.getWorkArtifact(ownerA, art.hash).entry;
assert.equal(storedEntry.taskId, TASK_ID);
assert.equal(storedEntry.projectId, projA.id);
assert.equal(storedEntry.taskLinkBasis, 'task_title_match');
assert.ok(Array.isArray(storedEntry.sources) && storedEntry.sources.length >= 1, 'work-artifacts 落盘 sources 明细');
const storedMemorySources = storedEntry.sources.filter((s) => s.type === 'memory');
assert.ok(storedMemorySources.length >= 1, 'sources 含记忆明细');
for (const s of storedMemorySources) {
  assert.equal(s.id, s.factId, 'memory source id=factId');
  assert.equal(s.memoryId, s.factId, 'memory source memoryId=factId');
  assert.ok(s.excerpt.length <= artifactStore.MAX_SOURCE_EXCERPT, 'excerpt ≤200');
  assert.ok((s.label || '').length <= artifactStore.MAX_SOURCE_LABEL, 'label ≤120');
}
assert.ok(!JSON.stringify(storedEntry.sources).includes('13812345678'), '手机号已脱敏');
assert.ok(JSON.stringify(storedEntry.sources).includes('138****5678'), '手机号保留可读打码');
assert.ok(!JSON.stringify(storedEntry.sources).includes('doubao@example.test') || JSON.stringify(storedEntry.sources).includes('d***@example.test'), '邮箱脱敏');
assert.ok(!JSON.stringify(storedEntry.sources).includes('330106199001011234'), '身份证脱敏');
// 至少有一个来源未被任何 section 的 sourceRefs 引用（证明明细可枚举 sourceRefs 外的来源）
const sectionRefs = new Set();
for (const sec of storedEntry.sections || []) for (const ref of sec.sourceRefs || []) sectionRefs.add(ref);
const storedRefIds = [...new Set(storedEntry.sources.map((s) => s.factId || s.id))];
const unreferenced = storedRefIds.filter((id) => !sectionRefs.has(id));
assert.ok(unreferenced.length >= 1, '存在未被 section 引用的已落盘来源: ' + JSON.stringify({ storedRefIds, sectionRefs: [...sectionRefs] }));
// 仍保留旧 sections[].sourceRefs 的 fact-* 引用
assert.ok([...sectionRefs].some((r) => String(r).startsWith('fact-')), 'sections[].sourceRefs 仍含 fact-*');
// 幂等：同请求再生成 → duplicate，不重复登记/明细不重复堆
const beforeArtCount = artifactStore.listWorkArtifacts(ownerA, { limit: 200 }).items.length;
const art2 = await pipeline.generateWorkArtifact({ actor: ownerA, nowMs: NOW + 1000, request: artReq });
must(art2, 'generate proposal duplicate');
assert.equal(art2.duplicate, true, '重复生成标 duplicate');
assert.equal(art2.hash, art.hash, '同 hash');
assert.equal(artifactStore.listWorkArtifacts(ownerA, { limit: 200 }).items.length, beforeArtCount, '产物登记不重复');
const storedEntry2 = artifactStore.getWorkArtifact(ownerA, art.hash).entry;
assert.deepEqual(storedEntry2.sources, storedEntry.sources, '重复生成不改写/不堆叠 sources 明细');

// ⑤ agentTask：显式关联（conversationId 与任务不同，证明不再只靠 conversationId）
const agentStore = agentStoreMod.createAgentTaskStore();
const agentLinkedCreated = agentStore.create({ actor: ownerA, conversationId: 'conv-agent-other', name: '豆包照护资料调研', kind: 'research', brief: '调研豆包日常照护注意事项', linkedTaskId: TASK_ID, projectId: projA.id, workLinkBasis: 'task_title_match' });
assert.equal(agentLinkedCreated.ok, true, 'agent linked create: ' + JSON.stringify(agentLinkedCreated));
const AGENT_LINKED = agentLinkedCreated.task.taskId;
assert.equal(agentLinkedCreated.task.linkedTaskId, TASK_ID);
assert.equal(agentLinkedCreated.task.projectId, projA.id);
assert.equal(agentLinkedCreated.task.workLinkBasis, 'task_title_match');
agentStore.transition({ actor: ownerA, taskId: AGENT_LINKED, to: 'planning' });
agentStore.transition({ actor: ownerA, taskId: AGENT_LINKED, to: 'running' });
const agentDone = agentStore.transition({ actor: ownerA, taskId: AGENT_LINKED, to: 'succeeded', patch: { result: { summary: '整理了豆包照护要点（测试夹具）', report: '测试夹具报告', sources: [{ title: '夹具来源', url: 'https://example.test/x' }] }, usage: { calls: 1, tokens: 20 } } });
assert.equal(agentDone.ok, true);
// 仅按 projectId 关联（没有 linkedTaskId / 不同 conversationId）→ 只进项目 work，不进任务 work
const agentProjectCreated = agentStore.create({ actor: ownerA, conversationId: 'conv-agent-project', name: '项目级后台调研', kind: 'generic', brief: '只挂项目的后台任务（测试夹具）', projectId: projA.id });
assert.equal(agentProjectCreated.ok, true);
const AGENT_PROJECT = agentProjectCreated.task.taskId;
// 他人同名后台任务：不得关联到 A
const agentB = agentStore.create({ actor: ownerB, conversationId: 'conv-agent-other', name: 'B 的豆包照护资料调研', kind: 'research', brief: 'B 的后台任务（测试夹具）', projectId: projB.id });
assert.equal(agentB.ok, true);
const AGENT_B = agentB.task.taskId;

// 歧义/短标题：resolveWorkLink 不猜
const amb1 = storeA.tasks.create({ id: 'task-p1d-amb-1', name: '带豆包散步哦', status: 'pending', taskType: 'plan', createdAt: new Date(NOW - 2000).toISOString() });
const amb2 = storeA.tasks.create({ id: 'task-p1d-amb-2', name: '给豆包洗澡哦', status: 'pending', taskType: 'plan', createdAt: new Date(NOW - 1500).toISOString() });
must(amb1, 'amb1'); must(amb2, 'amb2');
const shortTask = storeA.tasks.create({ id: 'task-p1d-short', name: '开会', status: 'pending', taskType: 'plan', createdAt: new Date(NOW - 1000).toISOString() });
must(shortTask, 'short task');

// ---------- 路由/服务调用辅助 ----------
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
  assert.match(cookie, /^tomorrow_session=/, 'login cookie');
  return cookie;
}
const cookieA = await login(A);
const cookieB = await login(B);

async function callRoute(route, { url, params = {}, cookie } = {}) {
  const headers = cookie ? { cookie } : {};
  const res = await route.GET(new Request('http://127.0.0.1:3820' + url, { method: 'GET', headers }), { params: Promise.resolve(params) });
  const raw = await res.text();
  let json = null;
  try { json = JSON.parse(raw); } catch { /* ignore */ }
  return { status: res.status, raw, json };
}
const taskWork = (taskId, cookie = cookieA) => callRoute(taskWorkRoute, { url: '/api/tomorrow/tasks/' + encodeURIComponent(taskId) + '/work', params: { taskId }, cookie });
const projectWork = (projectId, cookie = cookieA) => callRoute(projectWorkRoute, { url: '/api/tomorrow/projects/' + encodeURIComponent(projectId) + '/work', params: { projectId }, cookie });
const trace = (query, cookie = cookieA) => callRoute(traceRoute, { url: '/api/tomorrow/work/trace?' + new URLSearchParams(query).toString(), cookie });
const anchors = (factId, cookie = cookieA) => callRoute(anchorsRoute, { url: '/api/tomorrow/memory/' + encodeURIComponent(factId) + '/anchors', params: { id: factId }, cookie });

// ============================================================================
// 测试
// ============================================================================

test('① 相关记忆检索：真实 factId、topN 有界、排除污染/失效/被取代/taboo/他人；重复调用确定性一致', () => {
  const again = links.selectRelevantMemoryRefs(ownerA, { query: USER_TEXT, now: NOW });
  assert.deepEqual(again.map((x) => x.factId), topIds, '重复调用结果一致（幂等）');
  // 空/纯标点 query → []
  assert.deepEqual(links.selectRelevantMemoryRefs(ownerA, { query: '   ', now: NOW }), []);
  assert.deepEqual(links.selectRelevantMemoryRefs(ownerA, { query: '？', now: NOW }), []);
  // limit 有界
  const one = links.selectRelevantMemoryRefs(ownerA, { query: USER_TEXT, now: NOW, limit: 1 });
  assert.equal(one.length, 1);
  assert.equal(one[0].factId, topIds[0]);
  // B 只检索到自己的事实，不泄漏 A 的事实
  const bLinks = links.selectRelevantMemoryRefs(ownerB, { query: '豆包', now: NOW });
  assert.ok(bLinks.length >= 1);
  assert.ok(bLinks.every((x) => x.factId === F_B), 'B 只能命中 B 的事实: ' + JSON.stringify(bLinks.map((x) => x.factId)));
});

test('② 任务写入：result.memoryRefs/memoryLinks 落盘；taskWork / trace 显示；memoryRefs 旧字段形状不变', async () => {
  const rawTask = storeA.tasks.get(TASK_ID);
  assert.deepEqual(rawTask.result.memoryRefs, topIds);
  const appTask = tasksApp.getTask(ownerA, TASK_ID);
  assert.deepEqual(appTask.memoryRefs, topIds, '任务读口顶层 memoryRefs 回显（只增）');
  assert.deepEqual(tasksApp.listTasks(ownerA, 50).find((t) => t.id === TASK_ID).memoryRefs, topIds, '任务列表同样回显');
  const r = await taskWork(TASK_ID);
  assert.equal(r.status, 200, r.raw);
  const b = r.json;
  assert.deepEqual(b.task.memoryRefs, topIds, 'taskWork.task.memoryRefs');
  const gotIds = b.memoryRefs.map((m) => m.factId);
  for (const id of topIds) assert.ok(gotIds.includes(id), 'taskWork.memoryRefs 含 ' + id);
  assert.equal(new Set(gotIds).size, gotIds.length, 'memoryRefs 去重');
  for (const m of b.memoryRefs) {
    assert.deepEqual(Object.keys(m).sort(), ['available', 'factId', 'goal', 'text', 'topic', 'type'], 'memoryRefs 元素形状不变（只增约束）');
    assert.equal(m.available, true);
  }
  // process 里出现 memory 事件（来自显式落盘的 memoryLinks）
  const memEntries = b.process.filter((e) => e.type === 'memory');
  assert.ok(memEntries.some((e) => e.refs && e.refs.factId === topIds[0]), 'process 含关联记忆事件');
  // trace(taskId) 同样返回 memoryRefs
  const t = await trace({ taskId: TASK_ID });
  assert.equal(t.status, 200, t.raw);
  const tids = t.json.memoryRefs.map((m) => m.factId);
  for (const id of topIds) assert.ok(tids.includes(id), 'trace.memoryRefs 含 ' + id);
  assert.ok(Array.isArray(t.json.sources) && t.json.sources.length >= 1, 'trace.sources 非空');
  assert.ok(t.json.sources.some((s) => s.type === 'memory' && topIds.includes(s.ref)), 'trace.sources 含落盘记忆来源');
});

test('③ 产物 sources 明细落盘 + trace.sources 读取（含 sectionRefs 外来源）；sections[].sourceRefs 仍可用', async () => {
  // 落盘文件层面确认（work-artifacts.json）
  const rawFile = JSON.parse(fs.readFileSync(artifactStore.workArtifactsPath(process.env), 'utf8'));
  const rawEntry = rawFile.items.find((x) => x.owner === ownerA && x.hash === art.hash);
  assert.ok(rawEntry, 'work-artifacts.json 中存在本次登记');
  assert.ok(Array.isArray(rawEntry.sources) && rawEntry.sources.length >= 1, '文件落盘 sources');
  assert.equal(rawEntry.taskId, TASK_ID);
  assert.equal(rawEntry.projectId, projA.id);
  assert.ok(rawEntry.sources.some((s) => s.type === 'memory' && topIds.includes(s.factId)), '源明细含任务/本轮相关记忆 factId');
  // listOwnerArtifacts（GET /api/tomorrow/artifacts 口径）也返回明细（只增）
  const listed = pipeline.listOwnerArtifacts(ownerA, { taskId: TASK_ID });
  assert.equal(listed.ok, true);
  const listedArt = listed.items.find((x) => x.hash === art.hash);
  assert.ok(listedArt && Array.isArray(listedArt.sources) && listedArt.sources.length >= 1, '产物列表带 sources');
  // trace(artifactId)：trace.sources 能枚举未被 section 引用的已落盘来源
  const tr = await trace({ artifactId: art.hash });
  assert.equal(tr.status, 200, tr.raw);
  const b = tr.json;
  assert.equal(b.artifacts.length, 1);
  const a = b.artifacts[0];
  assert.equal(a.sources.stored, false, 'W2 旧字段 stored 保持 false（不保证完整明细）');
  assert.equal(a.sources.detailsStored, true, 'P1-D 新字段 detailsStored=true');
  assert.equal(a.sources.detailsCount, storedEntry.sources.length);
  assert.ok(a.sources.detailsLimit >= 1 && a.sources.detailsLimit <= 20);
  // 所有 stored 明细都能在 items / refs 里看到（包括未被 section 引用的）
  for (const s of storedEntry.sources) {
    const refId = s.type === 'memory' ? (s.factId || s.memoryId || s.id) : s.id;
    assert.ok(a.sources.refs.includes(refId), 'refs 含已落盘来源 ' + refId);
    const item = a.sources.items.find((x) => x.ref === refId);
    assert.ok(item, 'items 含已落盘来源 ' + refId + ' (' + s.type + ')');
    assert.ok(item.origins.includes('storedSource') || item.origins.includes('sectionRef') || item.origins.includes('linkage'), '来源 origin 可追溯');
  }
  for (const id of unreferenced) {
    assert.ok(a.sources.refs.includes(id), '未被 section 引用的来源也能枚举: ' + id);
    assert.ok(b.sources.some((s) => s.ref === id && s.artifacts.includes(art.hash)), 'trace.sources 汇总含未引用来源: ' + id);
  }
  // sections[].sourceRefs 仍可用：其中的 fact-* 可在 items 解析
  const secFact = [...sectionRefs].find((r) => String(r).startsWith('fact-'));
  const secItem = a.sources.items.find((x) => x.ref === secFact);
  assert.ok(secItem && secItem.type === 'memory' && secItem.available === true, 'sectionRefs fact-* 仍可反查');
  // 相关记忆（trace.memoryRefs）含未引用来源对应记忆
  const tIds = b.memoryRefs.map((m) => m.factId);
  assert.ok(unreferenced.some((id) => tIds.includes(id)), 'trace.memoryRefs 含未引用来源记忆');
  // 任务 work 的产物区也带只增 sourceDetails（有界/脱敏）
  const tw = await taskWork(TASK_ID);
  const artInWork = tw.json.artifacts.find((x) => x.hash === art.hash);
  assert.ok(artInWork, 'taskWork.artifacts 含该产物');
  assert.ok(Array.isArray(artInWork.sourceDetails) && artInWork.sourceDetails.length === storedEntry.sources.length, 'taskWork 产物区 sourceDetails');
  assert.equal(artInWork.sourceDetailsCount, storedEntry.sources.length);
  assert.match(tw.json.limitations.join('\n'), /P1-D 起新登记的产物另存有界 sources 明细/);
  assert.equal(tw.json.artifacts.length, 1, '项目级/未关联产物不混入本任务');
});

test('④ 产物上下文：唯一完整任务标题 → taskId/projectId；歧义/短标题/无关文本不猜', async () => {
  // 歧义：两个同长度任务标题同时出现在文本 → 不猜
  const amb = links.resolveWorkLink(ownerA, { text: '带豆包散步哦和给豆包洗澡哦都安排一下' });
  assert.equal(amb.taskId, null, '歧义不猜任务');
  // 短标题（2 字）不参与匹配
  const shortLink = links.resolveWorkLink(ownerA, { text: '明天开会讨论豆包的事情' });
  assert.ok(shortLink.taskId !== 'task-p1d-short', '2 字短标题不匹配: ' + JSON.stringify(shortLink));
  // 唯一完整标题命中 + 项目名命中
  const hit = links.resolveWorkLink(ownerA, { text: '帮我处理「周末带豆包去洗澡」这件事' });
  assert.equal(hit.taskId, TASK_ID);
  assert.equal(hit.projectId, projA.id);
  assert.equal(hit.taskLinkBasis, 'task_title_match');
  assert.equal(hit.projectLinkBasis, 'task');
  // 项目名唯一命中
  const projHit = links.resolveWorkLink(ownerA, { text: '给豆包照护计划做一份说明' });
  assert.equal(projHit.projectId, projA.id);
  assert.equal(projHit.projectLinkBasis, 'project_name_match');
  // 别人的项目名对 A 不可见，不猜
  const foreign = links.resolveWorkLink(ownerA, { text: '给 B 的私密豆包项目做一份说明' });
  assert.equal(foreign.projectId, null, '不能关联到他人项目');
  // 显式 projectId 的产物：不因标题关键词误挂别的任务（带 projectId 但无任务标题命中 → taskId null）
  const byProject = await pipeline.generateWorkArtifact({ actor: ownerA, nowMs: NOW + 2000, request: { kind: 'visual', template: 'project-status', title: '豆包照护计划进展', projectId: projA.id, conversationId: 'conv-p1d-x' } });
  must(byProject, 'project-scope artifact');
  assert.equal(byProject.taskId, null, '无任务上下文不强行挂任务');
  assert.equal(byProject.projectId, projA.id);
  const e = artifactStore.getWorkArtifact(ownerA, byProject.hash).entry;
  assert.equal(e.projectId, projA.id);
  assert.equal(e.taskId, null);
  assert.ok(Array.isArray(e.sources) && e.sources.length >= 1, '项目级产物也有 sources 明细');
});

test('⑤ agentTask 显式关联接入：taskWork / trace / project work / agentTask 锚点（不再只靠 conversationId）', async () => {
  // 存储 + 公开投影
  const got = agentStore.get({ actor: ownerA, taskId: AGENT_LINKED });
  assert.equal(got.ok, true);
  assert.equal(got.task.linkedTaskId, TASK_ID);
  assert.equal(got.task.projectId, projA.id);
  assert.equal(got.task.workLinkBasis, 'task_title_match');
  // taskWork：显式 linkedTaskId 关联（conversation 不同）
  const tw = await taskWork(TASK_ID);
  const at = tw.json.agentTasks.find((x) => x.taskId === AGENT_LINKED);
  assert.ok(at, 'taskWork.agentTasks 含显式关联后台任务');
  assert.deepEqual(Object.keys(at).sort(), ['createdAt', 'name', 'resultPreview', 'status', 'taskId', 'updatedAt'], 'taskWork.agentTasks 元素旧形状不变');
  assert.ok(!tw.json.agentTasks.some((x) => x.taskId === AGENT_PROJECT), '仅 projectId 的 agentTask 不混入 taskWork');
  assert.ok(!tw.json.agentTasks.some((x) => x.taskId === AGENT_B), '他人 agentTask 不混入');
  // trace(taskId)：linkBasis=explicit + 显式字段只增回显
  const tr = await trace({ taskId: TASK_ID });
  const atTrace = tr.json.agentTasks.find((x) => x.taskId === AGENT_LINKED);
  assert.ok(atTrace, 'trace(task).agentTasks 含显式关联');
  assert.equal(atTrace.linkBasis, 'explicit');
  assert.equal(atTrace.linkedTaskId, TASK_ID);
  assert.equal(atTrace.projectId, projA.id);
  assert.equal(atTrace.workLinkBasis, 'task_title_match');
  assert.ok(!tr.json.agentTasks.some((x) => x.taskId === AGENT_B));
  // project work：显式 linkedTaskId 与 projectId-only 两条都计入 stats.agentTasks / timeline（W2 契约无 agentTasks 数组）
  const pw = await projectWork(projA.id);
  assert.equal(pw.status, 200, pw.raw);
  assert.equal(pw.json.stats.agentTasks, 2, 'projectWork.stats.agentTasks 含显式关联 + projectId 关联');
  const tlAgentIds = pw.json.timeline.filter((e) => e.type === 'agent_task').map((e) => e.refs && e.refs.agentTaskId);
  assert.ok(tlAgentIds.includes(AGENT_LINKED), 'projectWork.timeline 含显式关联后台任务');
  assert.ok(tlAgentIds.includes(AGENT_PROJECT), 'projectWork.timeline 含 projectId 关联后台任务');
  assert.ok(!tlAgentIds.includes(AGENT_B), 'projectWork 不混入他人后台任务');
  const pTrace = await trace({ projectId: projA.id });
  const pLinkedT = pTrace.json.agentTasks.find((x) => x.taskId === AGENT_LINKED);
  const pOnlyT = pTrace.json.agentTasks.find((x) => x.taskId === AGENT_PROJECT);
  assert.equal(pLinkedT && pLinkedT.linkBasis, 'explicit');
  assert.equal(pOnlyT && pOnlyT.linkBasis, 'project');
  // agentTask 锚点：仅 linkedTaskId/projectId 关联、conversation 不同的任务也要纳入 scope
  const ag = await trace({ taskId: AGENT_LINKED });
  assert.equal(ag.status, 200, ag.raw);
  assert.equal(ag.json.scope.kind, 'agentTask');
  assert.equal(ag.json.agentTask.linkBasis, 'anchor');
  assert.equal(ag.json.agentTask.linkedTaskId, TASK_ID);
  assert.ok(ag.json.taskActions.some((x) => x.taskId === TASK_ID), 'agentTask 锚点 scope 含显式关联任务');
  assert.ok(ag.json.artifacts.some((x) => x.hash === art.hash), 'agentTask 锚点 scope 含该任务产物');
  assert.ok(!ag.json.taskActions.some((x) => x.taskId === RUN_TASK_ID), '不相关任务不混入');
});

test('⑥ 记忆锚点 workRefs：tasks result.memoryRefs / artifact sources 明细均可回溯；无重复', async () => {
  // 取任务已落盘的第一个 factId
  const fid = topIds[0];
  const r = await anchors(fid);
  assert.equal(r.status, 200, r.raw);
  assert.equal(r.json.object, 'memoryAnchors');
  const wrefs = r.json.anchors.workRefs;
  const taskRef = wrefs.find((x) => x.kind === 'task' && x.id === TASK_ID);
  assert.ok(taskRef, 'anchors.workRefs 含任务（result.memoryRefs）: ' + JSON.stringify(wrefs));
  assert.equal(taskRef.via, 'task.result.memoryRefs');
  const artRef = wrefs.find((x) => x.kind === 'artifact' && x.id === art.hash);
  assert.ok(artRef, 'anchors.workRefs 含产物（sources 明细/sourceRefs）');
  assert.equal(artRef.via, 'artifact.sourceRefs');
  const projRef = wrefs.find((x) => x.kind === 'project' && x.id === projA.id);
  assert.ok(projRef, '关联项目也进 workRefs');
  assert.equal(r.json.coverage.workRefs, 'complete');
  const keys = wrefs.map((x) => x.kind + ':' + x.id);
  assert.equal(new Set(keys).size, keys.length, 'workRefs 不重复');
  // 重复触发读口（读只读）→ workRefs 稳定不堆
  const r2 = await anchors(fid);
  assert.deepEqual(r2.json.anchors.workRefs, wrefs, '重复读 anchors 稳定');
  // 仅存在于任务 memoryRefs 的跑步记忆：workRefs 有 task-p1d-a-run；与产物无关
  const runAnchors = await anchors(F_RUN);
  assert.equal(runAnchors.status, 200, runAnchors.raw);
  const runTaskRef = runAnchors.json.anchors.workRefs.find((x) => x.kind === 'task' && x.id === RUN_TASK_ID);
  assert.ok(runTaskRef, 'anchors.workRefs 含 task.result.memoryRefs 的独立任务');
  assert.equal(runTaskRef.via, 'task.result.memoryRefs');
  // 产物 sources 中未被 section 引用的记忆 factId 也可回溯到产物
  const unrefFact = unreferenced.find((id) => id.startsWith('fact-'));
  assert.ok(unrefFact, '存在未引用 fact-* 来源');
  const unrefAnchors = await anchors(unrefFact);
  assert.equal(unrefAnchors.status, 200, unrefAnchors.raw);
  assert.ok(unrefAnchors.json.anchors.workRefs.some((x) => x.kind === 'artifact' && x.id === art.hash), '未被 section 引用的来源也能通过 sources 明细回溯到产物');
});

test('⑦ owner 隔离：A/B 检索、任务 work、项目 work、产物、trace、anchors、agentTask 全隔离；跨 owner 404 不泄漏', async () => {
  // B 检索不返回 A 事实（见 ①）；B 自己的任务不会带 A 的 memoryRefs
  const bTask = storeB.tasks.create({ id: 'task-p1d-b-1', name: 'B 的豆包任务', status: 'pending', taskType: 'plan', createdAt: new Date(NOW).toISOString() });
  must(bTask, 'B task');
  const bWork = await taskWork('task-p1d-b-1', cookieB);
  assert.equal(bWork.status, 200, bWork.raw);
  assert.deepEqual(bWork.json.memoryRefs, [], 'B 任务不继承 A 的 memoryRefs');
  assert.ok(!bWork.raw.includes(F_DOG1) && !bWork.raw.includes('柯基犬豆包很粘人'), 'B 任务响应不泄漏 A 记忆原文');
  // B 读 A 的任务/项目/产物/锚点 → 404 且不泄漏
  const bOnA = await taskWork(TASK_ID, cookieB);
  assert.equal(bOnA.status, 404, bOnA.raw);
  for (const secret of [TASK_TITLE, '豆包照护清单', art.hash, topIds[0]]) assert.ok(!bOnA.raw.includes(secret), 'B 读 A 任务泄漏: ' + secret);
  const bOnAArt = await trace({ artifactId: art.hash }, cookieB);
  assert.equal(bOnAArt.status, 404);
  assert.ok(!bOnAArt.raw.includes('豆包照护清单') && !bOnAArt.raw.includes('柯基'));
  const bOnAProj = await projectWork(projA.id, cookieB);
  assert.equal(bOnAProj.status, 404);
  assert.ok(!bOnAProj.raw.includes('豆包照护计划'));
  const bOnAFact = await anchors(F_DOG1, cookieB);
  assert.equal(bOnAFact.status, 404, bOnAFact.raw);
  assert.equal(bOnAFact.json.code, 'memory.not_found');
  // A 读 B 的锚点/后台任务/任务 → 404 且不泄漏 B 的原文
  const aOnBFact = await anchors(F_B, cookieA);
  assert.equal(aOnBFact.status, 404);
  assert.ok(!aOnBFact.raw.includes('蓝色文件夹'));
  const aOnBAgent = await trace({ taskId: AGENT_B }, cookieA);
  assert.equal(aOnBAgent.status, 404);
  assert.ok(!aOnBAgent.raw.includes('B 的豆包'));

  // 功能层隔离：A 的 anchors workRefs 不含 B 的任务/后台任务/项目；B 的产物列表不含 A 产物
  const aAnchors = await anchors(F_DOG1);
  assert.ok(!aAnchors.json.anchors.workRefs.some((x) => x.id === 'task-p1d-b-1' || x.id === AGENT_B || x.id === projB.id), 'A workRefs 不混入 B 对象');
  const bArtList = artifactStore.listWorkArtifacts(ownerB, { limit: 200 }).items;
  assert.ok(!bArtList.some((x) => x.hash === art.hash), 'B 产物列表不含 A 产物');
  const aArtList = artifactStore.listWorkArtifacts(ownerA, { limit: 200 }).items;
  assert.ok(aArtList.every((x) => x.owner === ownerA), 'A 产物列表仅本人');
  // B 读自己锚点不出现 A 的任务/产物
  const bAnchors = await anchors(F_B, cookieB);
  assert.equal(bAnchors.status, 200, bAnchors.raw);
  assert.ok(!bAnchors.json.anchors.workRefs.some((x) => x.id === TASK_ID || x.id === art.hash), 'B workRefs 不混入 A 对象');
  // 显式越权 taskId 不会被 resolveWorkLink 接受
  const cross = links.resolveWorkLink(ownerB, { text: 'x', taskId: TASK_ID, projectId: projA.id });
  assert.equal(cross.taskId, null, 'B 显式传 A 的 taskId 不会被当作有效关联');
  assert.equal(cross.projectId, null, 'B 显式传 A 的 projectId 不会被当作有效关联');
});

test('⑧ sources 清洗：有界 ≤20 / label≤120 / excerpt≤200 / 脱敏 / 去重；registerWorkArtifact 统一收敛', () => {
  // 脱敏函数
  const masked = artifactStore.maskSensitiveText('电话 13912345678，邮箱 a.b@example.test，身份证 330106199001011234，卡 6222021234567890123，token sk-abcdefghijklmnopqrstuv', 200);
  assert.ok(!masked.includes('13912345678'));
  assert.ok(masked.includes('139****5678'));
  assert.ok(!masked.includes('a.b@example.test'));
  assert.ok(!masked.includes('330106199001011234'));
  assert.ok(!masked.includes('6222021234567890123'));
  assert.ok(!masked.includes('sk-abcdefghijklmnopqrstuv'));
  assert.ok(masked.length <= 200);
  // 清洗
  const many = [];
  for (let i = 0; i < 30; i += 1) many.push({ type: 'memory', id: 'fact-' + i, factId: 'fact-' + i, memoryId: 'fact-' + i, label: 'L'.repeat(500), excerpt: 'E'.repeat(500) });
  many.push({ type: 'memory', id: 'fact-0', factId: 'fact-0', label: 'dup' });
  many.push({ type: 'bogus', id: '' }); // 无 id → 丢弃
  many.push('not-an-object');
  const cleaned = artifactStore.sanitizeArtifactSources(many);
  assert.equal(cleaned.length, 20, '最多 20 条');
  assert.equal(new Set(cleaned.map((x) => x.type + ':' + x.id)).size, 20, '按 type:id 去重');
  for (const s of cleaned) {
    assert.equal(s.type, 'memory');
    assert.equal(s.factId, s.id);
    assert.equal(s.memoryId, s.id);
    assert.equal(s.label.length, 120);
    assert.equal(s.excerpt.length, 200);
  }
  // 非数组/空 → []
  assert.deepEqual(artifactStore.sanitizeArtifactSources(null), []);
  assert.deepEqual(artifactStore.sanitizeArtifactSources('x'), []);
  // registerWorkArtifact 强制清洗后再落盘
  const hugeSources = Array.from({ length: 35 }, (_, i) => ({ type: 'memory', id: 'fact-w' + i, factId: 'fact-w' + i, label: 'x'.repeat(400), excerpt: 'y'.repeat(400) }));
  const hash = 'W'.repeat(64);
  const reg = artifactStore.registerWorkArtifact({ owner: ownerA, hash, kind: 'visual', template: 'retro', title: '清洗测试', requestKey: 'p1d-sanitize-1', createdAt: new Date(NOW).toISOString(), sources: hugeSources });
  assert.equal(reg.ok, true, JSON.stringify(reg));
  assert.equal(reg.entry.sources.length, 20, 'register 后 ≤20');
  assert.ok(reg.entry.sources.every((s) => s.label.length <= 120 && s.excerpt.length <= 200));
  const fileEntry = artifactStore.getWorkArtifact(ownerA, hash).entry;
  assert.equal(fileEntry.sources.length, 20, '落盘后 ≤20');
  // 同 requestKey 再来（带不同 sources）→ 返回既有条目，不覆盖、不追加
  const dup = artifactStore.registerWorkArtifact({ owner: ownerA, hash: 'V'.repeat(64), kind: 'visual', template: 'retro', title: '清洗测试2', requestKey: 'p1d-sanitize-1', createdAt: new Date(NOW).toISOString(), sources: [{ type: 'memory', id: 'fact-other', factId: 'fact-other' }] });
  assert.equal(dup.ok, true);
  assert.equal(dup.duplicate, true);
  assert.equal(dup.entry.hash, hash);
  assert.equal(artifactStore.getWorkArtifact(ownerA, hash).entry.sources.length, 20, '重复登记不追加 sources');
});
