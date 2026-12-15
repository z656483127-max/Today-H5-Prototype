// R8「材料研究前置 + 真实来源贯通」验收测试（2026-12-15）。
// 目标（task-13）：同一句「帮我做一个今日ai动态的可视化材料」之类的时效型材料请求 → 先真实多源联网研究（多 query、AI 垂直源优先、
//   读正文/摘要），再把来源贯通到生成物与 artifact registry：①页面/文件正文含参考来源+真实 URL；②artifact.sources 是真实网页
//   （不是「做成材料」这类泛词记忆）；③不再只有泛科技 RSS 前 6 标题；④研究不足/失败 → 诚实短材料+范围局限，不反问偏好；
//   ⑤不出现「照常 4:40 汇报」；⑥不破坏 active-materials/D6/sourceRefs 契约。
// 隔离：临时 STORE_DATA_DIR + 临时 authn.sqlite，不碰主仓 data / 生产；不联网（全局 fetch 被替身接管；搜索/读正文/模型全部脚本化）。
// 运行（仓库根）：node --test server/tomorrow/material-research.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r8-material-research-'));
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
  P5_SESSION_SECRET: 'r8-material-research-test-secret',
  TOMORROW_STATE_PATH: path.join(dir, 'state.json'),
  TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
  TOMORROW_MESSAGES_PATH: path.join(dir, 'messages.json'),
  TOMORROW_MEMORY_TOPICS: '0', TOMORROW_MEMORY_CHANGES: '0', TOMORROW_MEMORY_FTS: '0',
  TOMORROW_MEMORY_CONCEPT: '0', TOMORROW_MEMORY_CONFLICT: '0', TOMORROW_MEMORY_TASK_LINK: '0',
  TOMORROW_CALENDAR_EVENTS: '1', TOMORROW_VERIFIER: '0',
  TOMORROW_CHAT_CONTEXT_WINDOW: '64000', TOMORROW_CHAT_TOOL_LOOP: '1',
  TOMORROW_CHAT_RATE_MAX: '0', TOMORROW_CHAT_DAILY_TOKEN_BUDGET: '0', RATE_LIMIT_MAX: '1000',
  TOMORROW_CHAT_NATIVE_STREAM: '0', TOMORROW_PROMPT_PREFIX_CACHE: '0',
  TOMORROW_RUNTIME_V1: '1', TOMORROW_AGENT_TASKS: '0',
  TOMORROW_MATERIAL_RESEARCH: '1',
  TOMORROW_TASK_OFFICIAL_FETCH: '1',
  REAL_MODEL_ENABLED: '1',
  DEEPSEEK_BASE_URL: 'https://provider.invalid',
  DEEPSEEK_SEARCH_BASE_URL: 'https://provider.invalid/anthropic',
  DEEPSEEK_API_KEY: 'sk-r8-material-research-stub',
  TOMORROW_EXTRACT_MODEL: '0', REAL_OBSERVATION_ENABLED: '0',
  SCHEDULER_ENABLED: '0', ROUTINES_TICK: '0', TASK_REAPER_TICK: '0',
  GENERATE_BYPASS: '1',
});
for (const k of ['TOMORROW_DEMO_ACTOR', 'TOMORROW_CANDIDATE_PIPELINE_ENABLED', 'TOMORROW_BILLING_ENABLED', 'TOMORROW_CHAT_HANDOFF',
  'TOMORROW_WORK_ARTIFACTS_PATH', 'TOMORROW_RUN_LEDGER_PATH', 'TOMORROW_CAP_USAGE_PATH', 'TOMORROW_AGENT_AUTO_DISPATCH']) delete process.env[k];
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
const sourcesMod = await imp('lib/sources.js');
const toolsMod = await imp('lib/tools.js');
const authn = await imp('server/tomorrow/authn/index.js');
const loginRoute = await imp('app/api/tomorrow/authn/login/route.js');
const ownerStore = await imp('server/tomorrow/authn/ownerStore.js');
const memoryMod = await imp('server/tomorrow/memory.js');
const links = await imp('server/tomorrow/application/workMemoryLinks.js');
const registryMod = await imp('server/tomorrow/application/chatArtifactRegistry.js');
const artifactStore = await imp('server/tomorrow/workArtifactStore.js');
const replyMod = await imp('server/tomorrow/chat/reply.js');
const chatRoute = await imp('app/api/chat/route.js');
const downloadRoute = await imp('app/api/generate/v1/artifacts/[hash]/route.js');
const runLedgerMod = await imp('server/tomorrow/runtime/runLedger.js');
const workOverview = await imp('server/tomorrow/application/workOverview.js');
const { readZipEntries } = await imp('server/tomorrow/documents/zip.js');
const pdfMod = await imp('server/tomorrow/documents/pdf.js');

const PASSWORD = 'r8-material-research-pass';
const OWNER_USER = 'r8-mr-owner';
const acc = await authn.provisionAccount({ username: OWNER_USER, password: PASSWORD });
assert.equal(acc.ok, true, 'provision account');
const owner = acc.ownerId;
const store = ownerStore.storeForOwner(owner);
const mem = memoryMod.createMemoryStore();
function saveFact(text, extra = {}) {
  const r = mem.save(owner, { text, scope: 'global', type: 'fact', certainty: 'stated', source: '测试夹具 · 用户说', ...extra });
  assert.equal(r.ok, true, 'saveFact: ' + JSON.stringify(r && r.code));
  return r.fact.factId;
}
// 线上实测的误配记忆（「做成材料」）——绝不能成为「今日 AI 动态」材料的来源。
const F_MAKE_MATERIAL = saveFact('用户习惯把网上看到的资讯做成材料，放到文档里。', { topic: '工作' });
const F_DOG_TWO = saveFact('带豆包去洗澡要带旧毛巾、牵引绳和疫苗本，提前 1 天预约。', { topic: '日程安排' });
const F_DOG_ONE = saveFact('豆包是只柯基，出门前 2 小时别喂太多。', { topic: '居住生活' });
const F_OTHER = saveFact('我周五要交方案，客户催了。', { topic: '工作' });

const ledger = runLedgerMod.createRunLedger({ env: process.env });

// ---------------- 模型 / 搜索 / 官方 Fetch 替身（只认 provider.invalid；不出网） ----------------
const MODEL_URL = 'https://provider.invalid/chat/completions';
const SEARCH_URL = 'https://provider.invalid/anthropic/v1/messages';
const FETCH_URL = 'https://provider.invalid/v1/tools/fetch';
let modelResponder = null;
const calls = { model: [], search: [], fetch: [] };
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  const u = String(url);
  if (u === MODEL_URL) {
    const body = options && typeof options.body === 'string' ? JSON.parse(options.body) : null;
    calls.model.push(body);
    const isChatCall = !!(body && Array.isArray(body.tools) && body.tools.length > 0);
    const r = isChatCall && modelResponder ? modelResponder(body) : finalText('{"outdated":[],"labels":[],"sections":[]}');
    return r instanceof Response ? r : Response.json(r);
  }
  if (u === SEARCH_URL) {
    const body = options && typeof options.body === 'string' ? JSON.parse(options.body) : {};
    const prompt = String((body.messages && body.messages[0] && body.messages[0].content) || '');
    const query = prompt.replace(/^.*?：/, '');
    calls.search.push(query);
    const r = searchResponder ? searchResponder(query) : [];
    if (r instanceof Response) return r;
    const results = Array.isArray(r) ? r : [];
    return Response.json({
      content: results.length ? [{ type: 'web_search_tool_result', content: results.map((s) => ({
        type: 'web_search_result', url: s.url, title: s.title, page_age: s.page_age || '',
        citations: [{ cited_text: s.snippet || '' }],
      })) }] : [],
      usage: { server_tool_use: { web_search_requests: 1 }, input_tokens: 100, output_tokens: 50 },
    });
  }
  if (u === FETCH_URL) {
    const body = options && typeof options.body === 'string' ? JSON.parse(options.body) : {};
    calls.fetch.push(body.url);
    const page = fetchResponder ? fetchResponder(body.url) : null;
    if (page instanceof Response) return page;
    if (!page) return new Response('not found', { status: 404 });
    return Response.json({ title: page.title || '', content: page.content || '' });
  }
  // 直连兜底或任何未预期的外呼：给 403（不是网络错误，避免误当成成功）；测试结束断言 calls 数量。
  return new Response('stub: unexpected outbound ' + u, { status: 403 });
};
let searchResponder = null;
let fetchResponder = null;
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
let modelCalls = 0;
async function chat(text, { conversationId = 'conv-r8-mr', turnId, handler } = {}) {
  modelCalls = 0;
  calls.model.length = 0; calls.search.length = 0; calls.fetch.length = 0;
  modelResponder = handler || (() => finalText('好的。'));
  const res = await chatRoute.POST(new Request('http://127.0.0.1:3820/api/chat', {
    method: 'POST',
    headers: { cookie: cookie, 'content-type': 'application/json', 'x-requested-with': 'fetch', origin: 'http://127.0.0.1:3820' },
    body: JSON.stringify({ text, conversationId, turnId }),
  }));
  const raw = await res.text();
  const events = parseSse(raw);
  const toolEvents = events.filter((e) => e.event === 'tool.started' || e.event === 'tool.result');
  return {
    status: res.status, raw, events, toolEvents,
    text: events.filter((e) => e.event === 'message.delta').map((e) => (e.data && e.data.delta) || '').join(''),
    bodies: calls.model.filter((b) => b && Array.isArray(b.tools) && b.tools.length > 0),
    searchCalls: calls.search.slice(), fetchCalls: calls.fetch.slice(),
  };
}
const hashFromText = (text) => { const m = /\/api\/generate\/v1\/artifacts\/([A-Za-z0-9_-]{64})/.exec(String(text || '')); return m ? m[1] : null; };
async function download(hash) {
  const res = await downloadRoute.GET(new Request('http://127.0.0.1:3820/api/generate/v1/artifacts/' + hash + '?dl=1', { headers: { cookie } }), { params: Promise.resolve({ hash }) });
  return { status: res.status, buf: Buffer.from(await res.arrayBuffer()), contentType: res.headers.get('content-type') || '' };
}
const entryOf = (hash) => artifactStore.getWorkArtifact(owner, hash).entry;
const ledgerRun = (runId) => ledger.get({ actor: owner, runId });
const toolsOf = (body) => (body && Array.isArray(body.tools) ? body.tools : []).map((t) => (t && t.function && t.function.name) || t.type || '').filter(Boolean);
const promptOfBodies = (bodies) => (bodies || []).map((b) => (Array.isArray(b.messages) ? b.messages : []).map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n')).join('\n');

// ---------------- 来源夹具（真实 AI 垂直源域名；正文为测试夹具） ----------------
const AI1_URL = 'https://www.jiqizhixin.com/articles/2026-12-15-openai-model';
const AI2_URL = 'https://www.qbitai.com/2026/12/12345.html';
const AI3_URL = 'https://www.zhidx.com/p/2026-12-15-agent.html';
const AI1 = { url: AI1_URL, title: 'OpenAI 发布新一代多模态大模型，推理成本下降一半', snippet: '机器之心报道：新模型在推理基准上提升明显，API 价格下调。', page_age: '2 hours ago' };
const AI1_DUP = { url: AI1_URL + '?utm_source=wechat', title: 'OpenAI 发布新一代多模态大模型，推理成本下降一半', snippet: '同一篇文章的追踪链接', page_age: '2 hours ago' };
const AI2 = { url: AI2_URL, title: 'DeepSeek 开源新一代推理模型，代码能力再提升', snippet: '量子位消息：新模型已在官方仓库开源，支持更长上下文。', page_age: '2026-12-15' };
const AI3 = { url: AI3_URL, title: 'AI 智能体进入企业办公：三家公司发布新工具', snippet: '智东西：智能体产品今日集中发布，主打自动处理文档与表格。', page_age: '今天' };
const GEN1 = { url: 'https://36kr.com/p/1234567890', title: '今日科技速览：vivo 新机发布，主打影像与续航', snippet: '手机新品发布，主打影像与续航。', page_age: '1 hour ago' };
const GEN2 = { url: 'https://sspai.com/post/90001', title: '本周效率工具推荐：待办与笔记模板', snippet: '几款效率工具更新。', page_age: '昨天' };
const FETCH_PAGES = {
  [AI1_URL]: { title: AI1.title, content: '# OpenAI 新模型\n\n机器之心 12 月 15 日消息，OpenAI 今日发布新一代多模态大模型，推理成本较上一代下降一半。新模型已向开发者开放 API，输入价格同步下调。' },
  [AI2_URL]: { title: AI2.title, content: '# DeepSeek 新模型\n\n量子位 12 月 15 日消息，DeepSeek 今日开源新一代推理模型，代码能力较上一代提升，支持更长上下文，权重已上传官方仓库。' },
  [AI3_URL]: { title: AI3.title, content: '# AI 智能体\n\n智东西 12 月 15 日消息，三家公司今日发布企业办公智能体工具，主打自动处理文档与表格，按席位收费。' },
};

async function login(username) {
  const req = new Request('http://127.0.0.1:3820/api/tomorrow/authn/login', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch', origin: 'http://127.0.0.1:3820' },
    body: JSON.stringify({ username, password: PASSWORD }),
  });
  const res = await loginRoute.POST(req);
  assert.equal(res.status, 200, 'login: ' + (await res.clone().text()));
  return (res.headers.get('set-cookie') || '').split(';', 1)[0];
}
const cookie = await login(OWNER_USER);
const NOW = Date.parse('2026-12-15T12:00:00+08:00');

// ============================================================================
// ① 纯函数：研究计划触发（研究型材料才触发；周报/提案/更新/学习计划不触发）
// ============================================================================
test('① materialResearchPlanFor：时效/研究型材料才触发；普通周报/提案/更新/学习计划不触发', () => {
  const plan = sourcesMod.materialResearchPlanFor('帮我做一个今日ai动态的可视化材料', { nowMs: NOW, formatHint: 'page' });
  assert.ok(plan, '目标句应触发研究');
  assert.equal(plan.topicKind, 'ai');
  assert.equal(plan.topicLabel, 'AI');
  assert.ok(plan.queries.length >= 3, '多 query');
  assert.ok(plan.queries.every((q) => q.length <= 128), 'query ≤128 字');
  assert.ok(plan.queries.some((q) => /机器之心|量子位/.test(q)), 'AI 垂直源进检索词');
  assert.ok(plan.queries.every((q) => q.includes('2026年12月15日') || q.includes('12月15日')), '按 Asia/Shanghai 当日日期检索');
  assert.ok(plan.followupQueries.length >= 2, '有补搜换源 queries');
  assert.ok(sourcesMod.materialResearchPlanFor('帮我做一份今日AI新闻简报', { nowMs: NOW }), '新闻简报触发');
  assert.ok(sourcesMod.materialResearchPlanFor('帮我写一份2026年AI行业调研报告', { nowMs: NOW }), '调研报告触发');
  assert.ok(sourcesMod.materialResearchPlanFor('帮我查一下今天的AI新闻，整理成一份材料', { nowMs: NOW }), '带查/搜的材料触发');
  assert.ok(sourcesMod.materialResearchPlanFor('整理一份关于新能源汽车市场的调研报告', { nowMs: NOW }), '非 AI 调研触发（主题随句）');
  assert.ok(sourcesMod.materialResearchPlanFor('做一个可视化ai材料', { nowMs: NOW, formatHint: 'page' }), 'R8.11：可视化+AI材料（无今日/动态词）也触发研究');
  const nope = [
    '给带豆包去洗澡写份周报',
    '把带豆包去洗澡的周报更新一下，加上最新进展',
    '把客户提案改成给客户看的版本',
    '用提案模板给带豆包去洗澡做一份提案文档',
    '帮我做一个AI学习计划',
    '帮我做一个产品发布会的材料',
    '帮我写一份本周工作汇报',
    '帮我把AI项目周报整理成材料',
  ];
  for (const t of nope) assert.equal(sourcesMod.materialResearchPlanFor(t, { nowMs: NOW }), null, '不应触发研究：' + t);
  assert.equal(sourcesMod.materialResearchEnabled({}), true, '默认开');
  assert.equal(sourcesMod.materialResearchEnabled({ TOMORROW_MATERIAL_RESEARCH: '0' }), false, '=0 可回滚');
});

// ============================================================================
// ② 纯函数：来源归一/去重/排序（AI 相关优先、AI 垂直源优先；泛科技不冒充 AI）
// ============================================================================
test('② mergeResearchSources：URL 归一/去重、AI 相关与垂直源加权、泛科技降为相关科技动态', () => {
  const merged = sourcesMod.mergeResearchSources([
    { ...GEN1, query: 'q1', provider: 'deepseek' },
    { ...AI1, query: 'q1', provider: 'deepseek' },
    { ...AI1_DUP, query: 'q3', provider: 'deepseek' },
    { ...AI2, query: 'q2', provider: 'deepseek' },
    { ...AI3, query: 'q3', provider: 'deepseek' },
    { ...GEN2, query: 'q2', provider: 'deepseek' },
    { url: 'javascript:alert(1)', title: 'bad' },
    { url: 'https://www.jiqizhixin.com/articles/2026-12-15-openai-model#comments', title: 'fragment dup' },
  ], { topicKind: 'ai', topic: 'AI', date: { iso: '2026-12-15', m: 12, d: 15 } });
  assert.equal(merged.length, 5, '6 条真实 + 追踪/片段重复合并为 5；非法 URL 丢弃');
  const ai = merged.filter((s) => s.primary);
  const other = merged.filter((s) => !s.primary);
  assert.equal(ai.length, 3, '3 条 AI 直接相关');
  assert.equal(other.length, 2, '2 条相关科技/泛科技');
  for (const s of ai) assert.equal(s.aiRelevant, true, 'AI 相关: ' + s.title);
  for (const s of other) assert.equal(s.aiRelevant, false, '非 AI 不得标成 AI: ' + s.title);
  assert.ok(merged.slice(0, 3).every((s) => s.primary), 'AI 相关全部排在泛科技前面');
  assert.equal(merged[0].url, AI1_URL, '垂直 AI 源（机器之心，2 小时前）排第一');
  assert.ok(merged.filter((s) => s.host === 'jiqizhixin.com').length === 1, '同一文章 utm 变体去重');
  assert.equal(merged.find((s) => s.url === AI1_URL).queries.length, 2, '重复项保留多个命中 query');
  assert.ok(merged.findIndex((s) => s.host === 'qbitai.com') < merged.findIndex((s) => s.host === 'sspai.com'), 'AI 垂直源排在效率工具站前');
  // 非 AI 主题：不把泛 AI 站硬抬成 related
  const otherTopic = sourcesMod.mergeResearchSources([{ ...GEN1, query: 'q' }, { ...AI1, query: 'q' }], { topicKind: 'other', topic: '新能源汽车', date: { iso: '2026-12-15', m: 12, d: 15 } });
  assert.ok(otherTopic.every((s) => s.primary === false), '主题不匹配的来源不冒充主题相关');
});

// ============================================================================
// ③ 纯函数：研究提示块 + 参考来源兜底
// ============================================================================
test('③ formatResearchBlock：含 [n]/URL/范围局限/硬要求（不反问偏好）；appendReferenceList：缺则补、已有 URL 不重复', () => {
  const research = {
    ok: true, topicKind: 'ai', topic: 'AI', topicLabel: 'AI', date: '2026-12-15', dateLabel: '2026年12月15日', rounds: 1, queries: ['q1', 'q2'],
    sources: [
      { n: 1, title: AI1.title, url: AI1_URL, site: '机器之心', host: 'jiqizhixin.com', publishedAt: '2 hours ago', snippet: AI1.snippet, excerpt: AI1.snippet, body: 'OpenAI 今日发布新一代多模态大模型，推理成本较上一代下降一半。', bodyStatus: 'read', aiRelevant: true, primary: true },
      { n: 2, title: AI2.title, url: AI2_URL, site: '量子位', host: 'qbitai.com', publishedAt: '2026-12-15', snippet: AI2.snippet, excerpt: AI2.snippet, body: '', bodyStatus: 'snippet_only', aiRelevant: true, primary: true },
      { n: 3, title: GEN1.title, url: GEN1.url, site: '36氪', host: '36kr.com', publishedAt: '1 hour ago', snippet: GEN1.snippet, excerpt: GEN1.snippet, body: '', bodyStatus: 'snippet_only', aiRelevant: false, primary: false },
    ],
    primaryCount: 2, otherCount: 1, readCount: 1, primaryReadCount: 1,
    limited: true,
    gaps: ['今日公开信息有限：仅 2 条确定 AI 消息 + 1 条相关科技动态（检索日 2026年12月15日）。'],
  };
  const block = sourcesMod.formatResearchBlock(research);
  assert.match(block, /本轮真实联网研究结果/, '研究块标识');
  assert.match(block, /\[1\] OpenAI 发布新一代多模态大模型/);
  assert.match(block, /https:\/\/www\.jiqizhixin\.com\/articles\/2026-12-15-openai-model/, '真实 URL 进提示');
  assert.match(block, /相关科技动态（非AI）/, '非 AI 来源单列标注');
  assert.match(block, /已读正文/);
  assert.match(block, /范围与局限：今日公开信息有限：仅 2 条确定 AI 消息 \+ 1 条相关科技动态/);
  assert.match(block, /每条作为「今日\/最新」事实写出的信息，必须出自上面 \[n\] 来源/, '要求 [n] 引用');
  assert.match(block, /## 参考来源/, '要求文末参考来源');
  assert.match(block, /绝不写也不问.*要不要以后扩大来源/, '明确禁止偏好反问');
  assert.match(block, /照常 4:40/, '明确禁止假承诺（是禁令，不是承诺）');
  assert.match(block, /仍必须调用 generate_visual_page/, '同轮交付文件提醒');
  // 无来源/失败：诚实说明，不编造
  const empty = sourcesMod.formatResearchBlock({ ok: false, topicKind: 'ai', topicLabel: 'AI', dateLabel: '2026年12月15日', rounds: 2, queries: ['q'], sources: [], primaryCount: 0, otherCount: 0, readCount: 0, primaryReadCount: 0, limited: true, gaps: ['本轮联网研究未取得可用公开来源（联网搜索失败）；材料只依据用户原话与已知信息，不编造。'], failures: [{ query: 'q', message: 'stateless' }] });
  assert.match(empty, /来源清单：（空/, '无来源时来源清单为空');
  assert.match(empty, /未取得可用公开来源/, '研究失败如实写');
  assert.equal((empty.match(/https?:\/\//g) || []).length, 0, '无来源时不得出现任何编造 URL');
  // appendReferenceList
  const md = '# 今日 AI 动态\n\n## 今日要闻\n- OpenAI 发布新一代多模态大模型 [1]\n';
  const withRefs = sourcesMod.appendReferenceList(md, research.sources);
  assert.match(withRefs, /## 参考来源/);
  assert.match(withRefs, /【1】OpenAI 发布新一代多模态大模型[^\n]* — https:\/\/www\.jiqizhixin\.com\/articles\/2026-12-15-openai-model/);
  assert.match(withRefs, /【2】DeepSeek 开源新一代推理模型[^\n]* — https:\/\/www\.qbitai\.com\/2026\/12\/12345\.html/);
  assert.match(withRefs, /【3】今日科技速览[^\n]* — https:\/\/36kr\.com\/p\/1234567890/);
  assert.equal(withRefs.includes('- [1]'), false, '参考来源用纯段落而非 - 列表（避免可视化页按冒号拆 URL）');
  const pdfLines = pdfMod.pdfMarkdownLines(withRefs).map((l) => l.text).join('\n');
  assert.ok(pdfLines.includes('参考来源') && pdfLines.includes('https://www.jiqizhixin.com/articles/2026-12-15-openai-model'), 'PDF 文本行保留参考来源 + 完整 URL');
  assert.ok(withRefs.includes(md.trim()), '原正文保留');
  const again = sourcesMod.appendReferenceList(withRefs, research.sources);
  assert.equal(again, withRefs, '已按规范列全 → 幂等不重复追加');
  // 模型自己写了列表式参考来源（且少列）→ 规范段落替换整节（不重复开节、旧列表格式被去掉、URL 只出现一次）
  const partial = '# 标题\n\n## 参考来源\n- [1] ' + AI1.title + ' — ' + AI1_URL + '\n';
  const patched = sourcesMod.appendReferenceList(partial, research.sources);
  assert.equal((patched.match(/## 参考来源/g) || []).length, 1, '不重复开参考来源节');
  assert.match(patched, /【2】DeepSeek/);
  assert.equal(patched.includes('- [1]'), false, '旧列表式参考来源被规范段落替换');
  assert.equal((patched.match(new RegExp(AI1_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) || []).length, 1, '已有 URL 不重复');
  assert.equal(sourcesMod.appendReferenceList(md, []), md, '无来源不改正文');
});

// ============================================================================
// ④ 纯函数：记忆相关性收紧（禁止「做成材料」泛词误配；artifact strict 更严）
// ============================================================================
test('④ 记忆相关性：泛词「做成材料」不再命中；artifact strict 要求 ≥2 个非泛词；相关记忆仍命中', () => {
  const query = '帮我做一个今日ai动态的可视化材料';
  const loose = links.selectRelevantMemoryRefs(owner, { query, now: NOW });
  assert.equal(loose.some((x) => x.factId === F_MAKE_MATERIAL), false, '「做成材料」类泛词记忆不得被普通检索拉进来');
  const strict = links.selectRelevantMemoryRefs(owner, { query, now: NOW, strict: true });
  assert.equal(strict.length, 0, 'AI 动态材料没有强相关记忆来源 → 空（不拿泛词凑数）');
  const dogQ = '给带豆包去洗澡写份周报';
  const dogStrict = links.selectRelevantMemoryRefs(owner, { query: dogQ, now: NOW, strict: true }).map((x) => x.factId);
  assert.ok(dogStrict.includes(F_DOG_TWO), '≥2 个非泛词命中（带豆/豆包/去洗/洗澡）→ 真实相关记忆保留');
  assert.equal(dogStrict.includes(F_DOG_ONE), false, '仅 1 个命中（豆包）在 strict 下不算 artifact 来源');
  assert.equal(dogStrict.includes(F_OTHER), false, '无关记忆不命中');
  const dogLoose = links.selectRelevantMemoryRefs(owner, { query: dogQ, now: NOW }).map((x) => x.factId);
  assert.ok(dogLoose.includes(F_DOG_ONE), '任务/普通检索保持较宽口径（单命中仍可）');
  assert.equal(dogLoose.includes(F_OTHER), false);
  assert.equal(links.isGenericRelevanceBigram('材料'), true);
  assert.equal(links.isGenericRelevanceBigram('做成'), true);
  assert.equal(links.isGenericRelevanceBigram('豆包'), false);
});

// ============================================================================
// ⑤ sink：workArtifactStore 保留 web/url；workOverview 不把外部网页来源记成 sourceOrphan
// ============================================================================
test('⑤ workArtifactStore 的 sanitize：白名单 web + 保留 http(s) url；无凭证/非法 url 丢弃；其它类型行为不变', () => {
  assert.ok(artifactStore.ARTIFACT_SOURCE_TYPES.includes('web'));
  const cleaned = artifactStore.sanitizeArtifactSources([
    { type: 'web', id: 'web:' + AI1_URL, url: AI1_URL + '?utm_source=x', label: AI1.title, excerpt: AI1.snippet, source: '机器之心' },
    { type: 'web', id: 'web:bad', url: 'javascript:alert(1)', label: 'bad' },
    { type: 'web', id: 'web:creds', url: 'https://user:pass@example.test/x', label: 'creds' },
    { type: 'web', id: 'web:sk', url: 'https://example.test/x?token=sk-abcdefghijklmnopqrstuv', label: 'token' },
    { type: 'memory', id: 'fact-1', factId: 'fact-1', memoryId: 'fact-1', label: '记忆来源' },
    { type: 'unknown', id: 'legacy-x', label: '旧未知类型' },
  ]);
  const webs = cleaned.filter((s) => s.type === 'web');
  assert.equal(webs.length, 2, '2 条合法 web（带 url 的；token 查询参数被剥掉后仍合法）');
  assert.equal(webs[0].url, AI1_URL + '?utm_source=x', 'url 保留（≤500）');
  assert.equal(webs[0].label, AI1.title);
  assert.equal(cleaned.some((s) => s.type === 'web' && /javascript|user:pass/.test(s.url || '')), false, '非法/带凭证 URL 不进 sources');
  assert.equal(cleaned.find((s) => s.id === 'fact-1').type, 'memory', 'memory 类型不变');
  assert.equal(cleaned.find((s) => s.id === 'legacy-x').type, 'unknown', '未知类型仍归 unknown（旧行为不变）');
  const tooLong = artifactStore.sanitizeArtifactSources([{ type: 'web', id: 'web:long', url: 'https://example.test/' + 'a'.repeat(600), label: 'long' }]);
  assert.equal(tooLong.length, 0, '超长 URL（>500）不落盘');
  assert.equal(webs[1].url.includes('sk-'), false, 'token 查询参数已剥离');
});

test('⑥ workOverview 审计：web 来源不当作内部实体引用（不产生 unresolved/sourceOrphan）', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r8-wo-web-'));
  try {
    const hash = 'W'.repeat(64);
    fs.writeFileSync(path.join(tmp, 'work-artifacts.json'), JSON.stringify({ version: 1, items: [{
      owner: 'wo-owner', hash, kind: 'visual', template: null, title: '今日 AI 动态', filename: 'ai.html',
      downloadUrl: '/api/generate/v1/artifacts/' + hash, requestKey: 'r8-wo-1', origin: 'chat.visual', conversationId: 'conv-1',
      gaps: [], sourcesCount: 2,
      sections: [{ id: 'body', kind: 'text', title: '正文', sourceRefs: ['web:' + AI1_URL, 'web:' + AI2_URL] }],
      sources: [{ type: 'web', id: 'web:' + AI1_URL, url: AI1_URL, label: AI1.title, excerpt: 'AI 要闻' }, { type: 'web', id: 'web:' + AI2_URL, url: AI2_URL, label: AI2.title, excerpt: 'AI 要闻' }],
      createdAt: '2026-12-15T04:00:00.000Z',
    }] }));
    const scan = workOverview.scanWorkCoverage({ dataDir: tmp, owner: 'wo-owner' });
    const art = scan.domains.artifacts;
    assert.equal(art.total, 1);
    assert.equal(art.sourceOrphan, 0, 'web-only 来源不算孤儿: ' + JSON.stringify({ orphan: art.sourceOrphan, gaps: art.gaps }));
    assert.equal(art.basis.explicit, 1, 'basis 仍为 explicit（有真实来源）');
    // 对照：未知内部 id（非 web）仍按原规则判 unresolved → 防止把审计整体放水
    fs.writeFileSync(path.join(tmp, 'work-artifacts.json'), JSON.stringify({ version: 1, items: [{
      owner: 'wo-owner', hash: 'X'.repeat(64), kind: 'visual', template: null, title: 'bad', filename: 'bad.html',
      downloadUrl: '/api/generate/v1/artifacts/' + 'X'.repeat(64), requestKey: 'r8-wo-2', origin: 'chat.visual', conversationId: 'conv-1',
      gaps: [], sourcesCount: 1, sections: [{ id: 'body', kind: 'text', title: '正文', sourceRefs: ['mystery-1'] }],
      sources: [{ type: 'task', id: 'mystery-1', label: '悬空任务' }], createdAt: '2026-12-15T04:00:00.000Z',
    }] }));
    const scan2 = workOverview.scanWorkCoverage({ dataDir: tmp, owner: 'wo-owner' });
    assert.equal(scan2.domains.artifacts.sourceOrphan, 1, '非 web 的悬空内部引用仍算 orphan（审计未放水）');
  } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } }
});

// ============================================================================
// ⑦ 编排：runWebResearch 可注入依赖（多 query、去重、补搜、部分失败、全失败）
// ============================================================================
test('⑦ runWebResearch：多 query 并发 → 去重/AI 优先 → 只对 primary 读正文；不足补搜一轮；全失败 ok:false 且零来源', async () => {
  const plan = sourcesMod.materialResearchPlanFor('帮我做一个今日ai动态的可视化材料', { nowMs: NOW, formatHint: 'page' });
  const seenQueries = [];
  const fetched = [];
  const searchImpl = async ({ query }) => {
    seenQueries.push(query);
    if (query.includes('最新动态')) return { ok: true, provider: 'deepseek', sources: [AI1, GEN1, AI1_DUP] };
    if (query.includes('要闻')) return { ok: true, provider: 'deepseek', sources: [AI2, GEN2] };
    if (query.includes('机器之心 量子位')) return { ok: true, provider: 'deepseek', sources: [AI3, AI1] };
    return { ok: true, provider: 'deepseek', sources: [] };
  };
  const fetchImpl = async ({ url }) => {
    fetched.push(url);
    const p = FETCH_PAGES[url];
    return p ? { ok: true, url, title: p.title, text: p.content, provider: 'deepseek', weak: false } : { ok: false, code: 'fetch.http_404', message: '404' };
  };
  const r = await sourcesMod.runWebResearch({ plan, actor: 'u1', env: process.env, searchImpl, fetchImpl });
  assert.equal(seenQueries.length, 3, '第一轮 3 组 query 都发出（多 query）');
  assert.ok(seenQueries.some((q) => q.includes('机器之心')), 'AI 垂直源 query 发出');
  assert.equal(r.ok, true);
  assert.equal(r.rounds, 1, '来源充足（3 条 AI + 已读正文）→ 不补搜');
  assert.deepEqual(r.sources.map((s) => s.url), [AI1_URL, AI2_URL, AI3_URL, GEN1.url, GEN2.url], 'AI 优先 + 去重顺序');
  assert.equal(r.primaryCount, 3);
  assert.equal(r.otherCount, 2);
  assert.equal(r.readCount, 3, '3 条 primary 都读到正文');
  assert.equal(r.primaryReadCount, 3);
  assert.equal(r.limited, false);
  assert.deepEqual(r.gaps, [], '来源充足无局限 gap');
  assert.deepEqual([...fetched].sort(), [AI1_URL, AI2_URL, AI3_URL].sort(), '只读 primary 头部，不浪费读泛科技');
  assert.ok(r.sources[0].body.includes('推理成本较上一代下降一半'), '正文节选进来源');
  assert.equal(r.sources[3].bodyStatus, 'snippet_only', '未读正文的只保留摘要');
  // 不足 → 补搜一轮 + 部分抓取失败保留摘要 + 局限 gap
  const q2 = [];
  const f2 = [];
  const search2 = async ({ query }) => {
    q2.push(query);
    if (q2.length <= 3) {
      if (query.includes('最新动态')) return { ok: true, provider: 'deepseek', sources: [{ url: 'https://www.qbitai.com/2026/12/777.html', title: 'AI 编程工具今日更新，支持新模型', snippet: '量子位：AI 编程工具发布更新，接入新模型。', page_age: '3 hours ago' }, GEN1] };
      if (query.includes('要闻')) return { ok: true, provider: 'deepseek', sources: [GEN2] };
      return { ok: true, provider: 'deepseek', sources: [] };
    }
    return { ok: false, message: '补充搜索限流' };
  };
  const fetch2 = async ({ url }) => {
    f2.push(url);
    if (url.includes('qbitai.com')) return { ok: true, url, title: 'AI 编程工具今日更新', text: '量子位消息：AI 编程工具今日更新，接入新模型，支持新的代码生成能力，已在官网开放。', provider: 'deepseek', weak: false };
    return { ok: false, code: 'fetch.blocked', message: '被拦' };
  };
  const r2 = await sourcesMod.runWebResearch({ plan, actor: 'u1', env: process.env, searchImpl: search2, fetchImpl: fetch2 });
  assert.equal(r2.rounds, 2, '来源不足 → 补搜一轮');
  assert.equal(q2.length, 5, '3 + 2 补搜 query');
  assert.equal(r2.ok, true);
  assert.equal(r2.primaryCount, 1);
  assert.equal(r2.otherCount, 2);
  assert.equal(r2.limited, true);
  assert.ok(r2.gaps.some((g) => /^今日公开信息有限：仅 1 条确定 AI 消息 \+ 2 条相关科技动态/.test(g)), '局限 gap 形态: ' + JSON.stringify(r2.gaps));
  assert.ok(f2.includes('https://www.qbitai.com/2026/12/777.html'));
  assert.ok(r2.sources[0].bodyStatus === 'read', '读到的那条标已读正文');
  assert.ok(r2.sources.slice(1).every((s) => s.bodyStatus === 'snippet_only'), '抓取失败保留摘要线索');
  // 全失败：ok:false + 零来源 + 诚实 gaps（绝不编）
  let failedCalls = 0;
  const r3 = await sourcesMod.runWebResearch({ plan, actor: 'u1', env: process.env,
    searchImpl: async () => { failedCalls += 1; return { ok: false, message: 'deepseek 搜索返回 500' }; },
    fetchImpl: async () => { throw new Error('不应读正文（没有来源）'); } });
  assert.equal(r3.ok, false);
  assert.equal(r3.code, 'research.no_sources');
  assert.deepEqual(r3.sources, [], '全失败零来源，不编');
  assert.equal(r3.rounds, 2, '失败也会补搜一次再放弃');
  assert.equal(failedCalls, 5);
  assert.equal(r3.limited, true);
  assert.match(r3.gaps[0], /本轮联网研究未取得可用公开来源/);
});

// ============================================================================
// ⑧ 端到端：真实 /api/chat（同轮交付可视化页）→ 研究步骤 + 生成步骤进 run-ledger；页面含参考来源+URL；artifact.sources 是真实网页
// ============================================================================
test('⑧ 目标句端到端：多源研究 → 同轮生成可视化页；run-ledger 含 ds_web_tools+generate_visual_page；页面/来源真实；无「做成材料」记忆', async () => {
  const turnId = 'r8-vis-turn-1';
  searchResponder = (q) => {
    if (q.includes('最新动态')) return [AI1, GEN1, AI1_DUP];
    if (q.includes('要闻')) return [AI2, GEN2];
    if (q.includes('机器之心 量子位')) return [AI3, AI1];
    return [];
  };
  fetchResponder = (url) => FETCH_PAGES[url] || null;
  let step = 0;
  const r = await chat('帮我做一个今日ai动态的可视化材料', {
    turnId,
    handler: (body) => {
      step += 1;
      if (step === 1) {
        assert.ok(toolsOf(body).includes('generate_visual_page'), '研究后仍给生成工具');
        assert.equal(toolsOf(body).includes('news_search'), false, '研究轮撤掉旧 news_search（固定 RSS 前 6 标题不再可用）');
        assert.deepEqual(toolsOf(body).slice().sort(), ['generate_document', 'generate_visual_page'], '研究轮只留生成工具（不让 news_search/其它查询耗光 3 轮 → 同轮稳定交付）');
        return toolCall('r8-vis-call-1', 'generate_visual_page', {
          title: '今日 AI 动态 · 2026年12月15日',
          subtitle: '多源联网研究整理的 3 条 AI 要闻 + 2 条科技动态',
          // 模型只写了事实与 [n] 引用、故意不写参考来源：由系统兜底补「## 参考来源」（真实 URL）
          markdown: '# 今日 AI 动态\n\n## 今日 AI 要闻\n- OpenAI 发布新一代多模态大模型，推理成本下降一半 [1]\n- DeepSeek 开源新一代推理模型，代码能力再提升 [2]\n- AI 智能体进入企业办公：三家公司发布新工具 [3]\n\n## 相关科技动态\n- vivo 新机发布，主打影像与续航 [4]\n',
        });
      }
      return finalText('今日 AI 动态页面做好了，点开下面的页面卡就能看；参考来源已列在文末。');
    },
  });
  assert.equal(r.status, 200, 'chat 200: ' + r.raw.slice(0, 300));
  // —— 研究真实发生：3 组 query、3 个 AI 垂直正文被抓、补搜未触发 ——
  assert.equal(r.searchCalls.length, 3, '3 组 query（多源）: ' + JSON.stringify(r.searchCalls));
  assert.ok(r.searchCalls.some((q) => q.includes('机器之心')), 'AI 垂直源检索词');
  assert.equal(r.fetchCalls.length, 3, '读 3 条 AI 直接相关来源的正文: ' + JSON.stringify(r.fetchCalls));
  assert.ok(r.fetchCalls.every((u) => /jiqizhixin\.com|qbitai\.com|zhidx\.com/.test(u)), '只读 AI 垂直源正文');
  // —— 提示层：真实来源/URL/[n]/成文要求都进了模型输入；旧 RSS 标题不在 ——
  const prompt = promptOfBodies(r.bodies);
  assert.match(prompt, /本轮真实联网研究结果/);
  assert.match(prompt, /OpenAI 发布新一代多模态大模型/);
  assert.ok(prompt.includes(AI2_URL), '研究来源 URL 进模型输入');
  assert.match(prompt, /正文节选：/);
  assert.match(prompt, /相关科技动态（非AI）/);
  assert.match(prompt, /必须出自上面 \[n\] 来源/);
  assert.match(prompt, /## 参考来源/);
  assert.match(prompt, /不要拿问题收尾|绝不写也不问/, '偏好反问禁令在场');
  assert.match(prompt, /交付后收口/, '软邀约收口要求进提示');
  assert.match(prompt, /再说一句『做』\/『继续』/, '不得把「再说一句做/继续」推回用户');
  assert.match(prompt, /本周效率工具推荐[^\n]*相关科技动态（非AI）/, '泛科技只能作「相关科技动态（非AI）」列出，不冒充 AI 消息');
  // —— SSE 留痕：真实研究工具事件 + 生成工具事件 ——
  const started = r.toolEvents.filter((e) => e.event === 'tool.started').map((e) => e.data.tool);
  assert.ok(started.includes('deepseek_web_search'), 'SSE 有 deepseek_web_search: ' + started.join(','));
  assert.ok(started.includes('web_fetch'), 'SSE 有 web_fetch: ' + started.join(','));
  assert.ok(started.includes('generate_visual_page'), 'SSE 有 generate_visual_page');
  const searchOk = r.toolEvents.filter((e) => e.event === 'tool.result' && e.data.tool === 'deepseek_web_search');
  assert.ok(searchOk.length >= 3 && searchOk.every((e) => e.data.ok === true), '搜索 tool.result ok');
  // —— run-ledger：研究步骤 + 生成步骤都在 ——
  const run = ledgerRun(turnId);
  assert.ok(run, 'run-ledger 有本轮 run: ' + turnId);
  const stepNames = (run.steps || []).map((s) => s.name);
  assert.ok(stepNames.includes('ds_web_tools'), 'run-ledger 含研究步骤 ds_web_tools: ' + stepNames.join(','));
  assert.ok(stepNames.includes('generate_visual_page'), 'run-ledger 含生成步骤 generate_visual_page: ' + stepNames.join(','));
  assert.equal((run.steps || []).find((s) => s.name === 'ds_web_tools').ok, true, '研究步骤 ok');
  // —— 同轮交付文件：页面卡 + 真实可打开 HTML ——
  assert.match(r.text, /【页面】visual-AI-2026-12-15-/, '同轮交付页面卡（没有退化成只聊天）: ' + r.text.slice(-160));
  const hash = hashFromText(r.text);
  assert.ok(hash && /^[A-Za-z0-9_-]{64}$/.test(hash), '页面 hash');
  const dl = await download(hash);
  assert.equal(dl.status, 200, '页面可打开');
  assert.match(dl.contentType, /text\/html/);
  const html = dl.buf.toString('utf8');
  assert.match(html, /参考来源/, '页面正文含参考来源节（系统兜底补入）');
  for (const u of [AI1_URL, AI2_URL, AI3_URL, GEN1.url, GEN2.url]) assert.ok(html.includes(u), '页面含真实 URL: ' + u);
  assert.ok(html.includes('OpenAI 发布新一代多模态大模型'), '页面有真实来源标题');
  assert.equal(/4:40|要不要以后|照常|扩大来源|下次要不要|固定做成/.test(html), false, '页面不含偏好追问/「照常 4:40 汇报」');
  assert.equal(html.includes('数据来自你给的对话内容'), false, 'QA：真实联网材料页脚不再写「数据来自你给的对话内容」');
  assert.ok(html.includes('数据来自本轮联网公开来源'), '页脚如实写联网公开来源（5 条，见参考来源）');
  // —— artifact registry：sources 是真实网页（不是「做成材料」记忆） ——
  const entry = entryOf(hash);
  assert.ok(entry, '产物已登记');
  assert.equal(entry.origin, 'chat.visual');
  assert.equal(entry.template, null);
  assert.ok(Array.isArray(entry.sources) && entry.sources.length >= 3, 'sources 非空');
  const webs = entry.sources.filter((s) => s.type === 'web');
  assert.equal(webs.length, 5, '5 条真实网页来源全部登记: ' + JSON.stringify(entry.sources.map((s) => [s.type, s.id])));
  assert.ok(webs.every((s) => /^https?:\/\//.test(s.url || '')), '每条 web 来源带真实 url');
  assert.deepEqual(webs.map((s) => s.url), [AI1_URL, AI2_URL, AI3_URL, GEN1.url, GEN2.url], '来源顺序=AI 直接相关优先');
  assert.equal(entry.sources.some((s) => s.type === 'memory' && s.factId === F_MAKE_MATERIAL), false, '「做成材料」记忆不得进 sources');
  assert.equal(JSON.stringify(entry.sources).includes('做成材料'), false, 'sources 不含「做成材料」');
  assert.equal(entry.sourcesCount, entry.sources.length, 'sourcesCount 一致');
  for (const u of [AI1_URL, AI2_URL, AI3_URL]) assert.ok(entry.sources.some((s) => s.id.startsWith('web:') && s.id.includes(u.replace(/^https?:\/\//, ''))), 'sections.sourceRefs 可反查的 web id: ' + u);
  assert.equal(new Set(entry.sources.map((s) => s.type + ':' + s.id)).size, entry.sources.length, 'sources 去重');
  const refs = entry.sections[0].sourceRefs;
  const ids = new Set(entry.sources.map((s) => s.id));
  assert.ok(refs.length >= 3, 'sections.sourceRefs 写来源引用');
  for (const ref of refs) assert.ok(ids.has(ref), 'sourceRefs 都能在 sources 里反查: ' + ref);
  assert.ok(refs.some((x) => String(x).startsWith('web:https://')), 'sourceRefs 含真实 URL 的 web 引用: ' + JSON.stringify(refs));
  assert.deepEqual(entry.gaps, [], '来源充足 → 无缺口');
  assert.equal(/做成材料|要不要以后|照常|扩大来源|下次要不要|固定做成|4:40\s*文字/.test(JSON.stringify(entry)), false, '登记条目无泛词记忆/假承诺');
});

// ============================================================================
// ⑨ 端到端：研究不足 → 补搜一轮后仍不足 → 诚实短材料 + 范围局限（gaps），照常交付文件
// ============================================================================
test('⑨ 研究不足：补搜一轮后仅 1 条 AI + 2 条科技 → 提示/产物/registry 都如实标「今日公开信息有限」；仍同轮交付 docx', async () => {
  const turnId = 'r8-doc-turn-limited';
  const LIMITED_AI = { url: 'https://www.qbitai.com/2026/12/777.html', title: 'AI 编程工具今日更新，支持新模型', snippet: '量子位：AI 编程工具发布更新，接入新模型。', page_age: '3 hours ago' };
  const LIMITED_PAGES = { [LIMITED_AI.url]: { title: LIMITED_AI.title, content: '量子位消息：AI 编程工具今日更新，接入新模型，支持新的代码生成能力，已在官网开放。' } };
  searchResponder = (q) => {
    if (q.includes('最新动态')) return [LIMITED_AI, GEN1];
    if (q.includes('要闻')) return [GEN2];
    if (q.includes('机器之心 量子位')) return [];
    return []; // 第二轮补搜无新结果
  };
  fetchResponder = (url) => LIMITED_PAGES[url] || null;
  let step = 0;
  const r = await chat('帮我做一份今日AI新闻简报', {
    turnId,
    handler: () => {
      step += 1;
      if (step === 1) {
        return toolCall('r8-doc-call-1', 'generate_document', {
          format: 'docx', title: '今日 AI 新闻简报 · 2026年12月15日',
          markdown: '# 今日 AI 新闻简报\n\n## 今日要闻\n- AI 编程工具今日更新，支持新模型 [1]\n\n## 相关科技动态\n- vivo 新机发布，主打影像与续航 [2]\n\n## 范围与说明\n- 今日公开信息有限：仅 1 条确定 AI 消息 + 2 条相关科技动态（检索日 2026年12月15日）。\n',
        });
      }
      return finalText('简报已生成：今日公开信息有限，只有 1 条确定 AI 消息 + 2 条相关科技动态；范围与局限已在文首说明，参考来源列在文末。');
    },
  });
  assert.equal(r.status, 200, r.raw.slice(0, 300));
  assert.equal(r.searchCalls.length, 5, '第一轮 3 + 补搜 2 = 5 组 query');
  assert.ok(r.searchCalls.some((q) => q.includes('OpenAI 谷歌 深度求索')), '补搜换源 query 发出');
  assert.ok(r.fetchCalls.includes(LIMITED_AI.url) && r.fetchCalls.includes(GEN1.url) && r.fetchCalls.includes(GEN2.url), 'primary 少时用少量泛科技兜底读正文');
  const prompt = promptOfBodies(r.bodies);
  assert.match(prompt, /今日公开信息有限：仅 1 条确定 AI 消息 \+ 2 条相关科技动态/, '研究局限写进提示');
  assert.match(prompt, /范围与局限/, '提示要求如实写范围');
  assert.equal((prompt.match(/\[3\]/) || []).length >= 1, true, '第 3 条（相关科技动态）也带 [3] 标注');
  const hash = hashFromText(r.text);
  assert.ok(hash, '同轮交付 docx: ' + r.text.slice(-140));
  const dl = await download(hash);
  assert.equal(dl.status, 200);
  const xml = (() => { const e = readZipEntries(dl.buf).find((x) => x.name === 'word/document.xml'); return e ? e.content.toString('utf8') : ''; })();
  assert.match(xml, /参考来源/, 'docx 正文含参考来源（系统兜底）');
  for (const u of [LIMITED_AI.url, GEN1.url, GEN2.url]) assert.ok(xml.includes(u), 'docx 含真实 URL: ' + u);
  assert.ok(xml.includes('今日公开信息有限'), 'docx 正文含诚实范围说明');
  const entry = entryOf(hash);
  assert.ok(entry, '已登记');
  assert.equal(entry.sources.filter((s) => s.type === 'web').length, 3, '3 条真实网页来源');
  assert.ok(entry.gaps.some((g) => /今日公开信息有限：仅 1 条确定 AI 消息 \+ 2 条相关科技动态/.test(g.need || '')), 'registry gaps 如实写局限: ' + JSON.stringify(entry.gaps));
  assert.ok(entry.gaps.every((g) => g.sectionId === 'body'), 'gaps sectionId=body 保持契约');
  assert.ok(Array.isArray(entry.sections[0].sourceRefs) && entry.sections[0].sourceRefs.some((x) => String(x).startsWith('web:')), 'sourceRefs 含 web 来源');
  assert.equal(/4:40|要不要以后|照常|扩大来源|固定做成/.test(r.text + xml), false, '无偏好追问/假承诺');
  const run = ledgerRun(turnId);
  assert.ok(run && run.steps.some((s) => s.name === 'ds_web_tools') && run.steps.some((s) => s.name === 'generate_document'), 'run-ledger 研究+生成: ' + (run && run.steps.map((s) => s.name).join(',')));
});

// ============================================================================
// ⑩ 端到端：搜索全失败 → 不编来源，仍交付诚实短材料；registry gaps 记录失败，sources 无 web
// ============================================================================
test('⑩ 搜索/读正文全失败：零编造来源、仍同轮交付页面；提示/产物/registry 如实写「未取得可用公开来源」；ledger 研究步骤 ok:false', async () => {
  const turnId = 'r8-vis-turn-fail';
  searchResponder = () => new Response('upstream down', { status: 500 });
  fetchResponder = () => null;
  let step = 0;
  const r = await chat('帮我做一个今日ai动态的可视化材料', {
    turnId,
    handler: () => {
      step += 1;
      if (step === 1) {
        return toolCall('r8-fail-call-1', 'generate_visual_page', {
          title: '今日 AI 动态 · 公开信息有限说明',
          subtitle: '本轮未取得可用公开来源',
          markdown: '# 今日 AI 动态\n\n## 范围与说明\n- 本轮联网检索没有取得可用公开来源，公开信息有限，暂不编造具体 AI 消息或链接。\n- 检索日：2026年12月15日。\n',
        });
      }
      return finalText('这次的公开信息有限：联网检索没有拿到可用来源，先给你一份如实的范围说明，没有编造消息或链接。');
    },
  });
  assert.equal(r.status, 200, r.raw.slice(0, 300));
  assert.equal(r.searchCalls.length, 5, '一轮 3 + 补搜 2 都失败');
  assert.equal(r.fetchCalls.length, 0, '没有来源 → 不读任何网页');
  const prompt = promptOfBodies(r.bodies);
  assert.match(prompt, /来源清单：（空/, '提示明确无来源');
  assert.match(prompt, /未取得可用公开来源/, '提示要求如实说明');
  assert.equal(/https?:\/\/(?!provider\.invalid)/.test(prompt.replace(/https:\/\/provider\.invalid\S*/g, '')), false, '提示里没有编造的来源 URL');
  const hash = hashFromText(r.text);
  assert.ok(hash, '仍同轮交付页面: ' + r.text.slice(-140));
  const dl = await download(hash);
  assert.equal(dl.status, 200);
  const html = dl.buf.toString('utf8');
  assert.ok(html.includes('公开信息有限'), '页面如实说明范围');
  assert.equal(html.includes('参考来源'), false, '无来源时不伪造参考来源列表');
  assert.equal(/https?:\/\/(?!provider\.invalid)/.test(html), false, '页面不含编造 URL');
  assert.equal(html.includes('数据来自你给的对话内容'), false, '失败降级也不写不实脚注');
  assert.ok(html.includes('本轮未取得公开来源'), '页脚如实标来源缺失');
  const entry = entryOf(hash);
  assert.ok(entry, '仍登记产物');
  assert.equal(entry.sourcesCount, 0, '零来源（sourcesCount=0）');
  assert.equal(Array.isArray(entry.sources) ? entry.sources.length : 0, 0, 'sources 为空（宁缺勿错）');
  assert.ok(entry.gaps.some((g) => /本轮联网研究未取得可用公开来源/.test(g.need || '')), 'gaps 记录检索失败: ' + JSON.stringify(entry.gaps));
  assert.equal(entry.sections[0].sourceRefs.length, 0, 'sourceRefs 空');
  const run = ledgerRun(turnId);
  const researchStep = run && run.steps.find((s) => s.name === 'ds_web_tools');
  assert.ok(researchStep, 'run-ledger 有研究步骤');
  assert.equal(researchStep.ok, false, '研究失败如实记 ok:false');
  assert.equal(researchStep.code, 'research.no_sources');
  assert.ok(run.steps.some((s) => s.name === 'generate_visual_page' && s.ok), '生成步骤仍成功');
  assert.equal(/4:40|要不要以后|照常|扩大来源|下次要不要|固定做成/.test(r.text + html), false, '失败降级也不问偏好/不假承诺');
});

// ============================================================================
// ⑪ 端到端：非研究型材料不触发研究（周报）；开关 =0 可回滚
// ============================================================================
test('⑪ 非研究型材料（周报）不触发研究；TOMORROW_MATERIAL_RESEARCH=0 回滚到旧路径（无研究调用）', async () => {
  searchResponder = () => [AI1];
  fetchResponder = (url) => FETCH_PAGES[url] || null;
  let step = 0;
  const r = await chat('给带豆包去洗澡写份周报', {
    turnId: 'r8-weekly-turn-1',
    handler: () => {
      step += 1;
      if (step === 1) return toolCall('r8-weekly-call-1', 'generate_document', { format: 'docx', title: '带豆包去洗澡 · 周报', markdown: '# 带豆包去洗澡 · 周报\n\n## 本周进展\n- 已预约周六下午洗澡，提前 1 天预约。\n' });
      return finalText('周报做好了，下载卡在下面。');
    },
  });
  assert.equal(r.status, 200);
  assert.equal(r.searchCalls.length, 0, '周报不联网研究');
  assert.equal(r.fetchCalls.length, 0);
  assert.equal(promptOfBodies(r.bodies).includes('本轮真实联网研究结果'), false, '周报提示无研究块');
  const run = ledgerRun('r8-weekly-turn-1');
  assert.equal(run.steps.some((s) => s.name === 'ds_web_tools'), false, '周报 run-ledger 无研究步骤');
  assert.ok(hashFromText(r.text), '周报照常交付');
  // —— 开关 =0：即使目标句也不研究（回滚路径）——
  process.env.TOMORROW_MATERIAL_RESEARCH = '0';
  try {
    let s2 = 0;
    const r2 = await chat('帮我做一个今日ai动态的可视化材料', {
      turnId: 'r8-vis-turn-off',
      handler: () => {
        s2 += 1;
        if (s2 === 1) return toolCall('r8-off-call-1', 'generate_visual_page', { title: '今日 AI 动态', subtitle: '', markdown: '# 今日 AI 动态\n\n## 说明\n- 测试夹具：开关关闭走旧路径。\n' });
        return finalText('页面做好了。');
      },
    });
    assert.equal(r2.status, 200);
    assert.equal(r2.searchCalls.length, 0, '开关关 → 不研究');
    assert.equal(r2.fetchCalls.length, 0);
    assert.equal(promptOfBodies(r2.bodies).includes('本轮真实联网研究结果'), false);
    assert.ok(hashFromText(r2.text), '开关关闭仍照旧生成页面');
    const run2 = ledgerRun('r8-vis-turn-off');
    assert.equal(run2.steps.some((s) => s.name === 'ds_web_tools'), false);
    const entry2 = entryOf(hashFromText(r2.text));
    assert.equal(entry2.sourcesCount, 0, '旧路径不写 web 来源');
  } finally { process.env.TOMORROW_MATERIAL_RESEARCH = '1'; }
});

// ============================================================================
// ⑫ 端到端：带「搜/查」的材料请求不被 suite 单轮/后台派活截走（仍研究 + 同轮交付文件）
// ============================================================================
test('⑫ 带「帮我查一下…整理成一份材料」的材料请求：不被 suite 单轮联网截走，仍走研究前置 + 同轮 generate_*', async () => {
  searchResponder = (q) => {
    if (q.includes('最新动态')) return [AI1, GEN1, AI1_DUP];
    if (q.includes('要闻')) return [AI2, GEN2];
    if (q.includes('机器之心 量子位')) return [AI3, AI1];
    return [];
  };
  fetchResponder = (url) => FETCH_PAGES[url] || null;
  let step = 0;
  const r = await chat('帮我查一下今天的AI新闻，整理成一份材料', {
    turnId: 'r8-mixed-turn-1',
    handler: (body) => {
      assert.equal(toolsOf(body).includes('news_search'), false);
      step += 1;
      if (step === 1) return toolCall('r8-mixed-call-1', 'generate_document', { format: 'docx', title: '今日 AI 新闻材料', markdown: '# 今日 AI 新闻材料\n\n## 今日 AI 要闻\n- OpenAI 发布新一代多模态大模型 [1]\n' });
      return finalText('材料做好了，下载卡在下面。');
    },
  });
  assert.equal(r.status, 200, r.raw.slice(0, 260));
  assert.ok(r.searchCalls.length >= 3, '先真实研究');
  assert.ok(r.fetchCalls.length >= 1, '读正文');
  assert.ok(hashFromText(r.text), '仍交付文件（不是只聊天）: ' + r.text.slice(-130));
  const entry = entryOf(hashFromText(r.text));
  assert.ok(entry.sources.some((s) => s.type === 'web'), 'artifact.sources 含真实网页');
  assert.ok(r.bodies[0].tools.length > 0, '带普通工具（不是 suite 单轮）');
});

// ============================================================================
// ⑬ 稳定性：同一句原句连续两次都同轮交付（不会 hard_stop）；成功轮不触发 approaching_limit；不重复 news_search
// ============================================================================
test('⑬ 原句连续两次：都同轮交付页面；run-ledger 都有 ds_web_tools+generate_visual_page、无 news_search；无 hard_stop/approaching_limit', async () => {
  searchResponder = (q) => {
    if (q.includes('最新动态')) return [AI1, GEN1, AI1_DUP];
    if (q.includes('要闻')) return [AI2, GEN2];
    if (q.includes('机器之心 量子位')) return [AI3, AI1];
    return [];
  };
  fetchResponder = (url) => FETCH_PAGES[url] || null;
  for (const turnId of ['r8-repeat-1', 'r8-repeat-2']) {
    let step = 0;
    const r = await chat('帮我做一个今日ai动态的可视化材料', {
      turnId,
      handler: () => {
        step += 1;
        if (step === 1) {
          return toolCall('r8-rep-' + turnId, 'generate_visual_page', {
            title: '今日 AI 动态 · ' + turnId, subtitle: '',
            markdown: '# 今日 AI 动态\n\n## 今日 AI 要闻\n- OpenAI 发布新一代多模态大模型 [1]\n- DeepSeek 开源新一代推理模型 [2]\n- AI 智能体进入企业办公 [3]\n',
          });
        }
        return finalText('页面已生成，参考来源见文末。');
      },
    });
    assert.equal(r.status, 200, turnId + ' chat 200');
    assert.equal(r.searchCalls.length, 3, turnId + ' 3 组 query');
    assert.equal(r.fetchCalls.length, 3, turnId + ' 读 3 篇正文');
    assert.equal(r.bodies.length, 2, turnId + ' 仅 2 次模型决策（生成→收口），不再被 news_search 耗轮');
    assert.equal(r.events.some((e) => e.event === 'loop.hard_stop'), false, turnId + ' 不得 hard_stop');
    assert.equal(r.events.some((e) => e.event === 'loop.warn' && e.data && e.data.reason === 'approaching_limit'), false, turnId + ' 成功轮不触发 approaching_limit（前端不再弹轮数提醒）');
    assert.equal(r.events.some((e) => e.data && e.data.tool === 'news_search'), false, turnId + ' 无旧 news_search');
    const hash = hashFromText(r.text);
    assert.ok(hash, turnId + ' 同轮交付页面: ' + r.text.slice(-120));
    const entry = entryOf(hash);
    assert.equal(entry.sources.filter((s) => s.type === 'web' && /^https?:\/\//.test(s.url || '')).length, 5, turnId + ' 5 条真实网页来源');
    assert.ok(Array.isArray(entry.sections[0].sourceRefs) && entry.sections[0].sourceRefs.length >= 3, turnId + ' sections.sourceRefs');
    const run = ledgerRun(turnId);
    const names = (run && run.steps ? run.steps : []).map((s) => s.name);
    assert.ok(names.includes('ds_web_tools') && names.includes('generate_visual_page'), turnId + ' ledger: ' + names.join(','));
    assert.equal(names.includes('news_search'), false, turnId + ' ledger 无 news_search');
    const html = (await download(hash)).buf.toString('utf8');
    assert.ok(html.includes('参考来源') && html.includes(AI1_URL), turnId + ' HTML 含参考来源+真实 URL');
    assert.equal(html.includes('数据来自你给的对话内容'), false, turnId + ' 页脚不写不实脚注');
  }
});
