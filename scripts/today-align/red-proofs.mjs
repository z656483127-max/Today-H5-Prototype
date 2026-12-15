#!/usr/bin/env node
// Today-Align v1 · red proofs（红证）。
// 在隔离临时 root + fixture（clean = 全部合规的小型合成 store）上，逐项注入 9 个旧 bug：
//   R1  workArtifactSpec 客户提案模板截胡        → materials_quality 必红
//   R2  静态 6 句灵感 / 4 chips 未豁免            → static_surfaces 必红
//   R3  system_outcome（我替你办成了…）事实        → facts_hygiene 必红
//   R4  test 事实 GA26 / 验收                      → facts_hygiene 必红
//   R5  brief 28 vs today batch 1                  → brief_consistency 必红
//   R6  重复/冲突任务 交季度报告                   → tasks_hygiene 必红
//   R7  feed 非 AI prompt 被忽略/假标签            → feed_truth 必红
//   R8  data-source 假 active（device/mcp）         → source_truth 必红
//   R9  动态句可视化/整理/复盘非法路由 或 无来源     → routes 必红
// 每项 before 必须 gate fail 且命中目标域违规；after（恢复 clean fixture/clean router）必须 9 域 0 违规且 gate pass。
// 真实调用 audit.mjs 子进程与真实规则；不复写常量、不修改工作树产品代码；临时目录用后清理（--keep 保留）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { P0 } from './lib/common.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKTREE = path.resolve(HERE, '..', '..');
const AUDIT = path.join(HERE, 'audit.mjs');
const OWNER = 'own-29f1a908-8be1-4369-844e-5a1c565869ec';
const FIXED_NOW = '2026-12-15T04:00:00.000Z'; // Asia/Shanghai 2026-12-15 12:00
const BDATE = '2026-12-15';

export function parseArgs(argv = process.argv.slice(2)) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2); const n = argv[i + 1];
      if (n == null || n.startsWith('--')) out[k] = true; else { out[k] = n; i++; }
    }
  }
  return out;
}

function writeFile(p, s) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); }
function readFile(p) { return fs.readFileSync(p, 'utf8'); }

// ---------- clean root 构建 ----------
const CLEAN_PUBLIC = {
  'public/tomorrow.html': '<!doctype html><html><body><div id="chatBody"></div><textarea id="composerInput" placeholder=""></textarea></body></html>\n',
  'public/js/tomorrow-chat.js': '/* clean fixture surface: dynamic suggestions come from API; feed label is honest */\nvar __taFeedLabel = "AI 资讯";\n',
  'public/tomorrow-inspiration.js': '/* clean fixture: inspiration is dynamic; no PROMPTS array */\n',
  'public/tomorrow-v4.js': '/* clean fixture: no static TIPS / v4Quick starter */\n',
  'public/js/tomorrow-today.js': '/* clean fixture: no static today quick chips */\n',
};

const FIXED_WORKARTIFACT = `export function workArtifactSpec(text, formatHint = null) {
  const s = String(text || '');
  if (!s) return null;
  // fixed behavior (red-proof clean baseline): 仅显式点名「模板/脚手架」才返回 spec；常见关键词默认交给模型+真实来源。
  const explicit = /(?:用|按|套|走|使用|套用).{0,10}(?:提案模板|周报模板|复盘模板|评审模板|计划模板|方案模板|可视化模板|固定模板|模板|脚手架)|(?:固定模板|脚手架)/.test(s);
  if (!explicit) return null;
  const isVisual = formatHint === 'page' || /可视化|看板|时间线|仪表盘|页面/.test(s);
  if (isVisual) {
    let template = 'project-status';
    if (/时间线|日程|安排/.test(s)) template = 'timeline';
    else if (/复盘/.test(s)) template = 'retro';
    else if (/对比/.test(s)) template = 'compare';
    else if (/数据|周报|月报|指标/.test(s)) template = 'data-report';
    return { kind: 'visual', template };
  }
  if (formatHint && formatHint !== 'docx') return null;
  let template = null;
  if (/提案/.test(s)) template = 'proposal';
  else if (/周报|月报|周总结|本周总结/.test(s)) template = 'weekly';
  else if (/评审|复盘/.test(s)) template = 'review';
  else if (/方案|计划|规划/.test(s)) template = 'plan';
  return template ? { kind: 'document', template } : null;
}

`;

// 冻结的旧 bug 实现（来自 origin/master 85eb54c7 的 workArtifactSpec）：不依赖当前工作树是否已修，红证跨合并仍成立。
export const OLD_WORKARTIFACT = `export function workArtifactSpec(text, formatHint = null) {
  const s = String(text || '');
  if (!s) return null;
  // 旧 bug：常见关键词固定模板截胡（必须有「产出动词」）
  if (!/(?:生成|做|写|出|整|弄|准备|来|导|转成)/.test(s)) return null;
  const isVisual = formatHint === 'page' || /(?:可视化|报告页|页面|看板|时间线|仪表盘|一张图)/.test(s);
  if (isVisual) {
    let template = 'project-status';
    if (/时间线|日程|安排/.test(s)) template = 'timeline';
    else if (/复盘/.test(s)) template = 'retro';
    else if (/对比/.test(s)) template = 'compare';
    else if (/数据|周报|月报|指标/.test(s)) template = 'data-report';
    return { kind: 'visual', template };
  }
  if (formatHint && formatHint !== 'docx') return null;
  let template = null;
  if (/提案/.test(s)) template = 'proposal';
  else if (/周报|月报|周总结|本周总结/.test(s)) template = 'weekly';
  else if (/评审|复盘/.test(s)) template = 'review';
  else if (/方案|计划|规划/.test(s)) template = 'plan';
  return template ? { kind: 'document', template } : null;
}

`;

// 冻结的旧 x9Feed 行为：仅 aiWanted 二值 AI 过滤，非 AI 指示被忽略（用于 R7 的可移植注入）。
export const FROZEN_OLD_X9FEED = `// frozen old x9Feed for red-proofs R7: binary aiWanted only, non-AI prompt ignored.
export const FEED_MAX_POSTS = 12;
export async function fetchFeedPosts({ prompt = '', limit = 12 } = {}) {
  const aiWanted = /AI|人工智能|大模型|模型|智能|科技|技术/i.test(String(prompt));
  const aiRe = /AI|人工智能|大模型|模型|智能|芯片|算法|agent|Agent|LLM|OpenAI|Anthropic|Gemini|GPT/i;
  const all = [];
  for (const s of [{ url: 'https://stub.invalid/a' }]) {
    const r = await fetch(s.url, { headers: { 'user-agent': 'stub' } });
    const xml = await r.text();
    const re = /<item>([\\s\\S]*?)<\\/item>/g; let m;
    while ((m = re.exec(xml))) {
      const t = />([^<]*)<\\/title>/.exec(m[1]); const d = />([^<]*)<\\/description>/.exec(m[1]);
      const title = t ? t[1] : ''; const desc = d ? d[1] : '';
      if (!title) continue;
      if (aiWanted && !aiRe.test(title + ' ' + desc)) continue;
      if (!all.some((x) => x.title === title)) all.push({ id: 'frozen-' + title.length, title, desc, source: 'stub' });
    }
  }
  return { ok: all.length > 0, posts: all.slice(0, limit), aiFiltered: aiWanted };
}
`;

function replaceWorkArtifactSpec(routerSource, replacement) {
  const start = routerSource.indexOf('export function workArtifactSpec(');
  const end = routerSource.indexOf('export const ROUTE_HANDOFF_LIMIT', start);
  if (start < 0 || end < 0) throw new Error('red-proofs: cannot locate workArtifactSpec in intentRouter.js');
  return routerSource.slice(0, start) + replacement + routerSource.slice(end);
}
function makeCleanRouterSource(origRouter) {
  return replaceWorkArtifactSpec(origRouter, FIXED_WORKARTIFACT);
}
function makeBuggyMaterialSource(cleanRouter) {
  return replaceWorkArtifactSpec(cleanRouter, OLD_WORKARTIFACT);
}

function makeBuggyRoutesSource(cleanRouter) {
  const marker = 'export function routeIntent(text) {';
  const at = cleanRouter.indexOf(marker);
  if (at < 0) throw new Error('red-proofs: cannot locate routeIntent');
  const inject = `${marker}
  { const __rp = SAFE(text); if (/把今天的安排做成可视化页|可视化|整理今天的安排|复盘这周/.test(__rp)) return { ok: true, intent: 'task', target: 'tasks.create', reasonCode: 'redproof-old-route-bug', reason: 'injected old bug: visual/organize/retro -> task' }; }`;
  return cleanRouter.slice(0, at) + inject + cleanRouter.slice(at + marker.length);
}

export function buildCleanFixture(owner = OWNER) {
  const T = (id, title, dueAt, extra = {}) => ({ id, name: title, title, status: 'succeeded', taskType: 'plan', disposition: 'pending', dueAt, createdAt: '2026-12-14T16:40:47.372Z', ownerId: owner, ...extra });
  const taskT1 = T('task-t1', '带豆包去洗澡', Date.parse('2026-12-19T02:00:00.000Z'));
  const facts = [{
    factId: 'fact-clean-1', actor: owner, text: '用户计划在2026年12月19日至20日的周末带豆包去洗澡。', type: 'fact', scope: 'global',
    topic: '宠物', tags: ['豆包', '洗澡'], createdAt: '2026-12-14T16:38:00.000Z', updatedAt: '2026-12-14T16:38:00.000Z', version: 1,
  }];
  const profiles = [{
    actor: owner, profileId: 'memory-summary', kind: 'memorySummary', state: 'model', updatedAt: '2026-12-14T19:09:09.505Z', version: 1,
    text: '你计划这个周末带豆包去洗澡。',
    sections: [{ title: '宠物', text: '你计划这个周末带豆包去洗澡。', basis: ['fact-clean-1'] }],
    generatedFrom: ['fact-clean-1'],
  }];
  const proactive = [{ id: 'pq-clean-1', actor: owner, kind: 'nudge', text: '你刚记下一条重要发现（fact-clean-1）：你计划这个周末带豆包去洗澡。要不要展开看看？', read: false, createdAt: Date.parse('2026-12-14T20:00:00.000Z') }];
  const artifact = {
    owner, hash: 'clean-art-1-00000000000000000000000000000000000000000000', kind: 'document', template: null, title: '带豆包去洗澡 · 照护清单',
    projectId: null, taskId: 'task-t1', origin: 'chat.document', taskLinkBasis: 'task_title_match', filename: '带豆包去洗澡-照护清单.docx',
    docId: 'doc-clean-1', docVersion: 1, createdAt: '2026-12-14T19:09:05.714Z', gaps: [], sourcesCount: 2,
    sources: [
      { type: 'task', id: 'task-t1', label: '带豆包去洗澡', excerpt: '任务：带豆包去洗澡' },
      { type: 'memory', id: 'fact-clean-1', factId: 'fact-clean-1', label: '用户计划在2026年12月19日至20日的周末带豆包去洗澡。', excerpt: '用户计划在2026年12月19日至20日的周末带豆包去洗澡。' },
    ],
    sections: [{ id: 'body', kind: 'text', title: '正文', sourceRefs: ['task-t1', 'fact-clean-1'] }],
  };
  const briefs = {
    object: 'briefs', morning: '今天有 1 张卡片等你看，最上面是「带豆包去洗澡」。', liveText: '今天有 1 张卡片等你看，最上面是「带豆包去洗澡」。',
    evening: '今天完成 0 件，还有 1 件未处理。', generatedAt: FIXED_NOW, asOf: FIXED_NOW, businessDate: BDATE, timeZone: 'Asia/Shanghai', dataVersion: 'clean-v1',
    counts: { cards: 1, firstCard: { id: 'task-t1', title: '带豆包去洗澡' }, pendingTasks: 1 },
  };
  const briefsBatch = {
    object: 'brief-batch', dayKey: BDATE, generatedAt: FIXED_NOW, timeZone: 'Asia/Shanghai', batch: { id: 'brief-batch-clean', count: 1, memberTaskIds: ['task-t1'], members: [{ taskId: 'task-t1', title: '带豆包去洗澡' }] },
  };
  const insights = [{ topic: '带豆包去洗澡', count: 1, type: 'theme', category: 'plan', sources: [{ type: 'task', id: 'task-t1', text: '带豆包去洗澡', at: '2026-12-14T16:40:47.372Z' }] }];
  const candidates = [{ candidateId: 'cand-clean-1', kind: 'repeat', category: 'understand', type: 'theme', text: '你最近反复提到「带豆包去洗澡」', basis: ['evt-clean-1'], status: 'pending', createdAt: FIXED_NOW }];
  const sources = [
    { id: 'task', name: '任务', kind: 'h5', status: 'active', capabilities: ['read'], note: '', itemCount: 1, lastCollectedAt: Date.parse('2026-12-15T03:30:00.000Z') },
    { id: 'device', name: '设备（基础）', kind: 'h5', status: 'reserved', capabilities: ['read'], note: 'UA/屏幕/时区；原生能力预留', itemCount: 0, lastCollectedAt: null },
    { id: 'health', name: '健康（演示）', kind: 'mock', status: 'active', capabilities: ['read'], note: 'H5 手动录入+演示数据（simulated:true）', itemCount: 0, lastCollectedAt: null },
  ];
  const collectStatus = { object: 'collect-status', dayKey: BDATE, todayTotal: 1, activeSources: 2, reservedSources: 1, distribution: [{ id: 'task', name: '任务', itemCount: 1, lastCollectedAt: sources[0].lastCollectedAt }] };
  const skills = [
    { id: 'meeting', name: '会议纪要', category: '文档', enabled: true, examples: ['帮我整理一份会议纪要：'] },
    { id: 'weekly', name: '周报', category: '文档', enabled: true, examples: ['帮我写份周报：'] },
  ];
  const suggestions = [{ id: 'sug-clean-1', text: '把今天的安排做成可视化页', sourceRefs: ['task-t1'], reason: '你今天有 1 个待办', createdAt: FIXED_NOW }];
  const x9feed = { prompt: '为我打造一个关于 AI 每日新闻资讯的动态版块。保持内容简洁直接。', posts: [{ id: 'feed-clean-1', title: 'AI 模型发布新版本', desc: 'LLM 与 Agent 工具链更新', source: '示例源', link: 'https://example.test/ai-1', publishedAt: Date.parse('2026-12-15T01:00:00.000Z') }], updatedAt: Date.parse('2026-12-15T03:00:00.000Z') };
  return {
    _note: 'Today-Align red-proofs clean fixture（合成的最小合规 store；仅用于红证，不代表生产数据）',
    ownerId: owner,
    tasks: [taskT1], facts, profiles, histories: [], events: [], projects: [],
    artifacts: [artifact], briefs, briefsBatch, insights, candidates, sources, collectStatus,
    skills, suggestions, x9feed, x9: { activities: [], ideas: [], library: [] }, proactive, pending: [], asks: [],
    traces: undefined,
  };
}

function prepareWorkspace(rootDir) {
  const cleanRoot = path.join(rootDir, 'clean-root');
  const work = path.join(rootDir, 'work');
  fs.mkdirSync(path.join(cleanRoot, 'server/tomorrow'), { recursive: true });
  fs.mkdirSync(path.join(cleanRoot, 'scripts/today-align'), { recursive: true });
  for (const [rel, content] of Object.entries(CLEAN_PUBLIC)) writeFile(path.join(cleanRoot, rel), content);
  // 只复制被审计真调的 3 个模块（保持从 temp root 导入 = 真代码注入）；不复制整个 worktree。
  for (const rel of ['intentRouter.js', 'workTime.js']) {
    fs.copyFileSync(path.join(WORKTREE, 'server/tomorrow', rel), path.join(cleanRoot, 'server/tomorrow', rel));
  }
  // x9Feed 用冻结的旧实现（不依赖工作树当前是否已修；红证注入的是「旧 bug」本身）。
  writeFile(path.join(cleanRoot, 'server/tomorrow/x9Feed.js'), FROZEN_OLD_X9FEED);
  const allow = path.join(WORKTREE, 'scripts/today-align/allowlist.json');
  if (fs.existsSync(allow)) fs.copyFileSync(allow, path.join(cleanRoot, 'scripts/today-align/allowlist.json'));
  const origRouter = readFile(path.join(WORKTREE, 'server/tomorrow/intentRouter.js'));
  const cleanRouter = makeCleanRouterSource(origRouter);
  const buggyMaterial = makeBuggyMaterialSource(cleanRouter); // 冻结旧实现：关键词固定模板截胡（不依赖工作树是否已修）
  const buggyRoutes = makeBuggyRoutesSource(cleanRouter);
  writeFile(path.join(work, 'intentRouter.clean.js'), cleanRouter);
  writeFile(path.join(work, 'intentRouter.buggyMaterial.js'), buggyMaterial);
  writeFile(path.join(work, 'intentRouter.buggyRoutes.js'), buggyRoutes);
  fs.writeFileSync(path.join(cleanRoot, 'server/tomorrow/intentRouter.js'), cleanRouter);
  const cleanFixture = buildCleanFixture();
  writeFile(path.join(work, 'clean-fixture.json'), JSON.stringify(cleanFixture, null, 2) + '\n');
  return { cleanRoot, work, routerPath: path.join(cleanRoot, 'server/tomorrow/intentRouter.js'), cleanRouter, buggyMaterial, buggyRoutes, cleanFixture };
}

function snapshotRouter(ws) { return readFile(ws.routerPath); }
function restoreRouter(ws) { fs.writeFileSync(ws.routerPath, ws.cleanRouter); }
function setRouter(ws, content) { fs.writeFileSync(ws.routerPath, content); }

function runAudit(ws, fixturePath, tag) {
  const outPath = path.join(ws.work, `out-${tag}.json`);
  try { fs.unlinkSync(outPath); } catch { /* ignore */ }
  const args = [AUDIT, '--owner', 'beta05', '--fixture', fixturePath, '--root', ws.cleanRoot, '--now', FIXED_NOW, '--json', outPath, '--quiet'];
  const r = spawnSync(process.execPath, args, { encoding: 'utf8', env: { ...process.env, NODE_NO_WARNINGS: '1' }, timeout: 120000 });
  let report = null;
  try { report = JSON.parse(readFile(outPath)); } catch { /* leave null */ }
  return { status: r.status, report, stdout: (r.stdout || '').slice(0, 500), stderr: (r.stderr || '').slice(0, 1500) };
}

function summarizeRun(run) {
  const r = run.report;
  if (!r) return { ok: false, status: run.status, stderr: run.stderr };
  return {
    exitCode: run.status, gate: r.gate, score: r.score,
    violations: r.totals ? r.totals.violations : null,
    p0: r.totals ? r.totals.p0 : null,
    domains: Object.fromEntries(Object.entries(r.domains).map(([k, v]) => [k, { total: v.total, score: v.score, p0: v.p0 }])),
    domainViolations: Object.fromEntries(Object.entries(r.domains).filter(([, v]) => v.total > 0).map(([k, v]) => [k, v.violations.map((x) => ({ rule: x.rule, title: x.title, message: (x.message || '').slice(0, 120) }))])),
  };
}

function pickViol(rep, domain, rules = null) {
  const dom = rep && rep.domains && rep.domains[domain];
  if (!dom) return [];
  return dom.violations.filter((v) => !rules || rules.includes(v.rule));
}

// ---------- 9 proofs ----------
function proofDefs() {
  return [
    {
      id: 'R1', name: 'workArtifactSpec 客户提案模板截胡', targetDomain: 'materials_quality',
      inject: (ws, clean) => { setRouter(ws, ws.buggyMaterial); return { fixture: clean, router: 'buggyMaterial (工作树旧 intentRouter 原样)' }; },
      check: (rep) => {
        const v = pickViol(rep, 'materials_quality', ['spec_hijack']);
        const hit = v.some((x) => /做一份客户提案/.test(x.title) && /proposal/.test(JSON.stringify(x.evidence)));
        return { ok: hit && v.length >= 1, matched: v.map((x) => x.title).slice(0, 4), detail: 'spec_hijack 命中「做一份客户提案」→ proposal' };
      },
      restore: (ws) => restoreRouter(ws),
    },
    {
      id: 'R2', name: '静态 6 句灵感 / 4 chips 未豁免', targetDomain: 'static_surfaces',
      inject: (ws, clean) => {
        const publicFiles = {
          'public/tomorrow-inspiration.js': "var PROMPTS = [\n  '帮我记一件事',\n  '整理今天的安排',\n  '把这周复盘一下',\n  '给这件事列个待办计划',\n  '生成一份提案文档',\n  '把今天的安排做成可视化页'\n];\nfunction render(){ PROMPTS.forEach(function(p){ var b=document.createElement('button'); b.setAttribute('data-tmn-prompt', p); }); }\n",
          'public/tomorrow.html': '<!doctype html><html><body><div class="chips">\n<button class="chip" type="button" data-chip="今天还有什么安排？">今天还有什么安排？</button>\n<button class="chip" type="button" data-chip="帮我记一件事">帮我记一件事</button>\n<button class="chip" type="button" data-chip="帮我回一条消息">帮我回消息</button>\n<button class="chip" type="button" data-vizchip="1">生成可视化页</button>\n</div></body></html>\n',
        };
        return { fixture: { ...clean, publicFiles }, router: 'clean', note: 'publicFiles overlay: 6 live PROMPTS + 4 data-chip' };
      },
      check: (rep) => {
        const prompts = pickViol(rep, 'static_surfaces', ['static_prompt']);
        const chips = pickViol(rep, 'static_surfaces', ['static_chip']);
        return { ok: prompts.length === 6 && chips.length === 4, matched: { prompts: prompts.length, chips: chips.length }, detail: '6 条 static_prompt + 4 条 static_chip；旧 PROMPTS allowlist 因仍渲染被拒' };
      },
      restore: (ws) => { /* overlay 仅存在于 fixture，无需恢复文件 */ restoreRouter(ws); },
    },
    {
      id: 'R3', name: 'system_outcome 事实（我替你办成了…）进入懂你层', targetDomain: 'facts_hygiene',
      inject: (ws, clean) => {
        const sys = { factId: 'fact-r3-sys', actor: OWNER, text: '我替你办成了：生成了文件《客户提案.docx》', type: 'fact', scope: 'global', topic: '工作', createdAt: '2026-12-14T20:00:00.000Z', updatedAt: '2026-12-14T20:00:00.000Z', version: 1 };
        return {
          fixture: {
            ...clean,
            facts: [...clean.facts, sys],
            profiles: clean.profiles.map((p) => ({ ...p, text: p.text + ' 我替你办成了：生成了文件《客户提案.docx》', sections: p.sections.map((s) => ({ ...s, text: s.text + ' 我替你办成了：生成了文件《客户提案.docx》', basis: [...s.basis, 'fact-r3-sys'] })) })),
            proactive: [...clean.proactive, { id: 'pq-r3', actor: OWNER, kind: 'nudge', text: '你刚记下一条重要发现（fact-r3-sys）：我替你办成了：生成了文件《客户提案.docx》，要不要展开看看？', read: false, createdAt: Date.parse('2026-12-14T20:01:00.000Z') }],
          }, router: 'clean',
        };
      },
      check: (rep) => {
        const polluted = pickViol(rep, 'facts_hygiene', ['polluted_fact']).filter((x) => x.id.endsWith('system_outcome'));
        const prof = pickViol(rep, 'facts_hygiene', ['profile_polluted']);
        const pq = pickViol(rep, 'facts_hygiene', ['proactive_polluted']);
        return { ok: polluted.length === 1 && prof.length === 1 && pq.length === 1, matched: { systemOutcome: polluted.length, profile: prof.length, proactive: pq.length }, detail: 'facts system_outcome + profile 输入 + proactive 队列均被检出' };
      },
      restore: (ws) => restoreRouter(ws),
    },
    {
      id: 'R4', name: 'test 事实 GA26/验收进入 memory facts', targetDomain: 'facts_hygiene',
      inject: (ws, clean) => ({
        fixture: {
          ...clean,
          facts: [...clean.facts,
            { factId: 'fact-r4-ga26', actor: OWNER, text: '用户姓名是 GA26测试员', type: 'fact', scope: 'global', topic: '身份', createdAt: '2026-12-14T20:00:00.000Z', updatedAt: '2026-12-14T20:00:00.000Z', version: 1 },
            { factId: 'fact-r4-accept', actor: OWNER, text: '验收任务a5be3a开会', type: 'fact', scope: 'global', createdAt: '2026-12-14T20:00:00.000Z', updatedAt: '2026-12-14T20:00:00.000Z', version: 1 },
          ],
        }, router: 'clean',
      }),
      check: (rep) => {
        const polluted = pickViol(rep, 'facts_hygiene', ['polluted_fact']).filter((x) => x.id.endsWith('meta_test'));
        const hit = polluted.length === 1 && polluted[0].count >= 2 && polluted[0].evidence && polluted[0].evidence.items.some((i) => /GA26/.test(i.text)) && polluted[0].evidence.items.some((i) => /验收/.test(i.text));
        return { ok: hit, matched: { metaTest: polluted[0]?.count ?? 0, titles: polluted.map((x) => x.title) }, detail: 'GA26测试员 + 验收任务 两条均归 meta_test' };
      },
      restore: (ws) => restoreRouter(ws),
    },
    {
      id: 'R5', name: 'brief 28 vs today batch 1（计数/首卡/待处置/文本不一致）', targetDomain: 'brief_consistency',
      inject: (ws, clean) => ({
        fixture: {
          ...clean,
          briefs: {
            ...clean.briefs,
            morning: '今天有 28 张卡片等你看，最上面是「买牛奶」。', liveText: '今天有 28 张卡片等你看，最上面是「买牛奶」。',
            evening: '今天完成 0 件，还有 28 件未处理。',
            counts: { cards: 28, firstCard: { id: 'task-milk', title: '买牛奶' }, pendingTasks: 28 },
          },
        }, router: 'clean',
      }),
      check: (rep) => {
        const vs = pickViol(rep, 'brief_consistency');
        const rules = new Set(vs.map((v) => v.rule));
        const need = ['cards_mismatch', 'first_card_mismatch', 'text_card_count_mismatch', 'text_first_task_mismatch', 'pending_mismatch', 'text_pending_mismatch'];
        const hit = need.filter((r) => rules.has(r));
        return { ok: hit.length === need.length, matched: { hit, rules: [...rules] }, detail: '卡片数/首卡/待处置/文本数字均对账失败（batch 仍 1 张「带豆包去洗澡」）' };
      },
      restore: (ws) => restoreRouter(ws),
    },
    {
      id: 'R6', name: '重复/冲突任务 交季度报告（同题不同截止）', targetDomain: 'tasks_hygiene',
      inject: (ws, clean) => ({
        fixture: {
          ...clean,
          tasks: [...clean.tasks,
            { id: 'task-r6-a', name: '交季度报告', title: '交季度报告', status: 'succeeded', taskType: 'plan', disposition: null, dueAt: Date.parse('2026-12-17T10:00:00.000Z'), createdAt: '2026-12-14T20:00:00.000Z', ownerId: OWNER },
            { id: 'task-r6-b', name: '交季度报告', title: '交季度报告', status: 'succeeded', taskType: 'plan', disposition: null, dueAt: Date.parse('2026-12-20T10:00:00.000Z'), createdAt: '2026-12-14T20:01:00.000Z', ownerId: OWNER },
          ],
          briefs: { ...clean.briefs, evening: '今天完成 0 件，还有 3 件未处理。', counts: { ...clean.briefs.counts, pendingTasks: 3 } },
        }, router: 'clean',
      }),
      check: (rep) => {
        const dup = pickViol(rep, 'tasks_hygiene', ['duplicate_task_group']).filter((x) => /交季度报告/.test(x.title));
        const con = pickViol(rep, 'tasks_hygiene', ['conflict_due_group']).filter((x) => /交季度报告/.test(x.title));
        return { ok: dup.length === 1 && con.length === 1 && dup[0].evidence.taskIds.includes('task-r6-a') && dup[0].evidence.taskIds.includes('task-r6-b'), matched: { duplicate: dup.length, conflict: con.length }, detail: '同题重复组 + 不同 dueAt 冲突组（交季度报告）均检出' };
      },
      restore: (ws) => restoreRouter(ws),
    },
    {
      id: 'R7', name: 'feed 非 AI prompt 被忽略 + 假标签「按你的指示筛」', targetDomain: 'feed_truth',
      inject: (ws, clean) => ({
        fixture: {
          ...clean,
          publicFiles: { 'public/js/tomorrow-chat.js': '/* injected old label */ var menu = { icon: "📰", name: "动态", desc: "按你的指示筛的资讯" }; var toast = "版块说明已保存，下次按新指示筛";\n' },
        }, router: 'clean',
      }),
      check: (rep) => {
        const vs = pickViol(rep, 'feed_truth', ['feed_label_overclaim']);
        const probe = rep.domains.feed_truth.stats.probe || {};
        return { ok: vs.length >= 1 && probe.ok === true && probe.promptFiltered === false && probe.nonStock.length >= 1, matched: { labelViolations: vs.length, probe: { promptFiltered: probe.promptFiltered, posts: probe.posts, nonStock: probe.nonStock } }, detail: 'stub-fetch 探针（prompt=股票）返回非股票条目 → 旧 aiWanted 二值过滤；标签 overclaim 命中' };
      },
      restore: (ws) => restoreRouter(ws),
    },
    {
      id: 'R8', name: 'data-source 假 active（device/mcp 无 probe/计数）', targetDomain: 'source_truth',
      inject: (ws, clean) => ({
        fixture: {
          ...clean,
          sources: [
            ...clean.sources.map((s) => (s.id === 'device' ? { ...s, kind: 'h5', status: 'active', note: '', itemCount: 0, lastCollectedAt: null } : s)),
            { id: 'mcp', name: 'MCP', kind: 'h5', status: 'active', capabilities: ['read'], note: 'H5 走 HTTP MCP；本地进程 MCP 为原生能力', itemCount: 0, lastCollectedAt: null },
          ],
        }, router: 'clean',
      }),
      // collectStatus 同步声明 4 active 以免仅报 summary mismatch
      check: (rep) => {
        const vs = pickViol(rep, 'source_truth', ['active_without_evidence']);
        const ids = vs.map((v) => v.evidence && v.evidence.sourceId);
        return { ok: vs.length === 2 && ids.includes('device') && ids.includes('mcp'), matched: { ids, violations: vs.length }, detail: 'device + mcp active 但 itemCount=0/lastCollectedAt=null → 假 active' };
      },
      restore: (ws) => restoreRouter(ws),
    },
    {
      id: 'R9', name: '动态句「把今天的安排做成可视化页」非法路由到 task / 无来源', targetDomain: 'routes',
      inject: (ws, clean) => {
        setRouter(ws, ws.buggyRoutes);
        return { fixture: { ...clean }, router: 'buggyRoutes (visual/organize/retro → tasks.create)' };
      },
      check: (rep) => {
        const illegal = pickViol(rep, 'routes', ['illegal_route']).filter((x) => /把今天的安排做成可视化页/.test(x.title || x.text || ''));
        return { ok: illegal.length === 1, matched: { illegal: illegal.map((x) => x.title), why: illegal[0]?.message }, detail: '旧路由 bug 注入后，可视化动态句 routeIntent=task/tasks.create → illegal_route' };
      },
      restore: (ws) => restoreRouter(ws),
      extra: {
        name: 'R9b 动态句无 sourceRefs（无数据仍推句）',
        async run(ws, clean) {
          const fixturePath = path.join(ws.work, 'fixture-r9b.json');
          const fx = { ...clean, suggestions: [{ id: 'sug-r9b', text: '整理今天的安排', sourceRefs: [] }, { id: 'sug-r9b-2', text: '把今天的安排做成可视化页', sourceRefs: ['task-does-not-exist'] }] };
          writeFile(fixturePath, JSON.stringify(fx, null, 2));
          restoreRouter(ws);
          const run = runAudit(ws, fixturePath, 'r9b-before');
          const rep = run.report;
          const miss = pickViol(rep, 'routes', ['suggestion_missing_source_refs']);
          const dang = pickViol(rep, 'routes', ['suggestion_dangling_source_ref']);
          const ok = rep && rep.gate === 'fail' && miss.length >= 1 && dang.length >= 1;
          restoreRouter(ws);
          return { ok, matched: { missingRefs: miss.length, danglingRefs: dang.length } };
        },
      },
    },
  ];
}

async function main() {
  const args = parseArgs();
  const outPath = args.out ? path.resolve(args.out) : path.join(WORKTREE, 'red-proofs.json');
  const keep = !!args.keep;
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'today-align-red-'));
  const ws = prepareWorkspace(rootDir);
  const cleanFixturePath = path.join(ws.work, 'clean-fixture.json');
  const results = [];
  const log = (s) => { if (!args.quiet) console.error(s); };

  try {
    // 0) clean baseline must be all green
    const base = runAudit(ws, cleanFixturePath, 'clean-baseline');
    const cleanBaseSummary = summarizeRun(base);
    const cleanOk = !!base.report && base.report.gate === 'pass' && base.report.totals.violations === 0 && base.report.totals.domains === 10;
    log(`clean baseline: gate=${base.report?.gate} score=${base.report?.score} violations=${base.report?.totals?.violations} ${cleanOk ? 'OK' : 'FAILED'}`);
    if (!cleanOk && base.report) log(JSON.stringify(cleanBaseSummary.domainViolations, null, 1));

    for (const def of proofDefs()) {
      const beforePath = path.join(ws.work, `fixture-${def.id}.json`);
      const inj = def.inject(ws, ws.cleanFixture);
      writeFile(beforePath, JSON.stringify(inj.fixture, null, 2));
      const before = runAudit(ws, beforePath, `${def.id}-before`);
      const chkBefore = before.report ? def.check(before.report) : { ok: false, matched: null };
      const beforeOk = !!before.report && before.report.gate === 'fail' && before.status === 1 && chkBefore.ok;
      // restore clean state (router + clean fixture)
      def.restore(ws);
      const routerRestored = snapshotRouter(ws) === ws.cleanRouter;
      const after = runAudit(ws, cleanFixturePath, `${def.id}-after`);
      const afterOk = !!after.report && after.report.gate === 'pass' && after.status === 0 && after.report.totals.violations === 0;
      const pass = !!(beforeOk && afterOk && routerRestored);
      results.push({
        id: def.id, name: def.name, targetDomain: def.targetDomain, pass,
        assertions: { beforeGateFailAndTargetViolations: beforeOk, afterGatePassAllZero: afterOk, routerRestored },
        injection: { routeMutation: inj.router || null, note: inj.note || null },
        check: chkBefore,
        before: summarizeRun(before), after: { gate: after.report?.gate, score: after.report?.score, violations: after.report?.totals?.violations, exitCode: after.status },
      });
      log(`${def.id} ${def.name}: before=${beforeOk ? 'RED✓' : 'FAIL'} (${chkBefore.matched ? JSON.stringify(chkBefore.matched).slice(0, 140) : 'no match'}) after=${afterOk ? 'GREEN✓' : 'FAIL'} ${pass ? 'PASS' : 'FAILED'}`);
      if (!pass && before.report && !chkBefore.ok) log('  before domain violations: ' + JSON.stringify(summarizeRun(before).domainViolations[def.targetDomain]?.slice(0, 3)));
      if (!afterOk && after.report) log('  after non-zero: ' + JSON.stringify(summarizeRun(after).domainViolations).slice(0, 400));

      // optional extra variants (R9b)
      if (def.extra && typeof def.extra.run === 'function') {
        const ex = await def.extra.run(ws, ws.cleanFixture);
        def.extraResult = ex;
        results[results.length - 1].extra = { name: def.extra.name, pass: ex.ok, matched: ex.matched };
        log(`  ${def.id}b ${def.extra.name}: ${ex.ok ? 'RED✓' : 'FAILED'} ${ex.matched ? JSON.stringify(ex.matched) : ''}`);
        if (!ex.ok) results[results.length - 1].pass = false;
      }
    }

    // final clean verification
    restoreRouter(ws);
    const finalRun = runAudit(ws, cleanFixturePath, 'final-clean');
    const finalOk = !!finalRun.report && finalRun.report.gate === 'pass' && finalRun.report.totals.violations === 0;

    // real before snapshot sanity (optional; data-only; red proof is about rule validity)
    let realBaseline = { available: false, note: 'before snapshot not found; skipped' };
    const beforeData = args['before-data'] || 'D:/r3tmp/run7/a1-before-data';
    if (fs.existsSync(path.join(beforeData, 'app.sqlite'))) {
      const out = path.join(ws.work, 'real-before.json');
      const r = spawnSync(process.execPath, [AUDIT, '--owner', 'beta05', '--data', beforeData, '--json', out, '--quiet'], { encoding: 'utf8', env: { ...process.env, NODE_NO_WARNINGS: '1' }, timeout: 180000 });
      try {
        const rb = JSON.parse(readFile(out));
        realBaseline = {
          available: true, dataDir: beforeData, gate: rb.gate, score: rb.score,
          domainsWithViolations: Object.fromEntries(Object.entries(rb.domains).filter(([, v]) => v.total > 0).map(([k, v]) => [k, v.total])),
          exitCode: r.status,
          note: 'data-only（无 --base）时 brief/insights 的 live 读口不完整；完整 before 见 docs/evidence/.../a1/before.json（hybrid）',
        };
      } catch { realBaseline = { available: false, note: 'real before audit failed: ' + (r.stderr || '').slice(0, 200) }; }
    }

    const allPass = results.every((r) => r.pass) && cleanOk && finalOk;
    const out = {
      schemaVersion: 'today-align-red-proofs-v1',
      generatedAt: new Date().toISOString(),
      suite: 'today-align-red-proofs-v1',
      fixedNow: FIXED_NOW, businessDate: BDATE,
      isolation: {
        mode: 'isolated temp root (copied 3 modules) + synthetic clean fixture; no worktree product files modified',
        tempRootKept: keep ? rootDir : null,
        cleanRoot: keep ? ws.cleanRoot : '(temp removed)',
        cleanFixture: 'synthetic minimal compliant store (1 task / 1 fact / 1 clean artifact / 1 clean insight / honest sources)',
        note: '真实 spawn audit.mjs 子进程；R1/R9 通过替换 temp root 的 intentRouter.js 注入旧 bug；R2/R7 通过 publicFiles overlay 注入；其余通过 fixture store 注入。',
      },
      cleanBaseline: { gate: base.report?.gate, score: base.report?.score, violations: base.report?.totals?.violations, exitCode: base.status, domains: cleanBaseSummary.domains },
      proofs: results,
      summary: {
        total: results.length,
        passed: results.filter((r) => r.pass).length,
        allBeforeRed: results.every((r) => r.assertions.beforeGateFailAndTargetViolations),
        allAfterGreen: results.every((r) => r.assertions.afterGatePassAllZero),
        cleanBaselineGreen: cleanOk, finalCleanGreen: finalOk,
        finalClean: { gate: finalRun.report?.gate, score: finalRun.report?.score, violations: finalRun.report?.totals?.violations, exitCode: finalRun.status },
        realBaseline,
        pass: allPass,
      },
    };
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(out, null, 2) + '\n');
    log(`red-proofs: ${out.summary.passed}/${out.summary.total} passed · cleanBaseline=${cleanOk} finalClean=${finalOk} → ${outPath}`);
    if (!args.quiet) console.log(JSON.stringify({ pass: allPass, passed: out.summary.passed, total: out.summary.total, out: outPath, realBaseline: realBaseline.available ? { gate: realBaseline.gate, score: realBaseline.score, domainsWithViolations: realBaseline.domainsWithViolations } : null }, null, 2));
    process.exit(allPass ? 0 : 1);
  } finally {
    if (!keep) { try { fs.rmSync(rootDir, { recursive: true, force: true }); } catch { /* ignore */ } }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((e) => { console.error('red-proofs failed:', (e && e.stack) || e); process.exit(1); });
}
