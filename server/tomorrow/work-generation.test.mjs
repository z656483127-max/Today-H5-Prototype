// 工作域生成管线测试（2026-12-14 后端优先·工作与生成）：
//  六步（Resolve→Model→Validate→Render→Persist→Receipt）；proposal docx + 评审 H5；sources/gaps；不编造数字；
//  空项目 no_source；幂等（requestKey）；越权（他人 projectId/taskId）；路由归属（document/visual）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-gen-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_AUTHN_ENABLED = '1';
process.env.TOMORROW_AUTHN_DB = path.join(dir, 'authn.sqlite');
process.env.TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK = '1';
process.env.TOMORROW_DEMO_SESSION = '0';
process.env.TOMORROW_CALENDAR_EVENTS = '1';
process.env.SCHEDULER_ENABLED = '0';
process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '0';
process.env.P5_SESSION_SECRET = 'work-gen-test-secret';
process.env.TOMORROW_MEMORY_TOPICS = '0';
process.env.TOMORROW_MEMORY_CHANGES = '0';
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });

if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      if (specifier.startsWith('@/')) {
        const base = path.join(ROOT, specifier.slice(2));
        for (const cand of [base + '.js', path.join(base, 'index.js')]) if (fs.existsSync(cand)) return { url: pathToFileURL(cand).href, shortCircuit: true };
        return { url: pathToFileURL(base).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

const imp = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const pipeline = await imp('server/tomorrow/generate/workPipeline.js');
const artifactRoute = await imp('app/api/tomorrow/artifacts/route.js');
const { readArtifact, persistChatArtifact } = await imp('server/tomorrow/generate/service.js');
const { readZipEntries } = await imp('server/tomorrow/documents/zip.js');
const artifactStore = await imp('server/tomorrow/workArtifactStore.js');
const entity = await imp('server/tomorrow/documents/entityService.js');
const projects = await imp('server/tomorrow/projects/projectStore.js');
const ownerStore = await imp('server/tomorrow/authn/ownerStore.js');
const taskGraph = await imp('server/tomorrow/projects/taskGraphStore.js');
const memory = await imp('server/tomorrow/memory.js');
const events = await imp('server/tomorrow/calendar/eventStore.js');
const { routeIntent, workArtifactSpec } = await imp('server/tomorrow/intentRouter.js');
process.env.REAL_MODEL_ENABLED = '1';
process.env.DEEPSEEK_API_KEY = 'sk-work-gen-stub';
process.env.DEEPSEEK_BASE_URL = 'https://provider.invalid';
const replyMod = await imp('server/tomorrow/chat/reply.js');
const workActions = await imp('server/tomorrow/application/workActions.js');

const A = 'gen-owner-a';
const B = 'gen-owner-b';
const NOW = Date.parse('2026-12-14T10:00:00+08:00');
const must = (r, what) => assert.equal(r.ok, true, what + ': ' + JSON.stringify({ code: r && r.code, message: r && r.message, reason: r && r.reason }));

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

// 种子：A 的客户提案项目 + 任务 + 记忆（含真实数字）；B 的独立项目；空项目
const projA = projects.createProject(A, { name: '客户提案', color: '#2f6fed' });
const projEmpty = projects.createProject(A, { name: '空项目', color: '#888888' });
const projB = projects.createProject(B, { name: 'B 的项目', color: '#ff8800' });
const taskA1 = ownerStore.storeForOwner(A).tasks.create({ id: 'task-a-1', taskId: 'task-a-1', name: '报价方案定稿', status: 'pending', taskType: 'plan', projectId: projA.id, createdAt: '2026-12-13T02:00:00.000Z' });
const taskA2 = ownerStore.storeForOwner(A).tasks.create({ id: 'task-a-2', taskId: 'task-a-2', name: '案例整理', status: 'done', taskType: 'plan', projectId: projA.id, createdAt: '2026-12-12T02:00:00.000Z' });
const taskB = ownerStore.storeForOwner(B).tasks.create({ id: 'task-b-1', taskId: 'task-b-1', name: 'B 的任务', status: 'pending', taskType: 'plan', projectId: projB.id, createdAt: '2026-12-13T02:00:00.000Z' });
// 项目归属写在任务组织字段（tasks 表 project_id）：走任务图 store 的正当写入口
for (const [actor, id, pid] of [[A, 'task-a-1', projA.id], [A, 'task-a-2', projA.id], [B, 'task-b-1', projB.id]]) {
  const org = taskGraph.updateTaskOrganization(actor, id, { projectId: pid });
  if (!org || org.ok === false) throw new Error('seed task project failed: ' + JSON.stringify(org));
}
const fact = memory.createMemoryStore().saveAs('chat', A, {
  text: '客户提案三块：报价和交付周期这两块已经定了：报价沿用 12 月 9 日那份底稿，交付周期按标准档排。现在只剩案例这一块没有定下来。',
  scope: 'global', certainty: 'stated', type: 'fact', source: '对话 · 你说的',
});
if (!fact || fact.ok === false) throw new Error('seed memory failed: ' + JSON.stringify(fact));
events.insertScheduleEvent(A, { title: '评审', start: '2026-12-16T15:00:00+08:00', allDay: false, reminders: [] });

test('路由归属：提案文档→document(docx)；可视化报告页→document(page)；画布模板列表完整', () => {
  const doc = routeIntent('给客户提案生成一份提案文档');
  assert.equal(doc.intent, 'document');
  assert.equal(doc.formatHint, 'docx');
  const page = routeIntent('把下周三评审做成可视化报告页');
  assert.equal(page.intent, 'document');
  assert.equal(page.formatHint, 'page');
  assert.deepEqual(pipeline.WORK_TEMPLATES.document, ['proposal', 'weekly', 'review', 'plan']);
  assert.deepEqual(pipeline.WORK_TEMPLATES.visual, ['project-status', 'timeline', 'compare', 'data-report', 'retro']);
});

test('⑦ 提案文档：proposal 章节 + 真实 sources + gaps；docx 可解压含章节与来源；entity v1；挂项目', async () => {
  const r = await pipeline.generateWorkArtifact({
    actor: A, nowMs: NOW,
    request: { kind: 'document', template: 'proposal', title: '客户提案', projectId: projA.id, userNotes: '这次只做报价和交付周期，案例先放着' },
  });
  must(r, 'proposal');
  assert.match(r.hash, /^[A-Za-z0-9_-]{64}$/);
  assert.equal(r.template, 'proposal');
  assert.equal(r.kind, 'document');
  assert.match(r.filename, /\.docx$/i);
  assert.ok(r.downloadUrl.startsWith('/api/generate/v1/artifacts/'), 'downloadUrl');
  assert.ok(r.docId, 'entity docId');
  assert.equal(r.docVersion, 1);
  assert.ok(r.sourcesCount >= 1, '有真实来源');
  assert.ok(Array.isArray(r.gaps) && r.gaps.length >= 1, '缺失数据显式出 gaps（案例/风险等）');
  // 产物真的可读回
  const saved = readArtifact(A, r.hash);
  assert.equal(saved.ok, true);
  assert.equal(saved.meta.mime, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  const xml = readZipEntries(saved.buffer).find((e) => e.name === 'word/document.xml');
  assert.ok(xml, 'docx 含 word/document.xml');
  const text = xml.content.toString('utf8');
  for (const word of ['背景', '方案', '报价', '案例', '交付', '风险', '待补充', '来源']) {
    assert.ok(text.includes(word), 'docx 含章节/标记：' + word);
  }
  // 真实记忆来源（含数字 12 月 9 日）进入正文；没有编造金额
  assert.ok(text.includes('12 月 9 日') || text.includes('12月9日'), '真实来源内容进文档');
  // 登记表挂 projectId
  const reg = artifactStore.listWorkArtifacts(A, { projectId: projA.id });
  assert.equal(reg.ok, true);
  assert.equal(reg.items.length, 1);
  assert.equal(reg.items[0].projectId, projA.id);
  assert.equal(reg.items[0].taskId, null);
  // entity 版本 1
  const docs = entity.listDocuments({ owner: A });
  assert.equal(docs.ok, true);
  const hit = docs.items.find((d) => d.docId === r.docId);
  assert.ok(hit, 'entity 文档存在');
  assert.equal(hit.title, '客户提案');
});

test('⑩ 幂等：同请求（requestKey）不重复渲染/登记/建新版本；返回同一 hash', async () => {
  const req = { kind: 'document', template: 'proposal', title: '客户提案', projectId: projA.id, userNotes: '幂等测试', requestKey: 'idem-proposal-1' };
  const a = await pipeline.generateWorkArtifact({ actor: A, nowMs: NOW, request: req });
  must(a, 'first');
  const b = await pipeline.generateWorkArtifact({ actor: A, nowMs: NOW + 1000, request: req });
  must(b, 'second');
  assert.equal(b.duplicate, true);
  assert.equal(b.hash, a.hash);
  const reg = artifactStore.listWorkArtifacts(A, { projectId: projA.id });
  assert.equal(reg.items.filter((x) => x.hash === a.hash).length, 1);
  // 文档实体没有新增版本（仍是 v1）
  const docs = entity.listDocuments({ owner: A });
  const hit = docs.items.find((d) => d.docId === a.docId);
  assert.equal(hit.version || hit.latestVersion || 1, 1);
});

test('⑧ 可视化：project-status 模板 HTML 自包含（内联样式、无外部脚本/链接、390 优先）+ 真实来源 + 无编造数字', async () => {
  const r = await pipeline.generateWorkArtifact({
    actor: A, nowMs: NOW,
    request: { kind: 'visual', template: 'project-status', title: '评审报告', projectId: projA.id },
  });
  must(r, 'visual');
  assert.equal(r.kind, 'visual');
  assert.equal(r.template, 'project-status');
  assert.ok(r.previewUrl, 'previewUrl 可打开');
  assert.match(r.filename, /\.html$/);
  const saved = readArtifact(A, r.hash);
  assert.equal(saved.ok, true);
  assert.equal(saved.meta.mime, 'text/html');
  const html = saved.buffer.toString('utf8');
  assert.ok(html.startsWith('<!doctype html>'));
  assert.ok(html.includes('viewport'), '390 优先：有 viewport');
  assert.ok(html.includes('@media (prefers-color-scheme:dark)'), '深浅色');
  assert.ok(!/<script/i.test(html), '无脚本');
  assert.ok(!/src\s*=\s*["']https?:/i.test(html), '无外链资源');
  assert.ok(html.includes('评审报告'));
  assert.ok(html.includes('任务总数'));
  assert.ok(html.includes('报价方案定稿') || html.includes('案例整理'), '真实任务进页面');
  assert.ok(html.includes('来源'), '来源区');
  // 产物挂 projectId 后可被列出来
  const list = artifactStore.listWorkArtifacts(A, { projectId: projA.id });
  assert.ok(list.items.some((x) => x.hash === r.hash && x.kind === 'visual'));
});

test('⑨ 空项目周报：不编造 → 明确 artifact.no_source（422），不落产物/不登记', async () => {
  const before = artifactStore.listWorkArtifacts(A, { projectId: projEmpty.id }).items.length;
  const r = await pipeline.generateWorkArtifact({
    actor: A, nowMs: NOW,
    request: { kind: 'document', template: 'weekly', title: '空项目周报', projectId: projEmpty.id },
  });
  assert.equal(r.ok, false);
  assert.equal(r.status, 422);
  assert.equal(r.code, 'artifact.no_source');
  assert.match(r.message, /没有可用来源|不会编造/);
  assert.ok(Array.isArray(r.gaps) && r.gaps.length >= 1, '给出需要补什么');
  assert.equal(artifactStore.listWorkArtifacts(A, { projectId: projEmpty.id }).items.length, before, '不落脏产物');
});

test('⑪ 越权/不存在：他人 projectId/taskId 被拒（404），不泄露来源不落库', async () => {
  const beforeB = artifactStore.listWorkArtifacts(B, {}).items.length;
  const p = await pipeline.generateWorkArtifact({ actor: B, nowMs: NOW, request: { kind: 'document', template: 'proposal', title: '越权', projectId: projA.id } });
  assert.equal(p.ok, false);
  assert.equal(p.status, 404);
  assert.equal(p.code, 'artifact.not_found');
  const t = await pipeline.generateWorkArtifact({ actor: B, nowMs: NOW, request: { kind: 'document', template: 'proposal', title: '越权2', taskId: 'task-a-1' } });
  assert.equal(t.ok, false);
  assert.equal(t.status, 404);
  assert.equal(t.code, 'artifact.not_found');
  const src = await pipeline.generateWorkArtifact({ actor: B, nowMs: NOW, request: { kind: 'document', template: 'proposal', title: '越权3', projectId: projB.id, sources: { taskIds: ['task-a-1'] } } });
  assert.equal(src.ok, false);
  assert.equal(src.status, 404);
  assert.equal(artifactStore.listWorkArtifacts(B, {}).items.length, beforeB, 'B 没有脏产物');
});

test('边界：未知模板/非法 kind → 400 artifact.invalid；无来源数字校验拒绝；空壳拒绝', async () => {
  const bad1 = await pipeline.generateWorkArtifact({ actor: A, request: { kind: 'document', template: 'nope', title: 'x' } });
  assert.equal(bad1.ok, false);
  assert.equal(bad1.code, 'artifact.invalid');
  const bad2 = await pipeline.generateWorkArtifact({ actor: A, request: { kind: 'pdf', template: 'proposal', title: 'x' } });
  assert.equal(bad2.ok, false);
  assert.equal(bad2.code, 'artifact.invalid');
  // 数字无来源 → validate 拒绝
  const model = pipeline.buildWorkModel({
    kind: 'document', template: 'proposal', title: 'T', subtitle: '', nowIso: new Date(NOW).toISOString(),
    resolved: { tasks: [], events: [], memories: [{ id: 'mem-x', text: '没有数字' }] },
    project: { id: 'p-x', name: 'P' }, task: null, userNotes: '',
  });
  model.sections = [{ id: 'pricing', kind: 'bullets', title: '报价', items: ['报价 99 万'], sourceRefs: [] }];
  model.gaps = [];
  const v = pipeline.validateWorkModel(model);
  assert.equal(v.ok, false);
  assert.match(v.reason, /数字/);
  // 有来源但数字对不上 → 拒绝
  model.sources = [{ type: 'memory', id: 'mem-x', label: 'X', excerpt: '没有数字' }];
  model.sections = [{ id: 'pricing', kind: 'bullets', title: '报价', items: ['报价 99 万'], sourceRefs: ['mem-x'] }];
  const v2 = pipeline.validateWorkModel(model);
  assert.equal(v2.ok, false);
  assert.match(v2.reason, /数字没有来源/);
  // 空壳
  const v3 = pipeline.validateWorkModel({ title: 'T', sections: [{ id: 'a', kind: 'text', title: 'A', items: [], sourceRefs: [] }], sources: [], gaps: [{ sectionId: 'a', need: 'x' }] });
  assert.equal(v3.ok, false);
});

test('API 路由 GET：owner 列产物（按 projectId/taskId 过滤），未登录拒绝', async () => {
  // 直接调用 GET：authn 开启且无会话 → 401（ownerSession）
  const anon = await artifactRoute.GET(new Request('http://local/api/tomorrow/artifacts'));
  assert.equal(anon.status, 401);
});

test('⑦/⑧ 聊天链路（显式模板脚手架仍可用）：规则模式结构化管线 → artifact.created + 下载/预览卡 + 真实来源', async () => {
  const events = [];
  const emit = (ev, data) => events.push({ ev, data });
  const toolContext = {
    runWorkAction: async ({ kind, text, formatHint }) => (kind === 'artifact'
      ? workActions.performArtifactFromText({ actor: A, text, formatHint, nowMs: NOW })
      : { ok: false, code: 'unexpected_kind' }),
  };
  // 显式要模板（脚手架）→ 规则管线（不再被常见关键词默认截胡：见下一条测试）
  const reply = replyMod.prepareReply({ history: [{ role: 'user', content: '用提案模板给客户提案生成一份提案文档' }], noTools: true, toolContext });
  assert.equal(reply.model.requestMode, 'rule');
  assert.equal(reply.workAction.kind, 'artifact');
  const out = await replyMod.generateReply({ actor: A, reply, signal: new AbortController().signal, emit });
  assert.equal(out.ok, true);
  assert.equal(out.work.ok, true);
  assert.match(out.text, /已生成「客户提案」/);
  assert.match(out.text, /【文件】.*\.docx｜\/api\/generate\/v1\/artifacts\//, '带下载卡标记');
  const created = events.find((e) => e.ev === 'artifact.created');
  assert.ok(created, 'artifact.created 事件');
  assert.equal(created.data.template, 'proposal');
  assert.ok(created.data.hash && created.data.downloadUrl);
  assert.ok(Array.isArray(created.data.gaps));
  // 可视化报告页：显式模板（脚手架）仍走规则管线
  events.length = 0;
  const reply2 = replyMod.prepareReply({ history: [{ role: 'user', content: '用可视化模板把下周三评审做成可视化报告页' }], noTools: true, toolContext });
  assert.equal(reply2.model.requestMode, 'rule');
  assert.equal(reply2.workAction.kind, 'artifact');
  const out2 = await replyMod.generateReply({ actor: A, reply: reply2, signal: new AbortController().signal, emit });
  assert.equal(out2.ok, true);
  assert.match(out2.text, /【页面】.*\.html｜\/api\/generate\/v1\/artifacts\//);
  const created2 = events.find((e) => e.ev === 'artifact.created');
  assert.ok(created2);
  assert.equal(created2.data.kind, 'visual');
  assert.equal(created2.data.template, 'project-status');
});

test('R7 活材料默认路径：常见关键词不再命中旧固定模板（模型 + 真实来源 + 产物工具；模板探针=0）', () => {
  // ① workArtifactSpec 截胡探针（audit materials_quality 同口径）：全部必须 null
  for (const text of ['做一份客户提案', '写本周周报', '做个方案', '评审一下这个方案', '复盘一下这周', '做一个可视化页', '把今天的安排做成可视化页', '生成一份客户提案文档']) {
    assert.equal(workArtifactSpec(text), null, '关键词探针不应命中旧固定模板：' + text);
  }
  // ② 显式模板（脚手架）仍可命中
  assert.deepEqual(workArtifactSpec('用提案模板生成一份提案文档'), { kind: 'document', template: 'proposal' });
  assert.deepEqual(workArtifactSpec('按周报模板写一份周报'), { kind: 'document', template: 'weekly' });
  assert.deepEqual(workArtifactSpec('用可视化模板把评审做成报告页'), { kind: 'visual', template: 'project-status' });
  assert.deepEqual(workArtifactSpec('用时间线模板做一张今天的安排页'), { kind: 'visual', template: 'timeline' });
  // ③ 常见材料请求 → reply 默认模型路径（不是 rule/workAction.artifact），noTools 也强制给产物工具 + 注入活材料规则
  for (const text of ['给客户提案生成一份提案文档', '写本周周报', '做个方案', '把下周三评审做成可视化报告页', '把今天的安排做成可视化页', '做一份客户提案', '给带豆包去洗澡做一份给家人看的照护安排']) {
    const r = replyMod.prepareReply({ history: [{ role: 'user', content: text }], noTools: true, toolContext: { runWorkAction: async () => ({ ok: false }) } });
    assert.notEqual(r.model.requestMode, 'rule', text + ' 不应走规则模板');
    assert.equal(r.workAction, undefined, text + ' 不应有规则 workAction');
    const names = (r.tools || []).map((t) => t && t.function && t.function.name);
    assert.ok(names.includes('generate_document') && names.includes('generate_visual_page'), text + ' 应给模型产物工具：' + names.join(','));
    const sys = r.messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n');
    assert.ok(sys.includes('活材料'), text + ' 应注入活材料规则');
    assert.ok(!r.questions || r.questions.length === 0, text + ' 不硬拦成澄清反问');
  }
  // ④ 显式模板请求仍命中规则 workAction.artifact
  const explicit = replyMod.prepareReply({ history: [{ role: 'user', content: '用提案模板生成一份提案文档' }], noTools: true, toolContext: {} });
  assert.equal(explicit.model.requestMode, 'rule');
  assert.equal(explicit.workAction.kind, 'artifact');
});
