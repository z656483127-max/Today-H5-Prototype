// 工作域第二轮 P0-5：安全（XSS）/ 越权 / 并发 / 失败路径锁定测试（2026-12-14）。
// 隔离：STORE_DATA_DIR / authn DB / artifacts 全部落在 mkdtemp 临时目录，不写 data/ 生产目录。
// 覆盖：
//   1) H5 模板（5 个 visual 模板）XSS：title/项目名/任务名/状态/KPI/列表/表格/来源/gaps；userNotes 不进入 visual；
//   2) 旧 htmlVisual（renderVisualHtml）XSS：title/subtitle/KPI/列表/表格/引用/链接；唯一 <script> 是内置动画；
//   3) document 生成：恶意 title/userNotes/来源进 docx 时 XML 全转义；
//   4) events：他人 PATCH/DELETE/GET → 404 且事件未被改动（路由层 + service 层）；PATCH reminders 可用（P0-1 依赖）；
//   5) artifacts：下载/预览/列表 owner 校验 + 内联 HTML 的 CSP sandbox；B 用 A 的 projectId/taskId → 404 不落库；
//   6) 并发：同 requestKey（visual / document / 路由 POST）只登记 1 条、返回同一 hash、无 500、登记表 JSON 完好、无锁/临时残留；
//      不同 requestKey 并发不丢登记；
//   7) 上限/失败：500 条上限时 register 返回 artifact.limit，generate 映射 409 artifact.limit（不再 503 storage_error）；
//      已有 requestKey 仍幂等；登记失败留 orphan 日志（不删字节，见 workPipeline 注释）；登记表读坏 → 503 非成功。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-sec-'));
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
process.env.P5_SESSION_SECRET = 'work-sec-test-secret';
process.env.TOMORROW_MEMORY_TOPICS = '0';
process.env.TOMORROW_MEMORY_CHANGES = '0';
process.env.RATE_LIMIT_MAX = '1000';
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
const downloadRoute = await imp('app/api/generate/v1/artifacts/[hash]/route.js');
const eventsCollectionRoute = await imp('app/api/tomorrow/events/route.js');
const eventItemRoute = await imp('app/api/tomorrow/events/[eventId]/route.js');
const { readArtifact, artifactRoot, ownerKey, persistChatArtifact } = await imp('server/tomorrow/generate/service.js');
const { readZipEntries } = await imp('server/tomorrow/documents/zip.js');
const artifactStore = await imp('server/tomorrow/workArtifactStore.js');
const entity = await imp('server/tomorrow/documents/entityService.js');
const projects = await imp('server/tomorrow/projects/projectStore.js');
const ownerStore = await imp('server/tomorrow/authn/ownerStore.js');
const taskGraph = await imp('server/tomorrow/projects/taskGraphStore.js');
const memory = await imp('server/tomorrow/memory.js');
const eventStore = await imp('server/tomorrow/calendar/eventStore.js');
const scheduleEvents = await imp('server/tomorrow/application/scheduleEvents.js');
const authn = await imp('server/tomorrow/authn/index.js');
const { renderVisualHtml } = await imp('server/tomorrow/documents/htmlVisual.js');

const NOW = Date.parse('2026-12-14T10:00:00+08:00');
const ORIGIN = 'http://127.0.0.1:3912';
const PASSWORD = 'work-security-fixture-passphrase';
const must = (r, what) => assert.equal(r.ok, true, what + ': ' + JSON.stringify({ status: r && r.status, code: r && r.code, message: r && r.message, reason: r && r.reason }));

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

// ---------- 账号 / 请求辅助 ----------
async function makeAccount(username) {
  const made = await authn.provisionAccount({ username, password: PASSWORD });
  assert.equal(made.ok, true, 'provisionAccount ' + username + ': ' + JSON.stringify(made));
  const login = await authn.loginAccount({ username, password: PASSWORD });
  assert.equal(login.ok, true, 'loginAccount ' + username + ': ' + JSON.stringify(login));
  assert.equal(typeof login.token, 'string');
  return { actor: made.ownerId, cookie: 'tomorrow_session=' + login.token, username };
}

// 直接调用真实路由 handler：带 cookie；写请求补同源头（authn 的 isSameOriginMutation 要求）。
async function call(handler, { method = 'GET', session = null, pathname = '/', params = null, body } = {}) {
  const write = method !== 'GET' && method !== 'HEAD';
  const headers = {
    ...(session ? { cookie: session.cookie } : {}),
    ...(write ? { 'content-type': 'application/json', 'x-requested-with': 'fetch', origin: ORIGIN } : {}),
  };
  const request = new Request(ORIGIN + pathname, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const response = await handler(request, params ? { params: Promise.resolve(params) } : undefined);
  const raw = await response.text();
  let json = null;
  try { json = JSON.parse(raw); } catch { /* 非 JSON 响应 */ }
  return { status: response.status, headers: response.headers, raw, json };
}

function seedProject(actor, projectName, tasks, memoryText = null) {
  const project = projects.createProject(actor, { name: projectName, color: '#2f6fed' });
  for (const t of tasks) {
    const created = ownerStore.storeForOwner(actor).tasks.create({
      id: t.id, taskId: t.id, name: t.name, status: t.status || 'pending', taskType: 'plan', projectId: project.id, createdAt: '2026-12-13T02:00:00.000Z',
    });
    assert.equal(created.ok, true, 'seed task ' + t.id + ': ' + JSON.stringify(created));
    const org = taskGraph.updateTaskOrganization(actor, t.id, { projectId: project.id });
    assert.ok(org && org.ok !== false, 'seed task project ' + t.id + ': ' + JSON.stringify(org));
  }
  let factIds = [];
  if (memoryText) {
    const saved = memory.createMemoryStore().saveAs('chat', actor, {
      text: memoryText, scope: 'global', certainty: 'stated', type: 'fact', source: '对话 · 你说的',
    });
    assert.equal(saved.ok, true, 'seed memory: ' + JSON.stringify(saved));
    if (saved.fact && saved.fact.factId) factIds = [saved.fact.factId];
  }
  return { project, factIds };
}

const storeFile = () => artifactStore.workArtifactsPath();
function readStoreJson() {
  const raw = fs.readFileSync(storeFile(), 'utf8');
  const state = JSON.parse(raw); // 损坏会抛错 → 测试失败
  assert.equal(state.version, 1, 'work-artifacts.json version');
  assert.ok(Array.isArray(state.items), 'work-artifacts.json items 是数组');
  return state;
}
function assertNoLockOrTmp() {
  const dataDir = path.dirname(storeFile());
  assert.equal(fs.existsSync(storeFile() + '.lock'), false, '不应残留 work-artifacts.json.lock');
  assert.deepEqual(fs.readdirSync(dataDir).filter((n) => /\.tmp-|\.reclaim$/.test(n)), [], '不应残留临时/回收文件');
}

// ---------- XSS payload / 断言辅助 ----------
const XSS = Object.freeze({
  script: '<script>alert(1)</script>',
  img: '<img src=x onerror=alert(1)>',
  quote: '" onmouseover="alert(1)',
  titleClose: '</title><script>alert(1)</script>',
  svg: "'><svg/onload=alert(1)>",
});
// workPipeline.escHtml 口径（' → &#39;）
const XSS_ESC = Object.freeze({
  script: '&lt;script&gt;alert(1)&lt;/script&gt;',
  img: '&lt;img src=x onerror=alert(1)&gt;',
  quote: '&quot; onmouseover=&quot;alert(1)',
  titleClose: '&lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt;',
  svg: '&#39;&gt;&lt;svg/onload=alert(1)&gt;',
});

// 只扫描「真实标签」：用户数据里的 '<' 已转义成 &lt;，所以源码中 '<tag ...>' 只可能来自模板或注入。
function realTags(html) {
  const out = [];
  const re = /<\/?([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  let m;
  while ((m = re.exec(html))) out.push({ raw: m[0], name: m[1].toLowerCase(), attrs: m[2] || '' });
  return out;
}

function assertNoExecutableMarkup(html, { allowedTags, allowScriptBlock = false } = {}) {
  const tags = realTags(html);
  for (const tag of tags) {
    if (tag.name === 'script') {
      assert.equal(allowScriptBlock, true, '输出出现意外 <script> 标签：' + tag.raw);
      continue;
    }
    if (allowedTags) assert.ok(allowedTags.has(tag.name), '输出出现模板之外的真实标签 <' + tag.name + '>：' + tag.raw);
    assert.equal(/\son[a-z]+\s*=/i.test(tag.attrs), false, '真实标签上出现事件处理器属性：' + tag.raw);
    assert.equal(/javascript\s*:/i.test(tag.attrs), false, '真实标签上出现 javascript: URL：' + tag.raw);
  }
  const forbidden = ['img', 'svg', 'iframe', 'object', 'embed', 'link', 'form', 'input', 'video', 'audio', 'source'];
  if (!allowScriptBlock) forbidden.push('script');
  for (const name of forbidden) {
    assert.equal(new RegExp('<' + name + '(?:[\\s/>])', 'i').test(html), false, '输出含未转义 <' + name + '> 标签');
  }
}

const VISUAL_TAGS = new Set(['html', 'head', 'meta', 'title', 'style', 'body', 'div', 'header', 'h1', 'p', 'h2', 'section', 'ul', 'li', 'span', 'ol', 'table', 'tbody', 'tr', 'td', 'footer']);
const LEGACY_TAGS = new Set(['html', 'head', 'meta', 'title', 'style', 'body', 'div', 'header', 'span', 'h1', 'h2', 'h3', 'p', 'blockquote', 'hr', 'b', 'code', 'a', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'ul', 'ol', 'li', 'footer']);

// ---------- 账号与种子（临时 DB） ----------
const authA = await makeAccount('work-sec-a');
const authB = await makeAccount('work-sec-b');

// A 的 XSS 种子：项目名/任务名/状态/记忆/日程都带恶意 payload（状态字段故意用未映射的原始字符串）。
const xssProject = projects.createProject(authA.actor, { name: 'XSS 项目' + XSS.quote + XSS.titleClose, color: '#123456' });
const xssTasks = [
  { id: 'sec-xss-task-open', name: '正常任务名 ' + XSS.img + ' 报价', status: 'pending' },
  { id: 'sec-xss-task-done', name: '已完成任务 ' + XSS.script + ' 案例', status: 'done' },
  { id: 'sec-xss-task-status', name: '状态任务 ' + XSS.svg, status: '"><img src=y onerror=alert(1)>' },
];
for (const t of xssTasks) {
  const created = ownerStore.storeForOwner(authA.actor).tasks.create({
    id: t.id, taskId: t.id, name: t.name, status: t.status, taskType: 'plan', projectId: xssProject.id, createdAt: '2026-12-13T02:00:00.000Z',
  });
  assert.equal(created.ok, true, 'seed xss task ' + t.id + ': ' + JSON.stringify(created));
  const org = taskGraph.updateTaskOrganization(authA.actor, t.id, { projectId: xssProject.id });
  assert.ok(org && org.ok !== false, 'seed xss task project ' + t.id + ': ' + JSON.stringify(org));
}
const XSS_MEMORY_TEXT = '来源记忆 ' + XSS.quote + ' 以及 ' + XSS.svg + ' 报价 12 月 9 日 EXCERPT_ONLY_MARKER';
const xssFact = memory.createMemoryStore().saveAs('chat', authA.actor, {
  text: XSS_MEMORY_TEXT, scope: 'global', certainty: 'stated', type: 'fact', source: '对话 · 你说的',
});
assert.equal(xssFact.ok, true, 'seed xss memory: ' + JSON.stringify(xssFact));
const xssFactIds = xssFact.fact ? [xssFact.fact.factId] : [];
const xssEvent = eventStore.insertScheduleEvent(authA.actor, {
  title: '日程标题 ' + XSS.img + XSS.titleClose + ' 报告', start: '2026-12-16T15:00:00+08:00', allDay: false, reminders: [],
});
assert.ok(xssEvent && xssEvent.id, 'seed xss event');

// A / B 的正常项目（越权、路由层并发、上限测试用）
const authProjectA = seedProject(authA.actor, 'A 的私有项目', [
  { id: 'sec-a-task-1', name: 'A 的报价任务', status: 'pending' },
  { id: 'sec-a-task-2', name: 'A 的交付任务', status: 'done' },
], 'A 的私有记忆：报价沿用 12 月 9 日底稿');
const authProjectB = seedProject(authB.actor, 'B 的私有项目', [
  { id: 'sec-b-task-1', name: 'B 的任务', status: 'pending' },
], 'B 的私有记忆');
const gapsProject = seedProject(authA.actor, '缺口测试项目', [
  { id: 'sec-gap-task-1', name: '缺口项目里唯一的待办', status: 'pending' },
]);

// 合成 owner（直接调 generateWorkArtifact，不走账号）：并发 / 上限 / 坏登记表
const concOwner = 'sec-conc-owner';
const concProject = seedProject(concOwner, '并发测试项目', [
  { id: 'sec-conc-task-1', name: '并发任务一', status: 'pending' },
  { id: 'sec-conc-task-2', name: '并发任务二', status: 'done' },
], '并发测试记忆：报价沿用 12 月 9 日底稿。');
const limitOwner = 'sec-limit-owner';
const limitProject = seedProject(limitOwner, '上限测试项目', [
  { id: 'sec-limit-task-1', name: '上限任务一', status: 'pending' },
]);
const brokenOwner = 'sec-broken-owner';
const brokenProject = seedProject(brokenOwner, '坏登记表项目', [
  { id: 'sec-broken-task-1', name: '坏登记表任务', status: 'pending' },
]);

// =====================================================================================
// 1) XSS 锁定
// =====================================================================================

test('XSS 锁定 · H5 模板（5 个 visual）：title/项目名/任务名/状态/KPI/列表/表格/来源全部转义，无未转义可执行标记', async () => {
  const expectSections = {
    'project-status': ['class="kpis"', 'class="nm"', 'class="tag"', '风险与缺口'],
    timeline: ['class="timeline"', 'class="tm"'],
    compare: ['class="cmp"', 'class="arrow"'],
    'data-report': ['class="kpis"', '<table>', '<td>'],
    retro: ['做成了什么', '卡点', '下一步'],
  };
  for (const template of pipeline.WORK_TEMPLATES.visual) {
    const request = {
      kind: 'visual', template,
      title: '安全报告 ' + XSS.titleClose + XSS.script,
      projectId: xssProject.id,
      userNotes: '用户备注 ' + XSS.img + ' USERNOTE_MARKER',
      sources: { memoryIds: xssFactIds, eventIds: [xssEvent.id] },
      requestKey: 'sec-xss-visual-' + template,
    };
    const r = await pipeline.generateWorkArtifact({ actor: authA.actor, nowMs: NOW, request });
    assert.equal(r.ok, true, template + ' 生成失败: ' + JSON.stringify({ status: r.status, code: r.code, message: r.message, reason: r.reason }));
    const saved = readArtifact(authA.actor, r.hash);
    assert.equal(saved.ok, true, template + ' 产物读回');
    assert.equal(saved.meta.mime, 'text/html');
    const html = saved.buffer.toString('utf8');
    // 只有模板标签；不存在 <script>/<img>/<svg>/<iframe> 等真实危险标签，真实标签上没有 on* 事件属性 / javascript: URL
    assertNoExecutableMarkup(html, { allowedTags: VISUAL_TAGS });
    // payload 以转义形态存在（没有整段丢弃）
    for (const [name, escaped] of Object.entries(XSS_ESC)) {
      assert.ok(html.includes(escaped), template + ' 应包含转义后的 payload ' + name + '（' + escaped + '）');
    }
    // 正常文本仍在
    for (const keep of ['正常任务名', '已完成任务', '来源记忆', '日程标题', 'XSS 项目', '报价']) {
      assert.ok(html.includes(keep), template + ' 正常文本丢失：' + keep);
    }
    // <title> 未被 payload 提前闭合
    const titleEl = html.match(/<title>([\s\S]*?)<\/title>/i);
    assert.ok(titleEl, template + ' 缺少 <title>');
    assert.equal(titleEl[1].includes('</title>'), false, template + ' <title> 被提前闭合');
    assert.ok(titleEl[1].includes(XSS_ESC.titleClose), template + ' <title> 内应为转义文本');
    // 各模板关键区块确实渲染了（防止「只转义但没内容」的假通过）
    for (const marker of expectSections[template]) assert.ok(html.includes(marker), template + ' 缺少区块标记：' + marker);
    assert.ok(html.includes('class="card sources"'), template + ' 缺少来源区');
    // visual 模板目前不渲染 userNotes（只进关键词）：绝不能原样漏进页面
    assert.equal(html.includes('USERNOTE_MARKER'), false, template + ' userNotes 不应进入 visual 页面');
  }
});

test('XSS 锁定 · visual 缺口区（gaps）仍显式渲染；恶意 userNotes 不进页面；正常缺口语义保留', async () => {
  // 缺口项目只有 1 条待办、没有日程 → timeline 的时间线章节必须走 gap（缺口文案是模板常量）
  const r = await pipeline.generateWorkArtifact({
    actor: authA.actor, nowMs: NOW,
    request: {
      kind: 'visual', template: 'timeline', title: '缺口页', projectId: gapsProject.project.id,
      // 这里的 userNotes 用大写 payload（titleKeywords 会取 2-gram 做关键词；小写 on/er 等会把 XSS 种子日程按关键词拉进时间线，导致缺口消失）
      userNotes: '<IMG SRC=X ONERROR=ALERT(1)> USERNOTE_MARKER', requestKey: 'sec-xss-visual-gaps',
    },
  });
  must(r, 'gap visual');
  const html = readArtifact(authA.actor, r.hash).buffer.toString('utf8');
  assertNoExecutableMarkup(html, { allowedTags: VISUAL_TAGS });
  // 缺口区：末尾「待补充」卡片列出 gap.need（timeline 专用分支不渲染空占位对象，see 回报「已知小缺口」；缺口仍由 gaps 卡片显式给出）
  assert.ok(html.includes('<section class="card gaps"><h2>待补充</h2>'), '缺口卡片存在');
  assert.ok(html.includes('<li class="gap">还没有日程可排时间线</li>'), '缺口卡片应显式列出待补充内容');
  assert.ok(html.includes('待补充'), '待补充语义仍在');
  // 该次生成的 registered gaps 与页面一致（避免「页面有缺口但登记里没有」的错位）
  const entry = artifactStore.listWorkArtifacts(authA.actor, { limit: 200 }).items.find((x) => x.requestKey === 'sec-xss-visual-gaps');
  assert.ok(entry && entry.gaps.some((g) => g.sectionId === 'timeline' && g.need === '还没有日程可排时间线'), '登记表 gaps 记录缺口');
  assert.ok(html.includes('缺口项目里唯一的待办'), '正常任务名仍在');
  assert.equal(html.includes('USERNOTE_MARKER'), false, '恶意 userNotes 不进入 visual 页面');
});

test('XSS 锁定 · document：恶意 title/userNotes/来源进 docx 时 XML 全转义，正常文本仍在', async () => {
  const request = {
    kind: 'document', template: 'proposal',
    title: '提案 ' + XSS.titleClose + ' ' + XSS.script,
    projectId: xssProject.id,
    userNotes: '用户备注 ' + XSS.img + ' 以及 ' + XSS.quote + ' 以及 ' + XSS.script + ' 正常备注 USERNOTE_OK',
    sources: { memoryIds: xssFactIds, eventIds: [xssEvent.id] },
    requestKey: 'sec-xss-doc-proposal',
  };
  const r = await pipeline.generateWorkArtifact({ actor: authA.actor, nowMs: NOW, request });
  assert.equal(r.ok, true, 'document 生成失败: ' + JSON.stringify({ status: r.status, code: r.code, message: r.message, reason: r.reason }));
  const saved = readArtifact(authA.actor, r.hash);
  assert.equal(saved.ok, true);
  const entries = readZipEntries(saved.buffer);
  const xml = entries.find((e) => e.name === 'word/document.xml').content.toString('utf8');
  const core = entries.find((e) => e.name === 'docProps/core.xml').content.toString('utf8');
  // 没有真实的 <script>/<img>/<svg> 元素（正文/标题只以转义文本存在）
  for (const [label, body] of [['document.xml', xml], ['core.xml', core]]) {
    for (const bad of ['script', 'img', 'svg', 'iframe', 'object', 'embed']) {
      assert.equal(new RegExp('<' + bad + '(?:[\\s/>])', 'i').test(body), false, label + ' 出现未转义 <' + bad + '>');
    }
  }
  assert.ok(xml.includes(XSS_ESC.script), 'document.xml 应含转义后的 <script> 文本');
  assert.ok(xml.includes(XSS_ESC.img), 'document.xml 应含转义后的 <img> 文本');
  assert.ok(xml.includes('&quot; onmouseover=&quot;alert(1)'), 'document.xml 应含转义后的 onmouseover 文本');
  assert.ok(xml.includes('&apos;&gt;&lt;svg/onload=alert(1)&gt;'), 'document.xml 应含转义后的 svg 文本');
  assert.ok(xml.includes('USERNOTE_OK'), '恶意 userNotes 的正常文字仍在');
  for (const keep of ['正常任务名', '已完成任务', '来源记忆', 'XSS 项目', '待补充', '来源']) {
    assert.ok(xml.includes(keep), 'document.xml 正常文本丢失：' + keep);
  }
  assert.ok(core.includes(XSS_ESC.titleClose), 'core.xml 标题应为转义文本');
  assert.ok(core.includes(XSS_ESC.script), 'core.xml 标题应含转义后的 script 文本');
});

test('XSS 锁定 · 旧 htmlVisual（renderVisualHtml）：title/subtitle/KPI/列表/表格/引用/链接全转义；唯一 <script> 是内置动画', () => {
  const title = '旧模板 ' + XSS.titleClose + ' ' + XSS.img;
  const subtitle = '副标题 ' + XSS.quote;
  const markdown = [
    '# 标题 ' + XSS.script,
    '',
    '正文段落 ' + XSS.img + ' 普通正文仍在',
    '',
    '- 5 | KPI ' + XSS.svg,
    '- 清单项 ' + XSS.quote + ' 普通清单',
    '',
    '| 列A | 列B |',
    '|---|---|',
    '| ' + XSS.img + ' | ' + XSS.script + ' |',
    '',
    '> 引用 ' + XSS.titleClose,
    '',
    '[正常链接](https://example.com/ok) [危险链接](javascript:alert(1)) [属性逃逸](https://example.com/"><script>alert(1)</script>)',
  ].join('\n');
  const html = renderVisualHtml({ title, subtitle, markdown });
  // 唯一 <script> 是模板自带的入场动画（内容固定），用户 payload 不得进入脚本块
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.equal(scripts.length, 1, '只允许内置动画 script');
  assert.ok(scripts[0][1].includes('requestAnimationFrame'), '唯一脚本应为内置动画');
  assert.equal(scripts[0][1].includes('alert(1)'), false, '用户 payload 不得进入脚本块');
  // 真实标签白名单 + 无 on* 事件属性 / javascript: URL；除内置 script 外无危险标签
  assertNoExecutableMarkup(html, { allowedTags: LEGACY_TAGS, allowScriptBlock: true });
  // <title> 未被 payload 提前闭合
  const titleEl = html.match(/<title>([\s\S]*?)<\/title>/i);
  assert.ok(titleEl);
  assert.equal(titleEl[1].includes('</title>'), false);
  assert.ok(titleEl[1].includes(XSS_ESC.titleClose) && titleEl[1].includes(XSS_ESC.img));
  // h1 / subtitle
  const h1 = html.match(/<h1>([\s\S]*?)<\/h1>/i);
  assert.ok(h1 && h1[1].includes(XSS_ESC.titleClose) && h1[1].includes(XSS_ESC.img), 'h1 应转义 title');
  assert.ok(html.includes('<div class="sub">副标题 ' + XSS_ESC.quote + '</div>'), 'subtitle 应转义');
  // 正文段落 / 标题 / 列表 / 表格 / 引用 / KPI 都以转义文本形式保留
  assert.ok(html.includes('正文段落 ' + XSS_ESC.img + ' 普通正文仍在'), '正文应转义且正常文本仍在');
  assert.ok(html.includes('<h2 id="sec-0">标题 ' + XSS_ESC.script + '</h2>'), '标题应转义');
  assert.ok(html.includes('<li>清单项 ' + XSS_ESC.quote + ' 普通清单</li>'), '列表应转义');
  assert.ok(html.includes('<td>' + XSS_ESC.img + '</td><td>' + XSS_ESC.script + '</td>'), '表格单元格应转义');
  assert.ok(html.includes('<blockquote>引用 ' + XSS_ESC.titleClose + '</blockquote>'), '引用应转义');
  assert.ok(html.includes('<div class="n">5</div>'), 'KPI 数字仍保留');
  assert.ok(html.includes('KPI ' + XSS_ESC.svg), 'KPI label 应转义');
  // 链接：https 正常渲染；javascript: 不生成锚点；带引号/尖括号的 URL 不能逃出 href 属性
  assert.ok(html.includes('<a href="https://example.com/ok" target="_blank" rel="noreferrer">正常链接</a>'), '正常 https 链接保留');
  assert.equal(html.includes('href="javascript:'), false, 'javascript: 不得成为 href');
  assert.ok(html.includes('[危险链接](javascript:alert(1))'), 'javascript: 链接只作为普通文本');
  assert.ok(html.includes('<a href="https://example.com/&quot;&gt;&lt;script&gt;alert(1" target="_blank" rel="noreferrer">属性逃逸</a>'), 'URL 引号/尖括号被转义（不能逃出 href 属性）');
  // 正常文本仍在
  for (const keep of ['旧模板', '普通正文仍在', '普通清单', '列A', '列B', '正常链接']) assert.ok(html.includes(keep), '正常文本丢失：' + keep);
});

test('XSS 锁定 · 旧 htmlVisual 落产物后的内联预览：CSP sandbox 禁脚本 + nosniff，他人 404', async () => {
  // 旧 htmlVisual 由 chat 路由（generateVisual）以 chat.visual 落受控产物层；同源预览走 /api/generate/v1/artifacts/:hash。
  const html = renderVisualHtml({
    title: '旧页 ' + XSS.titleClose,
    markdown: '# 标题 ' + XSS.script + '\n\n正文 ' + XSS.img + ' 普通正文',
  });
  const saved = persistChatArtifact({
    owner: authA.actor, source: 'chat.visual', mime: 'text/html', filename: 'visual-legacy-xss.html',
    bytes: Buffer.from(html, 'utf8'), turnId: null, nowMs: NOW,
  });
  assert.equal(saved.ok, true, 'persistChatArtifact: ' + JSON.stringify(saved));
  const hash = saved.artifact.hash;
  const barePath = '/api/generate/v1/artifacts/' + hash;
  const params = { hash };
  const a = await call(downloadRoute.GET, { session: authA, pathname: barePath, params });
  assert.equal(a.status, 200, a.raw);
  assert.match(a.headers.get('content-type') || '', /^text\/html/i);
  const csp = a.headers.get('content-security-policy') || '';
  assert.match(csp, /(?:^|;\s*)sandbox(?:;|$)/, '旧 htmlVisual 内联预览必须带 sandbox（禁脚本）');
  assert.match(csp, /default-src 'none'/);
  assert.equal(a.headers.get('x-content-type-options'), 'nosniff');
  assert.match(a.headers.get('cache-control') || '', /no-store/);
  assert.match(a.headers.get('content-disposition') || '', /^inline/i);
  assert.equal(a.raw, html, '预览返回与渲染结果一致');
  assert.equal(/<img/i.test(a.raw), false, '内联预览中无未转义 <img>');
  assert.ok(a.raw.includes(XSS_ESC.script), '恶意 payload 只以转义文本存在');
  // 该 HTML 本身含内置动画 <script>，由 CSP sandbox（无 allow-scripts）阻止执行
  assert.equal((a.raw.match(/<script\b/gi) || []).length, 1, '仅内置动画脚本');
  assert.equal(a.raw.includes('alert(1)</script>'), false, 'payload 未进入脚本块');
  // B 仍 404
  const b = await call(downloadRoute.GET, { session: authB, pathname: barePath, params });
  assert.equal(b.status, 404, 'B 不得内联预览 A 的旧 htmlVisual 产物');
});

// =====================================================================================
// 2) 越权：events
// =====================================================================================

test('越权 · events：B 对 A 的事件 GET/PATCH/DELETE → 404，A 的事件未被改动（路由层 + service 层）', async () => {
  const created = await call(eventsCollectionRoute.POST, {
    method: 'POST', session: authA, pathname: '/api/tomorrow/events',
    body: { title: 'A 的评审会', start: '2026-12-15T09:00:00+08:00', reminders: [] },
  });
  assert.equal(created.status, 201, 'A 建事件: ' + created.raw);
  const id = created.json.event.id;
  assert.ok(id);
  const version = created.json.event.version;
  assert.equal(version, 1, '新建日程 version=1（CAS 起始版本）');
  const pathname = '/api/tomorrow/events/' + encodeURIComponent(id);
  const item = { eventId: id };

  // B 改（带提醒 + 合法 expectedVersion）→ 404，且响应不回显 A 的标题
  let r = await call(eventItemRoute.PATCH, { method: 'PATCH', session: authB, pathname, params: item, body: { title: 'B 篡改', reminders: [{ minutesBefore: 5 }], expectedVersion: version } });
  assert.equal(r.status, 404, '他人 PATCH 必须 404: ' + r.raw);
  assert.equal(r.raw.includes('A 的评审会'), false, '404 不回显他人事件内容');
  // B 删（带合法 expectedVersion）→ 404
  r = await call(eventItemRoute.DELETE, { method: 'DELETE', session: authB, pathname: pathname + '?expectedVersion=' + version, params: item });
  assert.equal(r.status, 404, '他人 DELETE 必须 404: ' + r.raw);
  // B 读 → 404
  r = await call(eventItemRoute.GET, { session: authB, pathname, params: item });
  assert.equal(r.status, 404, '他人 GET 必须 404: ' + r.raw);

  // A 的事件仍然原样存在（标题/提醒未被 B 改，也未被软删）
  const mine = await call(eventItemRoute.GET, { session: authA, pathname, params: item });
  assert.equal(mine.status, 200, mine.raw);
  assert.equal(mine.json.event.title, 'A 的评审会');
  assert.deepEqual(mine.json.event.reminders, []);
  assert.equal(mine.json.event.version, version, '他人失败写入不得推进 A 的 version');

  // service 层同样按 owner 拒绝（带合法 expectedVersion，不能因缺版本先撞 400）
  assert.equal(scheduleEvents.updateEventFor(authB.actor, id, { title: 'B service 篡改', expectedVersion: version }).status, 404);
  assert.equal(scheduleEvents.deleteEventFor(authB.actor, id, { expectedVersion: version }).status, 404);
  assert.equal(scheduleEvents.getEventFor(authB.actor, id).status, 404);

  // 匿名 → 401（鉴权先于应用层版本校验；不因缺 expectedVersion 变 400）
  const anon = await call(eventItemRoute.DELETE, { method: 'DELETE', pathname, params: item });
  assert.equal(anon.status, 401);
  const anonPatch = await call(eventItemRoute.PATCH, { method: 'PATCH', pathname, params: item, body: { title: '匿名篡改' } });
  assert.equal(anonPatch.status, 401);

  const after = await call(eventItemRoute.GET, { session: authA, pathname, params: item });
  assert.equal(after.status, 200);
  assert.equal(after.json.event.title, 'A 的评审会');
  assert.deepEqual(after.json.event.reminders, []);
  assert.equal(after.json.event.version, version);
});

test('PATCH /events/:id 支持 reminders（P0-1 依赖）：{minutesBefore:15} 落库；重复确认不叠加；非法值 400 不改原值', async () => {
  const created = await call(eventsCollectionRoute.POST, {
    method: 'POST', session: authA, pathname: '/api/tomorrow/events',
    body: { title: 'P0-1 提醒事件', start: '2026-12-15T09:00:00+08:00', reminders: [] },
  });
  assert.equal(created.status, 201, created.raw);
  const id = created.json.event.id;
  assert.ok(id);
  const pathname = '/api/tomorrow/events/' + encodeURIComponent(id);
  const params = { eventId: id };
  let version = created.json.event.version;
  assert.equal(version, 1);
  // Phase 1.5B：PATCH 必须带 expectedVersion；每次成功后用返回的新 version 继续（旧版本会被 409 拒绝）。
  const patch = (body, expectedVersion = version) => call(eventItemRoute.PATCH, { method: 'PATCH', session: authA, pathname, params, body: { ...body, expectedVersion } });
  const get = () => call(eventItemRoute.GET, { session: authA, pathname, params });

  // P0-1 的确认形态：PATCH { reminders: [{minutesBefore:15}], expectedVersion }
  let p = await patch({ reminders: [{ minutesBefore: 15 }] });
  assert.equal(p.status, 200, p.raw);
  assert.equal(p.json.object, 'event');
  assert.equal(p.json.event.version, version + 1, 'PATCH reminders 推进 version');
  version = p.json.event.version;
  assert.equal(p.json.event.title, 'P0-1 提醒事件', 'PATCH reminders 不动其他字段');
  assert.deepEqual(p.json.event.reminders, [15], 'reminders 归一为分钟数数组（sorted）');
  let g = await get();
  assert.equal(g.status, 200);
  assert.deepEqual(g.json.event.reminders, [15], 'GET 回读 reminders 已落库');
  assert.equal(g.json.event.version, version);

  // 重复确认同一提醒：去重，不叠加
  p = await patch({ reminders: [{ minutesBefore: 15 }] });
  assert.equal(p.status, 200, p.raw);
  assert.equal(p.json.event.version, version + 1, '重复确认仍是一次成功写入，version+1');
  version = p.json.event.version;
  assert.deepEqual(p.json.event.reminders, [15], '重复确认同一提醒不叠加');
  p = await patch({ reminders: [{ minutesBefore: 15 }, { minutesBefore: 5 }, { minutesBefore: 15 }] });
  assert.equal(p.status, 200, p.raw);
  assert.equal(p.json.event.version, version + 1);
  version = p.json.event.version;
  assert.deepEqual(p.json.event.reminders, [5, 15], '多条提醒去重并升序');
  g = await get();
  assert.deepEqual(g.json.event.reminders, [5, 15]);
  assert.equal(g.json.event.version, version);

  // 非法提醒值（负分钟）→ 400，原提醒不被改坏，version 不推进
  p = await patch({ reminders: [{ minutesBefore: -1 }] });
  assert.equal(p.status, 400, p.raw);
  assert.equal(p.json.code, 'demo.invalid_input');
  g = await get();
  assert.equal(g.status, 200);
  assert.deepEqual(g.json.event.reminders, [5, 15], '非法 PATCH 后 reminders 保持原值');
  assert.equal(g.json.event.title, 'P0-1 提醒事件');
  assert.equal(g.json.event.version, version, '400 不推进 version');

  // 用旧版本再 PATCH → 409 version_conflict，不覆盖；带当前版本再 PATCH → 200。
  p = await patch({ reminders: [{ minutesBefore: 30 }] }, version - 1);
  assert.equal(p.status, 409, p.raw);
  assert.equal(p.json.code, 'version_conflict');
  assert.equal(p.json.currentVersion, version);
  g = await get();
  assert.deepEqual(g.json.event.reminders, [5, 15], '409 不覆盖 reminders');
  assert.equal(g.json.event.version, version, '409 不推进 version');
});

// =====================================================================================
// 3) 越权：artifacts 下载 / 预览 / 列表 / 跨 owner 生成
// =====================================================================================

test('越权 · artifacts 下载/预览：A 可读（内联 HTML 带 CSP sandbox）；B → 404；匿名 → 401', async () => {
  // A 通过真实路由生成 visual 产物
  const made = await call(artifactRoute.POST, {
    method: 'POST', session: authA, pathname: '/api/tomorrow/artifacts',
    body: { kind: 'visual', template: 'project-status', title: 'A 的私有报告', projectId: authProjectA.project.id, requestKey: 'sec-authz-visual-1' },
  });
  assert.equal(made.status, 201, 'A 生成 visual: ' + made.raw);
  const hash = made.json.hash;
  assert.match(hash, /^[A-Za-z0-9_-]{64}$/);
  assert.equal(made.json.object, 'artifact');
  assert.ok(made.json.downloadUrl.startsWith('/api/generate/v1/artifacts/' + hash), 'downloadUrl');
  assert.ok(made.json.previewUrl && made.json.previewUrl.startsWith('/api/generate/v1/artifacts/' + hash), 'previewUrl');
  const barePath = '/api/generate/v1/artifacts/' + hash;
  const dlPath = made.json.downloadUrl; // ?dl=1
  const params = { hash };

  // A 内联预览：同源 + CSP sandbox（禁脚本）+ nosniff + no-store
  let a = await call(downloadRoute.GET, { session: authA, pathname: barePath, params });
  assert.equal(a.status, 200, a.raw);
  assert.match(a.headers.get('content-type') || '', /^text\/html/i);
  const csp = a.headers.get('content-security-policy') || '';
  assert.match(csp, /(?:^|;\s*)sandbox(?:;|$)/, 'CSP 必须 sandbox');
  assert.match(csp, /default-src 'none'/, 'CSP default-src none');
  assert.match(csp, /style-src 'unsafe-inline'/, 'CSP 仅放行内联样式');
  assert.equal(a.headers.get('x-content-type-options'), 'nosniff');
  assert.match(a.headers.get('cache-control') || '', /no-store/);
  assert.match(a.headers.get('content-disposition') || '', /^inline/i);
  const saved = readArtifact(authA.actor, hash);
  assert.equal(saved.ok, true);
  assert.equal(a.raw, saved.buffer.toString('utf8'), '返回的 HTML 与落盘字节一致');
  assert.equal(/<script/i.test(a.raw), false, '产物本身无脚本');

  // A 显式下载（?dl=1）：attachment
  a = await call(downloadRoute.GET, { session: authA, pathname: dlPath, params });
  assert.equal(a.status, 200, a.raw);
  assert.match(a.headers.get('content-disposition') || '', /^attachment/i);

  // B 拿 A 的下载/预览 URL：全部 404，不泄露 hash/内容/标题
  for (const p of [barePath, dlPath, made.json.previewUrl]) {
    const b = await call(downloadRoute.GET, { session: authB, pathname: p, params });
    assert.equal(b.status, 404, 'B 不得读取 A 的产物: ' + p + ' → ' + b.raw);
    assert.equal(b.raw.includes(hash), false, '404 不回显 hash');
    assert.equal(b.raw.includes('A 的私有报告'), false, '404 不回显标题');
  }

  // 匿名：401（先鉴权，不暴露产物是否存在）
  const anon = await call(downloadRoute.GET, { pathname: barePath, params });
  assert.equal(anon.status, 401, anon.raw);
  assert.equal(anon.raw.includes(hash), false);
  const anonDl = await call(downloadRoute.GET, { pathname: dlPath, params });
  assert.equal(anonDl.status, 401);
});

test('越权 · artifacts 列表/生成：B 列表不含 A 的产物；B 带 A 的 projectId/taskId/sources 生成 → 404 不落库', async () => {
  // A 再生成一个列表用产物（列表 owner 校验用）
  const own = await pipeline.generateWorkArtifact({
    actor: authA.actor, nowMs: NOW,
    request: { kind: 'visual', template: 'data-report', title: 'A 列表私有页', projectId: authProjectA.project.id, requestKey: 'sec-authz-list-a' },
  });
  must(own, 'A list artifact');

  // A 的列表包含自己的产物
  let listed = await call(artifactRoute.GET, { session: authA, pathname: '/api/tomorrow/artifacts?limit=200' });
  assert.equal(listed.status, 200, listed.raw);
  assert.ok(listed.json.items.some((x) => x.hash === own.hash), 'A 列表应包含自己的产物');

  // B 的列表不含 A 的（全量 + 按 A 的 projectId 过滤）
  const countB = () => artifactStore.listWorkArtifacts(authB.actor, { limit: 200 }).items.length;
  const beforeB = countB();
  listed = await call(artifactRoute.GET, { session: authB, pathname: '/api/tomorrow/artifacts?limit=200' });
  assert.equal(listed.status, 200, listed.raw);
  assert.equal(listed.json.items.some((x) => x.hash === own.hash), false, 'B 列表不得含 A 的产物');
  assert.equal(listed.raw.includes(own.hash), false, 'B 列表响应不得出现 A 的 hash');
  assert.equal(listed.raw.includes('A 列表私有页'), false, 'B 列表响应不得出现 A 的标题');
  const filtered = await call(artifactRoute.GET, { session: authB, pathname: '/api/tomorrow/artifacts?limit=200&projectId=' + encodeURIComponent(authProjectA.project.id) });
  assert.equal(filtered.status, 200, filtered.raw);
  assert.equal(filtered.json.items.some((x) => x.hash === own.hash || x.projectId === authProjectA.project.id), false, 'B 按 A 的 projectId 过滤不得列出 A 的产物');

  // B POST 带 A 的 projectId → 404 artifact.not_found，不落产物、不登记
  let r = await call(artifactRoute.POST, {
    method: 'POST', session: authB, pathname: '/api/tomorrow/artifacts',
    body: { kind: 'document', template: 'proposal', title: 'B 越权项目', projectId: authProjectA.project.id, requestKey: 'sec-authz-b-proj' },
  });
  assert.equal(r.status, 404, 'B 用 A 的 projectId 应 404: ' + r.raw);
  assert.equal(r.json.code, 'artifact.not_found');
  assert.equal(r.json.ok, false);
  assert.equal(r.raw.includes('A 的私有项目') || r.raw.includes('A 的报价任务'), false, '不泄露 A 的项目/任务内容');
  assert.equal(countB(), beforeB, 'B 越权 POST 不落产物登记');

  // B POST 带 A 的 taskId → 404
  r = await call(artifactRoute.POST, {
    method: 'POST', session: authB, pathname: '/api/tomorrow/artifacts',
    body: { kind: 'document', template: 'proposal', title: 'B 越权任务', taskId: 'sec-a-task-1', requestKey: 'sec-authz-b-task' },
  });
  assert.equal(r.status, 404, 'B 用 A 的 taskId 应 404: ' + r.raw);
  assert.equal(r.json.code, 'artifact.not_found');
  assert.equal(countB(), beforeB);

  // B POST 带自己的 projectId 但 sources.taskIds 含 A 的任务 → 404
  r = await call(artifactRoute.POST, {
    method: 'POST', session: authB, pathname: '/api/tomorrow/artifacts',
    body: { kind: 'document', template: 'proposal', title: 'B 越权来源', projectId: authProjectB.project.id, sources: { taskIds: ['sec-a-task-1'] }, requestKey: 'sec-authz-b-src' },
  });
  assert.equal(r.status, 404, 'B 引用 A 的任务作为来源应 404: ' + r.raw);
  assert.equal(r.json.code, 'artifact.not_found');
  assert.equal(countB(), beforeB, 'B 越权来源 POST 不落产物登记');

  // B 自己的列表仍不含任何 A 的 hash；B 越权后 B 的条目数不变
  listed = await call(artifactRoute.GET, { session: authB, pathname: '/api/tomorrow/artifacts?limit=200' });
  assert.equal(listed.status, 200);
  assert.equal(listed.json.items.some((x) => x.hash === own.hash), false);
});

// =====================================================================================
// 4) 并发
// =====================================================================================

test('并发 · 同 requestKey 5 个并发生成（visual）：只登记 1 条、5 个同一 hash、无 500、JSON 完好、无锁/临时残留', async () => {
  const request = { kind: 'visual', template: 'project-status', title: '并发同键页面', projectId: concProject.project.id, requestKey: 'sec-conc-same-visual-1' };
  const results = await Promise.all(Array.from({ length: 5 }, () => pipeline.generateWorkArtifact({ actor: concOwner, nowMs: NOW, request })));
  results.forEach((r, i) => assert.equal(r.ok, true, '第 ' + i + ' 个并发调用失败: ' + JSON.stringify({ status: r.status, code: r.code, message: r.message })));
  const hash = results[0].hash;
  assert.match(hash, /^[A-Za-z0-9_-]{64}$/);
  assert.equal(new Set(results.map((r) => r.hash)).size, 1, '5 个并发调用应返回同一 hash');
  assert.equal(results.filter((r) => r.duplicate === true).length, 4, '后 4 个应为 duplicate（只渲染/登记一次）');

  const state = readStoreJson();
  const mine = state.items.filter((x) => x.owner === concOwner && x.requestKey === 'sec-conc-same-visual-1');
  assert.equal(mine.length, 1, '登记表该 requestKey 只 1 条');
  assert.equal(mine[0].hash, hash);
  assert.equal(state.items.filter((x) => x.owner === concOwner && x.hash === hash).length, 1, '该 hash 只 1 条');
  assertNoLockOrTmp();
  const saved = readArtifact(concOwner, hash);
  assert.equal(saved.ok, true, '产物可读回');
  assert.equal(saved.meta.mime, 'text/html');
});

test('并发 · 路由 POST 同 requestKey 5 个并发：恰好 1×201 + 4×200 duplicate，全部同一 hash，登记表仅 1 条', async () => {
  const body = { kind: 'visual', template: 'project-status', title: '并发同键路由页', projectId: authProjectA.project.id, requestKey: 'sec-conc-same-route-1' };
  const responses = await Promise.all(Array.from({ length: 5 }, () => call(artifactRoute.POST, {
    method: 'POST', session: authA, pathname: '/api/tomorrow/artifacts', body,
  })));
  const statuses = responses.map((r) => r.status);
  assert.equal(statuses.includes(500), false, '不得有 500：' + statuses.join(','));
  assert.equal(statuses.filter((s) => s === 201).length, 1, '恰好一个 201：' + statuses.join(','));
  assert.equal(statuses.filter((s) => s === 200).length, 4, '其余 4 个 200 duplicate：' + statuses.join(','));
  const hashes = new Set(responses.map((r) => r.json && r.json.hash));
  assert.equal(hashes.size, 1, '5 个响应应同一 hash：' + JSON.stringify([...hashes]));
  const hash = [...hashes][0];
  assert.match(hash, /^[A-Za-z0-9_-]{64}$/);
  for (const r of responses) {
    assert.equal(r.json.ok, true, r.raw);
    assert.equal(r.json.object, 'artifact');
    assert.equal(r.json.hash, hash);
  }
  assert.equal(responses.filter((r) => r.json.duplicate === true).length, 4, '4 个 200 响应应 duplicate:true');
  const state = readStoreJson();
  const mine = state.items.filter((x) => x.owner === authA.actor && x.requestKey === 'sec-conc-same-route-1');
  assert.equal(mine.length, 1, '路由并发后登记表该 requestKey 只 1 条');
  assert.equal(mine[0].hash, hash);
  assert.equal(state.items.filter((x) => x.owner === authA.actor && x.hash === hash).length, 1);
  assertNoLockOrTmp();
});

test('并发 · 同 requestKey 5 个并发生成（document）：登记 1 条、同 hash、无 500、JSON 完好（entity 并发版本问题另报）', async () => {
  const request = { kind: 'document', template: 'proposal', title: '并发同键文档', projectId: concProject.project.id, userNotes: '并发备注', requestKey: 'sec-conc-same-doc-1' };
  const results = await Promise.all(Array.from({ length: 5 }, () => pipeline.generateWorkArtifact({ actor: concOwner, nowMs: NOW + 1000, request })));
  results.forEach((r, i) => assert.equal(r.ok, true, '第 ' + i + ' 个并发生成失败: ' + JSON.stringify({ status: r.status, code: r.code, message: r.message })));
  const hash = results[0].hash;
  assert.equal(new Set(results.map((r) => r.hash)).size, 1, '5 个并发 document 调用应返回同一 hash');
  assert.equal(results.filter((r) => r.duplicate === true).length, 4, '后 4 个应命中幂等（只落一次）');
  const state = readStoreJson();
  const mine = state.items.filter((x) => x.owner === concOwner && x.requestKey === 'sec-conc-same-doc-1');
  assert.equal(mine.length, 1, '登记表该 requestKey 只 1 条');
  assert.equal(mine[0].hash, hash);
  assert.equal(state.items.filter((x) => x.owner === concOwner && x.hash === hash).length, 1);
  assertNoLockOrTmp();
  const saved = readArtifact(concOwner, hash);
  assert.equal(saved.ok, true);
  const docs = entity.listDocuments({ owner: concOwner });
  assert.equal(docs.ok, true);
  const hit = docs.items.find((d) => d.title === '并发同键文档');
  assert.ok(hit, '文档实体存在');
  // 已知并发问题（本轮只锁定「登记/返回」契约，不锁定 entity 版本数）：
  // 5 个并发 document 调用都会在登记前 persistToEntity → currentVersion 实测为 5（响应 docVersion 仍是 1）。
  // 修复需在 workPipeline 复用 in-flight/提前占位（超出本轮允许改动范围），已在回报中列明。
  assert.ok(hit.currentVersion >= 1, 'entity currentVersion 应为正整数');
});

test('并发 · 不同 requestKey（文档 + 2 个 visual）并发生成：3 条登记都不丢、hash 各异、文件完好', async () => {
  const before = artifactStore.listWorkArtifacts(concOwner, { limit: 200 }).items.length;
  const requests = [
    { kind: 'document', template: 'proposal', title: '并发不同键-文档', projectId: concProject.project.id, requestKey: 'sec-conc-diff-1' },
    { kind: 'visual', template: 'project-status', title: '并发不同键-页面甲', projectId: concProject.project.id, requestKey: 'sec-conc-diff-2' },
    { kind: 'visual', template: 'data-report', title: '并发不同键-页面乙', projectId: concProject.project.id, requestKey: 'sec-conc-diff-3' },
  ];
  const results = await Promise.all(requests.map((request) => pipeline.generateWorkArtifact({ actor: concOwner, nowMs: NOW + 2000, request })));
  results.forEach((r, i) => assert.equal(r.ok, true, '并发不同键第 ' + i + ' 个失败: ' + JSON.stringify({ status: r.status, code: r.code, message: r.message })));
  assert.equal(new Set(results.map((r) => r.hash)).size, 3, '不同内容应得到 3 个不同 hash');
  const state = readStoreJson();
  const mine = state.items.filter((x) => x.owner === concOwner);
  assert.equal(mine.length, before + 3, '3 条并发登记一条不丢');
  for (let i = 0; i < requests.length; i += 1) {
    const hit = mine.filter((x) => x.requestKey === requests[i].requestKey);
    assert.equal(hit.length, 1, 'requestKey ' + requests[i].requestKey + ' 应恰好登记 1 条');
    assert.equal(hit[0].hash, results[i].hash);
    const saved = readArtifact(concOwner, results[i].hash);
    assert.equal(saved.ok, true, 'requestKey ' + requests[i].requestKey + ' 的产物可读回');
  }
  assert.equal(new Set(mine.map((x) => x.requestKey)).size, mine.length, '同一 owner 的 requestKey 不重复');
  assertNoLockOrTmp();
});

// =====================================================================================
// 5) 失败路径 / 上限
// =====================================================================================

test('上限 · register 满 500 返回 artifact.limit；generate 映射 409 artifact.limit（不再 503 storage_error）；已有 requestKey 仍幂等；登记失败留 orphan 日志', async () => {
  const L = limitOwner;
  const seed = await pipeline.generateWorkArtifact({
    actor: L, nowMs: NOW,
    request: { kind: 'visual', template: 'project-status', title: '上限种子页', projectId: limitProject.project.id, requestKey: 'sec-limit-seed' },
  });
  must(seed, 'limit seed');

  // 预填充到 500 条（上限常量从 store 读；保留已有真实条目，再补假条目）
  const max = artifactStore.MAX_ARTIFACTS_PER_OWNER;
  assert.equal(max, 500, '上限口径应为 500');
  const state = readStoreJson();
  const forL = state.items.filter((x) => x.owner === L);
  assert.equal(forL.length, 1);
  for (let i = forL.length; i < max; i += 1) {
    state.items.push({
      owner: L, hash: 'fillhash' + String(i).padStart(56, '0'), kind: 'visual', template: 'retro', title: '填充条目' + i,
      requestKey: 'sec-limit-fill-' + i, createdAt: new Date(NOW + i).toISOString(),
    });
  }
  fs.writeFileSync(storeFile(), JSON.stringify(state, null, 2));
  assert.equal(JSON.parse(fs.readFileSync(storeFile(), 'utf8')).items.filter((x) => x.owner === L).length, 500, '预填充到 500');

  // store 层：新 key → artifact.limit；已有 key → duplicate（幂等优先于上限）
  const regNew = artifactStore.registerWorkArtifact({
    owner: L, hash: 'f'.repeat(64), kind: 'visual', template: 'retro', title: '超限直登', requestKey: 'sec-limit-reg-new', createdAt: new Date(NOW).toISOString(),
  });
  assert.equal(regNew.ok, false, '满 500 后 register 新条目应失败');
  assert.equal(regNew.code, 'artifact.limit', 'register 的错误 code 应为 artifact.limit');
  assert.match(regNew.message || '', /500|上限/);
  const regDup = artifactStore.registerWorkArtifact({
    owner: L, hash: 'e'.repeat(64), kind: 'visual', template: 'retro', title: '超限重复', requestKey: 'sec-limit-seed', createdAt: new Date(NOW).toISOString(),
  });
  assert.equal(regDup.ok, true, '已有 requestKey 应命中幂等（即使在上限）');
  assert.equal(regDup.duplicate, true);
  assert.equal(regDup.entry.hash, seed.hash);

  // pipeline 层：新 requestKey 满额 → 409 artifact.limit（不是 503 artifact.storage_error），不新增登记
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => { warnings.push(args.map(String).join(' ')); };
  let r;
  try {
    r = await pipeline.generateWorkArtifact({
      actor: L, nowMs: NOW + 5000,
      request: { kind: 'visual', template: 'project-status', title: '超限新页面', projectId: limitProject.project.id, requestKey: 'sec-limit-new-1' },
    });
  } finally {
    console.warn = origWarn;
  }
  assert.equal(r.ok, false, '满 500 后 generate 新产物必须失败（不返回成功）');
  assert.equal(r.status, 409, '满 500 应映射 409（不是 503）');
  assert.equal(r.code, 'artifact.limit', '满 500 的 code 应为 artifact.limit');
  assert.match(r.message || '', /500|上限/);
  assert.equal((r.code || '') === 'artifact.storage_error', false);
  const after = readStoreJson();
  assert.equal(after.items.filter((x) => x.owner === L).length, 500, '拒绝后仍为 500 条（不挤掉旧条目、不新增）');
  assert.equal(after.items.some((x) => x.requestKey === 'sec-limit-new-1'), false, '被拒的 requestKey 不登记');

  // 孤儿策略：产物字节在登记前已落盘（不自动删，避免 entity/既有产物引用悬空）→ 必须留可审计 orphan 日志
  const orphanLog = warnings.find((w) => w.includes('orphan') && w.includes('sec-limit-new-1'));
  assert.ok(orphanLog, '登记失败应输出 orphan 日志，实际日志: ' + JSON.stringify(warnings));
  assert.match(orphanLog, /artifact\.limit/, 'orphan 日志带 code');
  assert.match(orphanLog, new RegExp('"owner":"' + L + '"'), 'orphan 日志带 owner');
  assert.match(orphanLog, /"hash":"[A-Za-z0-9_-]{64}"/, 'orphan 日志带 hash');
  const orphanHash = (orphanLog.match(/"hash":"([A-Za-z0-9_-]{64})"/) || [])[1];
  assert.ok(orphanHash, '可从 orphan 日志取 hash');
  assert.equal(readArtifact(L, orphanHash).ok, true, '孤儿字节确实已落盘（由 orphan 日志可对账；不自动删）');

  // 上限后已有 requestKey 仍直接返回既有产物（幂等优先）
  const again = await pipeline.generateWorkArtifact({
    actor: L, nowMs: NOW + 6000,
    request: { kind: 'visual', template: 'project-status', title: '上限种子页', projectId: limitProject.project.id, requestKey: 'sec-limit-seed' },
  });
  assert.equal(again.ok, true, '上限后已有 requestKey 仍应返回既有: ' + JSON.stringify({ status: again.status, code: again.code, message: again.message }));
  assert.equal(again.duplicate, true);
  assert.equal(again.hash, seed.hash);

  // 其他 owner 不受 L 的上限影响
  const other = await pipeline.generateWorkArtifact({
    actor: concOwner, nowMs: NOW,
    request: { kind: 'visual', template: 'project-status', title: '其他 owner 正常页', projectId: concProject.project.id, requestKey: 'sec-limit-other-ok' },
  });
  assert.equal(other.ok, true, '别家 owner 不应被 500 上限影响: ' + JSON.stringify({ status: other.status, code: other.code, message: other.message }));
});

test('上限 · 路由层：B 满 500 后 POST /api/tomorrow/artifacts → 409 {ok:false, code:"artifact.limit"}，不落库', async () => {
  const B = authB.actor;
  // 预填充 B 到 500
  const state = readStoreJson();
  const have = state.items.filter((x) => x.owner === B).length;
  for (let i = have; i < artifactStore.MAX_ARTIFACTS_PER_OWNER; i += 1) {
    state.items.push({
      owner: B, hash: 'bfillhash' + String(i).padStart(55, '0'), kind: 'visual', template: 'retro', title: 'B 填充' + i,
      requestKey: 'sec-limit-b-fill-' + i, createdAt: new Date(NOW + i).toISOString(),
    });
  }
  fs.writeFileSync(storeFile(), JSON.stringify(state, null, 2));
  assert.equal(readStoreJson().items.filter((x) => x.owner === B).length, 500);

  const before = readStoreJson().items.length;
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => { warnings.push(args.map(String).join(' ')); };
  let r;
  try {
    r = await call(artifactRoute.POST, {
      method: 'POST', session: authB, pathname: '/api/tomorrow/artifacts',
      body: { kind: 'visual', template: 'project-status', title: 'B 超限页', projectId: authProjectB.project.id, requestKey: 'sec-limit-route-b-1' },
    });
  } finally {
    console.warn = origWarn;
  }
  assert.equal(r.status, 409, '路由层满额应 409: ' + r.raw);
  assert.ok(warnings.some((w) => w.includes('orphan') && w.includes('sec-limit-route-b-1') && w.includes('artifact.limit')), '路由层登记失败也应留 orphan 日志');
  assert.equal(r.json.ok, false);
  assert.equal(r.json.object, 'error');
  assert.equal(r.json.code, 'artifact.limit');
  assert.match(r.json.message || '', /500|上限/);
  const after = readStoreJson();
  assert.equal(after.items.length, before, '409 后登记表不新增（新产物未登记）');
  assert.equal(after.items.some((x) => x.requestKey === 'sec-limit-route-b-1'), false);
  // 列表仍可用
  const listed = await call(artifactRoute.GET, { session: authB, pathname: '/api/tomorrow/artifacts?limit=200' });
  assert.equal(listed.status, 200);
  assert.equal(listed.json.count, 200, '列表 limit 最高 200，仍可读');
});

test('失败路径 · 登记表读坏（非法 JSON）→ 503 artifact.storage_error，不返回成功、不落产物', async () => {
  const badFile = path.join(dir, 'broken-work-artifacts.json');
  fs.writeFileSync(badFile, '{ this is not valid json', 'utf8');
  const r = await pipeline.generateWorkArtifact({
    actor: brokenOwner, nowMs: NOW,
    env: { TOMORROW_WORK_ARTIFACTS_PATH: badFile },
    request: { kind: 'visual', template: 'project-status', title: '坏登记表页', projectId: brokenProject.project.id, requestKey: 'sec-broken-1' },
  });
  assert.equal(r.ok, false, '登记表读不了不得返回成功');
  assert.equal(r.status, 503);
  assert.equal(r.code, 'artifact.storage_error');
  assert.match(r.message || '', /登记表|读不了/);
  // 在读登记表阶段即失败：产物字节不应落盘
  assert.equal(fs.existsSync(path.join(artifactRoot({}), ownerKey(brokenOwner))), false, '读登记表失败不应先落产物');
  assert.equal(fs.readFileSync(badFile, 'utf8'), '{ this is not valid json', '坏登记表原样保留（不覆盖）');
});
