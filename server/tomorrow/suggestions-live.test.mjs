// suggestions-live.test.mjs —— A4 动态灵感 /「此刻可做」：纯函数单测 + 真路由（in-process）集成测试。
// 覆盖（对齐 task-15 / P1-B 验收）：
//   1. 空账号诚实起步（3–5 条 starter、appropriate、无 sourceRefs、无「可视化页」/旧 6 句、不假装个性化）
//   2. 有真实任务/日程/记忆/待确认/材料/项目/最近对话 → 建议带真实 sourceRefs、reason；逐条实跑 composerRoute/routeIntent 合法
//   3. 同数据稳定（items/version 稳定）；注入新数据 / 删除数据 → version 与建议变
//   4. 过滤 question/greeting/meta/test/system/敏感/禁忌；有数据但今天无事 → 不出「今天的安排可视化页」
//   5. 冷却/换一批：exclude 不重复、refresh=1 窗口后移、候选不足回卷仍 3–5 条、seed 确定性、nextExclude 累计
//   6. 不依赖静态 6 句（响应不出现旧句；public 仅保留 PROMPTS 作 allowlist/路由回归，渲染路径不读）
//   7. 真路由集成：demo 会话 owner 隔离（他人任务/日程/记忆/待确认/材料/项目不泄露）、GET 200/401、Cache-Control、参数夹紧
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a4-suggestions-'));
const storeDir = path.join(dir, 'store');
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = storeDir;
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_EXTRACT_PATH = path.join(storeDir, 'extract-pending.json');
process.env.TOMORROW_CALENDAR_PATH = path.join(storeDir, 'calendar.json');
process.env.TOMORROW_WORK_ARTIFACTS_PATH = path.join(storeDir, 'work-artifacts.json');
process.env.TOMORROW_CONVOS_PATH = path.join(storeDir, 'convos.json');
process.env.TOMORROW_SCENE_PATH = path.join(dir, 'scene-state.json');
process.env.P5_SESSION_SECRET = 'a4-suggestions-test-secret';
process.env.TOMORROW_DEMO_SESSION = '1';
process.env.TOMORROW_TASK_BOARD = '1';
process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = '0';
process.env.TOMORROW_AUTHN_ENABLED = '0';
process.env.SCHEDULER_ENABLED = '0';
delete process.env.TOMORROW_DEMO_ACTOR;
delete process.env.TOMORROW_BUSINESS_TZ;
fs.mkdirSync(storeDir, { recursive: true });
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

const S = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'application', 'suggestions.js')).href);
const auth = await import(pathToFileURL(path.join(ROOT, 'server', 'p5', 'auth.js')).href);
const store = await import(pathToFileURL(path.join(ROOT, 'server', 'store', 'index.js')).href);
const memory = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'memory.js')).href);
const calendarApp = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'application', 'calendar.js')).href);
const projectsApp = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'application', 'projects.js')).href);
const taskBoardApp = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'application', 'taskBoard.js')).href);
const router = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'intentRouter.js')).href);
const route = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'suggestions', 'route.js')).href);

const ACTOR = 'demo-operator';
const TOKEN = auth.issueSession(ACTOR);
const mk = (url, { token = TOKEN } = {}) => new Request('http://local' + url, { method: 'GET', headers: token ? { 'x-p5-session': token } : {} });
const call = async (res) => ({ status: res.status, headers: res.headers, body: await res.json().catch(() => null) });
const get = async (query = '', opts = {}) => call(await route.GET(mk('/api/tomorrow/suggestions' + query, opts)));

const NOW = Date.parse('2026-12-15T02:00:00Z'); // 2026-12-15 10:00 Asia/Shanghai
const at = (iso) => Date.parse(iso);
const LEGACY = ['帮我记一件事', '整理今天的安排', '把这周复盘一下', '给这件事列个待办计划', '生成一份提案文档', '把今天的安排做成可视化页'];
const EXPECTED_INTENT = { organize: 'chat', chat: 'chat', starter: 'chat', document: 'document', visual: 'document' };

test.after(() => {
  try { globalThis.__todaySqlite?.close?.(); } catch { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

// ———————————————————————— 夹具（纯函数） ————————————————————————
function richSignals() {
  const tasks = [
    { id: 't-today', title: '交季度报告', status: 'queued', taskType: 'plan', dueAt: at('2026-12-15T12:00:00+08:00'), createdAt: '2026-12-10T00:00:00Z' },
    { id: 't-soon', title: '准备季度汇报材料', status: 'queued', taskType: 'plan', dueAt: at('2026-12-19T10:00:00+08:00'), createdAt: '2026-12-11T00:00:00Z' },
    { id: 't-overdue', title: '交房租', status: 'queued', taskType: 'plan', dueAt: at('2026-12-13T10:00:00+08:00'), createdAt: '2026-12-08T00:00:00Z' },
    { id: 't-undated', title: '给客户回电话', status: 'queued', taskType: 'plan', dueAt: null, createdAt: '2026-12-12T00:00:00Z' },
    { id: 't-proj', title: '整理照护记录', status: 'queued', taskType: 'plan', dueAt: null, createdAt: '2026-12-09T00:00:00Z', projectId: 'p-care' },
    { id: 't-test', title: '回归测试·交材料', status: 'queued', taskType: 'plan', dueAt: at('2026-12-15T12:00:00+08:00'), createdAt: '2026-12-10T00:00:00Z' },
    { id: 't-done', title: '已经做完的事', status: 'done', disposition: 'done', dueAt: at('2026-12-15T12:00:00+08:00') },
  ];
  const events = [
    { id: 'e-today', title: '产品评审会', startAt: '2026-12-15T14:00:00+08:00', allDay: false },
    { id: 'e-soon', title: '客户方案评审会', startAt: '2026-12-18T10:00:00+08:00', allDay: false },
    { id: 'e-test', title: '验收用日程·可删除', startAt: '2026-12-15T15:00:00+08:00', allDay: false },
  ];
  const facts = [
    { factId: 'f-ok1', text: '用户养的柯基犬豆包很粘人。', type: 'fact', scope: 'global', subject: 'self', certainty: 'confirmed', sensitivity: 'normal', updatedAt: '2026-12-14T08:00:00Z' },
    { factId: 'f-ok2', text: '用户下周要进行产品评审，需要把准备工作拆成待办步骤', type: 'goal', scope: 'global', subject: 'self', certainty: 'stated', sensitivity: 'normal', updatedAt: '2026-12-14T07:00:00Z' },
    { factId: 'f-ok3', text: '给任务「带豆包去洗澡」做一份照护清单', type: 'fact', scope: 'global', subject: 'self', certainty: 'stated', sensitivity: 'normal', updatedAt: '2026-12-14T06:00:00Z' },
    { factId: 'f-question', text: '我明天要做什么？', type: 'fact', scope: 'global', subject: 'self', certainty: 'stated', sensitivity: 'normal', updatedAt: '2026-12-14T09:00:00Z' },
    { factId: 'f-greeting', text: '你好呀', type: 'fact', scope: 'global', subject: 'self', certainty: 'stated', sensitivity: 'normal', updatedAt: '2026-12-14T09:00:00Z' },
    { factId: 'f-test', text: 'GA26测试，我每周四晚上打羽毛球', type: 'fact', scope: 'global', subject: 'self', certainty: 'stated', sensitivity: 'normal', updatedAt: '2026-12-14T09:00:00Z' },
    { factId: 'f-meta', text: '用户要求抓取官网信息时不要沿用之前记录的结果', type: 'fact', scope: 'global', subject: 'self', certainty: 'stated', sensitivity: 'normal', updatedAt: '2026-12-14T09:00:00Z' },
    { factId: 'f-system', text: '我替你办成了：任务《睡觉提醒》已经完成', type: 'fact', scope: 'global', subject: 'agent', certainty: 'confirmed', sensitivity: 'normal', updatedAt: '2026-12-14T09:00:00Z' },
    { factId: 'f-health', text: '用户对花生严重过敏', type: 'fact', scope: 'global', subject: 'self', certainty: 'stated', sensitivity: 'health', updatedAt: '2026-12-14T09:00:00Z' },
    { factId: 'f-identity', text: '我的车牌是沪K88888', type: 'fact', scope: 'global', subject: 'self', certainty: 'stated', sensitivity: 'identity', updatedAt: '2026-12-14T09:00:00Z' },
    { factId: 'f-taboo', text: '别再提年会的事了', type: 'taboo', scope: 'global', subject: 'self', certainty: 'stated', sensitivity: 'normal', updatedAt: '2026-12-14T09:00:00Z' },
    { factId: 'f-secret', text: '一个关键密码：橙色瀑布 40', type: 'fact', scope: 'global', subject: 'self', certainty: 'stated', sensitivity: 'normal', updatedAt: '2026-12-14T09:00:00Z' },
  ];
  const pending = [
    { id: 'p-1', text: '周末想带豆包去公园', at: '2026-12-14T10:00:00Z' },
    { id: 'p-test', text: '验收任务测试候选', at: '2026-12-14T10:00:00Z' },
  ];
  const artifacts = [
    { hash: 'art-1', kind: 'document', template: 'proposal', title: '客户提案', createdAt: '2026-12-14T09:00:00Z', gaps: [{ sectionId: 'risks', need: '需要你确认风险' }], sourcesCount: 5 },
    { hash: 'art-2', kind: 'visual', template: 'weekly', title: '照护周报', createdAt: '2026-12-13T09:00:00Z', gaps: [], sourcesCount: 8 },
  ];
  const projects = [{ id: 'p-care', name: '照护计划', status: 'active' }];
  const conversations = [
    { id: 'c-1', title: '客户提案三块：报价/案例/交', updatedAt: 1797000000000 },
    { id: 'c-2', title: 'voice-verify', updatedAt: 1797000001000 },
  ];
  return { owner: 'owner-a', now: NOW, businessDate: '2026-12-15', timezone: 'Asia/Shanghai', openTasks: tasks, todayEvents: [events[0], events[2]], weekEvents: [events[1]], eligibleUserFacts: facts, pendingExtract: pending, pendingHold: [], artifacts, projects, recentTopics: conversations };
}

function collectAll(signalsOrOpts, { limit = 5 } = {}) {
  const all = []; const seen = new Set(); let requests = 0;
  if (signalsOrOpts && signalsOrOpts.__signals) {
    const signals = signalsOrOpts.signals;
    let exclude = '';
    for (let i = 0; i < 15; i += 1) {
      const r = S.suggestionsFromSignals(signals, { now: NOW, limit, exclude, refresh: i > 0 });
      requests += 1;
      for (const it of r.items) if (!seen.has(it.id)) { seen.add(it.id); all.push(it); }
      const next = r.batch.nextExclude.join(',');
      if (!r.batch.hasMore || next === exclude) break;
      exclude = next;
    }
  }
  return { all, requests };
}
const asSignals = (signals) => ({ __signals: true, signals });

// ———————————————————————— 1) 空账号诚实起步 ————————————————————————
test('空账号：3–5 条诚实起步，appropriate，无来源、不假装个性化、不推无依据句、不用旧 6 句', () => {
  const r = S.suggestionsFromSignals({ owner: 'empty-owner', now: NOW, businessDate: '2026-12-15' }, { now: NOW, limit: 4 });
  assert.equal(r.object, 'suggestions');
  assert.equal(r.mode, 'starter');
  assert.equal(r.personalized, false);
  assert.equal(r.starter, true);
  assert.equal(r.appropriate, true);
  assert.equal(r.ownerScoped, true);
  assert.equal(r.timezone, 'Asia/Shanghai');
  assert.equal(r.businessDate, '2026-12-15');
  assert.ok(r.count >= 3 && r.count <= 5, 'count 3–5: ' + r.count);
  assert.equal(r.count, 4);
  for (const it of r.items) {
    assert.equal(it.kind, 'starter');
    assert.equal(it.starter, true);
    assert.equal(it.grounded, false);
    assert.equal(it.personalized, false);
    assert.equal(it.appropriate, true);
    assert.deepEqual(it.sourceRefs, []);
    assert.equal(it.route.composer, 'chat');
    assert.equal(it.route.intent, 'chat');
    assert.equal(S.checkSuggestionRoute(it.text, 'starter').ok, true, it.text);
    assert.ok(!LEGACY.includes(it.text), '不得回退到旧 6 句: ' + it.text);
    assert.ok(!/可视化|页面|今天有|今天的安排/.test(it.text), '空账号不得出现无依据的今天/可视化句: ' + it.text);
  }
  assert.ok(r.items.some((i) => i.text.includes('先记')));
  assert.ok(r.items.some((i) => i.text.includes('提醒')));
  assert.ok(r.items.some((i) => i.text.includes('我还能做什么')));
  assert.deepEqual(S.validateSourceRefs(r.items, { tasks: [], events: [], facts: [], pending: [], artifacts: [], projects: [], conversations: [] }), []);
});

test('有真实数据但今天无到期任务/日程：不出「今天的安排做成可视化页」，也不说「今天有…」', () => {
  const signals = {
    owner: 'owner-b', now: NOW, businessDate: '2026-12-15',
    // 审计 F7：时间线只给需要准备的事；「带豆包去洗澡」这类日常小事不套（见下方断言）。
    openTasks: [
      { id: 't-future', title: '提交季度报告', status: 'queued', taskType: 'plan', dueAt: at('2026-12-19T10:00:00+08:00') },
      { id: 't-chore', title: '带豆包去洗澡', status: 'queued', taskType: 'plan', dueAt: at('2026-12-18T10:00:00+08:00') },
    ],
    eligibleUserFacts: [{ factId: 'f-1', text: '用户养的柯基犬豆包很粘人。', type: 'fact', scope: 'global', subject: 'self', certainty: 'confirmed', sensitivity: 'normal' }],
    todayEvents: [], weekEvents: [], pendingExtract: [], artifacts: [], projects: [], recentTopics: [],
  };
  const r = S.suggestionsFromSignals(signals, { now: NOW, limit: 5 });
  assert.ok(!r.items.some((i) => /可视化|可视化页|把今天的/.test(i.text)), '无今天安排不得出可视化页: ' + JSON.stringify(r.items.map((i) => i.text)));
  assert.ok(!r.items.some((i) => /^今天有|今天到期/.test(i.text)));
  const timeline = r.items.find((i) => i.kind === 'task' && /提交季度报告/.test(i.text));
  assert.ok(timeline, '应出真实到期任务的时间线: ' + JSON.stringify(r.items.map((i) => i.text)));
  assert.ok(!r.items.some((i) => /带豆包去洗澡/.test(i.text)), '日常小事不套准备时间线: ' + JSON.stringify(r.items.map((i) => i.text)));
  assert.match(timeline.text, /还有 4 天/);
  assert.equal(timeline.action, 'visual');
  assert.equal(timeline.route.composer, 'chat');
  assert.equal(timeline.route.intent, 'document');
  assert.equal(timeline.route.formatHint, 'page');
  assert.deepEqual(timeline.sourceRefs.map((x) => x.id), ['t-future']);
});

// ———————————————————————— 2) 真数据：sourceRefs 真、reason、路由合法、过滤 ————————————————————————
test('有真实任务/日程/记忆/待确认/材料/项目/对话：每条被选中的建议带真实 sourceRefs + reason 且路由合法', () => {
  const signals = richSignals();
  const r = S.suggestionsFromSignals(signals, { now: NOW, limit: 5 });
  assert.ok(r.count >= 3 && r.count <= 5);
  assert.equal(r.mode, 'live');
  assert.equal(r.personalized, true);
  assert.equal(r.appropriate, true);
  assert.ok(r.signals.tasks >= 4 && r.signals.todayEvents >= 1);
  const pools = {
    tasks: [{ id: 't-today' }, { id: 't-soon' }, { id: 't-overdue' }, { id: 't-undated' }, { id: 't-proj' }],
    events: [{ id: 'e-today' }, { id: 'e-soon' }],
    facts: [{ _id: 'f-ok1' }, { _id: 'f-ok2' }, { _id: 'f-ok3' }],
    pending: [{ id: 'p-1' }], artifacts: [{ id: 'art-1' }, { id: 'art-2' }],
    projects: [{ id: 'p-care' }], conversations: [{ id: 'c-1' }],
  };
  assert.deepEqual(S.validateSourceRefs(r.items, pools), []);
  for (const it of r.items) {
    assert.ok(it.reason && it.reason.length > 0);
    assert.equal(it.appropriate, true);
    assert.equal(it.grounded, true);
    assert.equal(it.personalized, true);
    assert.ok(it.sourceRefs.length > 0);
    assert.equal(it.route.composer, 'chat', '所有建议都不得落 plan: ' + it.text);
    assert.equal(it.route.intent, EXPECTED_INTENT[it.action], 'intent 与 action 不匹配: ' + it.text);
    assert.equal(S.checkSuggestionRoute(it.text, it.action).ok, true, it.text);
    assert.equal(router.composerRoute(it.text).route, 'chat', it.text);
    const routed = router.routeIntent(it.text);
    assert.equal(routed.decision, 'route', it.text);
    assert.ok(routed.intent === 'chat' || routed.intent === 'document', it.text);
    assert.ok(!LEGACY.includes(it.text));
    assert.ok(!/替我办成了|GA26|测试员|验收|虚构事实|密码|过敏|别再提/.test(it.text), 'chip 不得出现测试/系统/敏感原文: ' + it.text);
  }
  // 今天确有到期任务+日程 → 出整理与可视化（都带真实 refs）
  const organize = r.items.find((i) => i.action === 'organize');
  const visual = r.items.find((i) => i.action === 'visual');
  assert.ok(organize, '今天有到期任务+日程应出「整理今天的…」');
  assert.match(organize.text, /^帮我整理今天的 1 件事和 1 个日程$/);
  assert.ok(visual, '今天确有安排才出可视化页');
  assert.equal(visual.text, '把今天的 2 项安排做成可视化页');
  assert.deepEqual(visual.sourceRefs.map((x) => x.type + ':' + x.id).sort(), ['event:e-today', 'task:t-today']);
  // 待确认（只含合格候选，过滤测试候选；不泄露原文）
  const pending = r.items.find((i) => i.kind === 'pending');
  assert.ok(pending, '有 pending 应出过一下');
  assert.match(pending.text, /有 1 条待确认的记忆/);
  assert.deepEqual(pending.sourceRefs.map((x) => x.id), ['p-1']);
  assert.ok(!JSON.stringify(r.items).includes('周末想带豆包去公园'), 'pending 原文不进 chip/refs label');
  // 测试/收起的任务/日程不得作为来源出现
  const allRefIds = new Set(); for (const it of r.items) for (const ref of it.sourceRefs) allRefIds.add(ref.id);
  for (const bad of ['t-test', 't-done', 'e-test', 'f-question', 'f-greeting', 'f-test', 'f-meta', 'f-system', 'f-health', 'f-identity', 'f-taboo', 'f-secret', 'p-test', 'c-2']) {
    assert.ok(!allRefIds.has(bad), '不应引用不合格对象 ' + bad);
  }
});

test('所有候选（换完所有批次）：覆盖任务时间线/过期任务/拆步骤/日程准备/记忆/材料，项目/对话模板被价值门挡下，且无任何非法路由', () => {
  const { all } = collectAll(asSignals(richSignals()), { limit: 5 });
  const kinds = new Set(all.map((i) => i.kind));
  for (const k of ['today', 'task', 'event', 'pending', 'memory', 'artifact']) assert.ok(kinds.has(k), '候选应覆盖 ' + k + '，实际: ' + [...kinds].join(','));
  // 2026-12-17 价值门（任务卡 20261217-01 §4）：「围绕项目/对话列下一步清单」是模板凑数，不再出现。
  assert.ok(!kinds.has('conversation'), '价值门应挡下对话模板，实际: ' + [...kinds].join(','));
  assert.ok(!all.some((i) => i.kind === 'project' && /下一步清单/.test(i.text)), '价值门应挡下项目「下一步清单」模板');
  // 有未完成任务的项目仍出「进展报告」（有依据的模板不受价值门影响），来源仍指向该项目。
  const project = all.find((i) => i.kind === 'project');
  assert.ok(project && /^给「.+」项目出一份进展报告$/.test(project.text), project && project.text);
  assert.ok(project.sourceRefs.some((r) => r.type === 'project' && r.id === 'p-care'));
  // 审计 T1：价值门只挡掉项目/对话「下一步清单」两类，下限恢复（当前样本 15 条，其中真实数据 11 条）。
  assert.ok(all.length >= 10 && all.length <= 20, '候选数: ' + all.length);
  assert.ok(all.filter((i) => i.kind !== 'starter').length >= 8, '真实数据候选: ' + all.filter((i) => i.kind !== 'starter').length);
  const memory = all.find((i) => i.kind === 'memory');
  assert.ok(memory && /^围绕「.+」，帮我列个下一步清单$/.test(memory.text), memory && memory.text);
  assert.equal(memory.sourceRefs[0].type, 'memory');
  assert.ok(['f-ok1', 'f-ok2', 'f-ok3'].includes(memory.sourceRefs[0].id));
  assert.ok(!memory.text.includes('用户养的柯基犬豆包很粘人'), '不得把记忆全文塞进 chip');
  const event = all.find((i) => i.kind === 'event');
  assert.ok(event && event.sourceRefs[0].id === 'e-soon');
  assert.equal(event.action, 'document');
  const artifact = all.find((i) => i.kind === 'artifact');
  assert.ok(artifact && /^《.+》还有 1 处缺口，帮我列个补充清单$/.test(artifact.text), artifact && artifact.text);
  // 记忆模板只剩「目标类」记忆（f-ok2）；宠物等普通事实不拿来凑「下一步清单」。
  assert.equal(memory.sourceRefs[0].id, 'f-ok2');
  assert.ok(!all.some((i) => i.sourceRefs.some((r) => r.type === 'memory' && r.id === 'f-ok1')), '普通事实不进下一步清单');
  const overdue = all.find((i) => i.kind === 'task' && i.action === 'chat' && /过期/.test(i.text));
  assert.ok(overdue && overdue.sourceRefs[0].id === 't-overdue');
  const breakdown = all.find((i) => i.kind === 'task' && i.action === 'chat' && /拆成待办步骤/.test(i.text));
  assert.ok(breakdown, '无截止任务应出拆步骤');
  const timeline = all.find((i) => i.kind === 'task' && i.action === 'visual' && /准备季度汇报材料/.test(i.text));
  assert.ok(timeline);
  const pools = { tasks: [{ id: 't-today' }, { id: 't-soon' }, { id: 't-overdue' }, { id: 't-undated' }, { id: 't-proj' }], events: [{ id: 'e-today' }, { id: 'e-soon' }], facts: [{ _id: 'f-ok1' }, { _id: 'f-ok2' }, { _id: 'f-ok3' }], pending: [{ id: 'p-1' }], artifacts: [{ id: 'art-1' }, { id: 'art-2' }], projects: [{ id: 'p-care' }], conversations: [{ id: 'c-1' }] };
  assert.deepEqual(S.validateSourceRefs(all, pools), []);
  for (const it of all) {
    assert.equal(S.checkSuggestionRoute(it.text, it.action).ok, true, it.text);
    assert.notEqual(router.composerRoute(it.text).route, 'plan', it.text);
  }
});

test('路由底线：旧 6 句只作回归仍合法；真任务/提醒仍走 plan；草案体/错 action 被校验拒绝', () => {
  const legacyActions = { '帮我记一件事': 'chat', '整理今天的安排': 'organize', '把这周复盘一下': 'organize', '给这件事列个待办计划': 'chat', '生成一份提案文档': 'document', '把今天的安排做成可视化页': 'visual' };
  for (const p of LEGACY) {
    const routed = router.composerRoute(p);
    assert.equal(routed.route, 'chat', '旧句不得落 plan: ' + p);
    const ok = S.checkSuggestionRoute(p, legacyActions[p]);
    assert.equal(ok.ok, true, p + ' → ' + JSON.stringify(ok.issues));
  }
  // 真正的提醒/任务仍 plan（本服务不生成，但路由器没被破坏）
  const reminder = '明天下午3点提醒我交方案';
  assert.equal(router.composerRoute(reminder).route, 'plan');
  assert.ok(['task', 'event'].includes(router.routeIntent(reminder).intent), '真提醒/任务仍走 plan 系（task/event）');
  assert.equal(S.checkSuggestionRoute(reminder, 'visual').ok, false);
  assert.equal(S.checkSuggestionRoute(reminder, 'chat').ok, false);
  // 草案体、错配 action、落 ask 的问句都判非法
  assert.equal(S.checkSuggestionRoute('确认，建成任务：整理今天的安排', 'organize').ok, false);
  assert.equal(S.checkSuggestionRoute('把今天的安排做成可视化页', 'chat').ok, false);
  assert.equal(S.checkSuggestionRoute('明天要做什么？', 'chat').ok, true);
  assert.equal(S.checkSuggestionRoute('明天开会', 'organize').ok, false, '真任务句不能标成 organize');
  assert.equal(S.checkSuggestionRoute('', 'chat').ok, false);
  // 与 A1 audit judgeRoute 同口径的类别硬闸：真实标题带「复盘」/organizer 词时，document 句须丢弃；真任务词丢弃。
  assert.equal(S.checkSuggestionRoute('给「周复盘会」准备一份会前清单', 'document').ok, false, '复盘类→必须 chat，document 句丢弃');
  assert.equal(S.checkSuggestionRoute('围绕「月末复盘」，帮我列个下一步清单', 'document').ok, false);
  assert.equal(S.checkSuggestionRoute('把「复盘」拆成待办步骤', 'chat').ok, true, '复盘问句走 chat 合法');
  assert.equal(S.checkSuggestionRoute('给「整理任务清单」准备一份会前清单', 'document').ok, false, 'organizer 类→必须 chat，document 句丢弃');
  assert.equal(S.checkSuggestionRoute('有 1 条待办提醒，帮我看看', 'chat').ok, false, '真任务/提醒词句不生成');
});

test('事实过滤：question/greeting/meta/test/system/敏感/禁忌/非 normal 敏感度/agent 全部丢弃', () => {
  const signals = richSignals();
  const r = S.suggestionsFromSignals(signals, { now: NOW, limit: 5 });
  assert.ok(r.signals.eligibleFacts >= 2 && r.signals.eligibleFacts <= 3, '仅 2–3 条合格事实: ' + r.signals.eligibleFacts);
  assert.ok(r.dropped.byFilter >= 8, '应报告被过滤事实数: ' + r.dropped.byFilter);
  for (const f of signals.eligibleUserFacts) {
    const ok = S.isEligibleFact(f);
    if (['f-ok1', 'f-ok2', 'f-ok3'].includes(f.factId)) assert.equal(ok, true, f.factId);
    else assert.equal(ok, false, '应过滤 ' + f.factId + ' :: ' + f.text);
  }
  assert.equal(S.deriveTopic({ text: '用户下周要进行产品评审，需要把准备工作拆成待办步骤' }), '产品评审');
  assert.equal(S.deriveTopic({ text: '给任务「带豆包去洗澡」做一份照护清单' }), '带豆包去洗澡');
  assert.equal(S.deriveTopic({ text: '我明天要做什么？' }), '');
});

// ———————————————————————— 3) 同数据稳定 / 数据变→建议变 ————————————————————————
test('同数据稳定：两次调用 items/version 完全一致；候选 id 同一业务日稳定、随业务日变化', () => {
  const signals = richSignals();
  const a = S.suggestionsFromSignals(signals, { now: NOW, limit: 4 });
  const b = S.suggestionsFromSignals(structuredClone(signals), { now: NOW, limit: 4 });
  assert.deepEqual(a.items, b.items);
  assert.equal(a.version, b.version);
  assert.equal(a.businessDate, b.businessDate);
  // 同一数据、同业务日不同时刻（晚 1 小时）→ 默认前 3 条仍稳定（时间线/今天/待确认不依赖时分）
  const later = S.suggestionsFromSignals(structuredClone(signals), { now: NOW + 3600000, limit: 4 });
  assert.equal(later.version, a.version);
  assert.deepEqual(later.items.map((i) => i.id), a.items.map((i) => i.id));
  // 跨业务日：id/业务日变（建议随「今天」重算）
  const nextDay = S.suggestionsFromSignals(structuredClone(signals), { now: NOW + 24 * 3600000, limit: 4 });
  assert.notEqual(nextDay.businessDate, a.businessDate);
  assert.notEqual(nextDay.version, a.version);
  assert.ok(nextDay.items.every((i) => i.id !== a.items.find((x) => x.id === i.id && x.kind !== 'starter')?.id || i.kind === 'starter'));
});

test('数据变→建议变：注入新到期任务 → version 变、新任务进入建议；删除 pending/材料/事实 → 对应建议消失', () => {
  const base = richSignals();
  const before = S.suggestionsFromSignals(base, { now: NOW, limit: 5 });
  // 注入：明天到期的真实新任务
  const injected = structuredClone(base);
  injected.openTasks.push({ id: 't-new', title: '准备客户提案终稿', status: 'queued', taskType: 'plan', dueAt: at('2026-12-16T10:00:00+08:00'), createdAt: '2026-12-15T00:00:00Z' });
  const afterAdd = S.suggestionsFromSignals(injected, { now: NOW, limit: 5 });
  assert.notEqual(afterAdd.version, before.version);
  assert.notDeepEqual(afterAdd.items.map((i) => i.text), before.items.map((i) => i.text));
  const hit = afterAdd.items.find((i) => i.sourceRefs.some((r) => r.type === 'task' && r.id === 't-new'));
  assert.ok(hit, '新任务应进入建议: ' + JSON.stringify(afterAdd.items.map((i) => i.text)));
  assert.match(hit.text, /准备客户提案终稿/);
  // 删除：去掉 pending / 材料 / 一条事实 → version 变，对应候选不再出现
  const removed = structuredClone(base);
  removed.pendingExtract = [];
  removed.artifacts = [];
  removed.eligibleUserFacts = removed.eligibleUserFacts.filter((f) => f.factId !== 'f-ok1' && f.factId !== 'f-ok3');
  removed.projects = [];
  removed.recentTopics = [];
  const afterDel = S.suggestionsFromSignals(removed, { now: NOW, limit: 5 });
  assert.notEqual(afterDel.version, before.version);
  const { all: leftAll } = collectAll(asSignals(removed), { limit: 5 });
  assert.ok(!leftAll.some((i) => i.kind === 'pending'));
  assert.ok(!leftAll.some((i) => i.kind === 'artifact'));
  assert.ok(!leftAll.some((i) => i.kind === 'project'));
  assert.ok(!leftAll.some((i) => i.kind === 'conversation'));
  assert.ok(!leftAll.some((i) => i.sourceRefs.some((r) => r.id === 'f-ok1' || r.id === 'f-ok3')), '已删除事实不得再被引用');
});

// ———————————————————————— 4) 冷却 / 换一批 / seed / limit ————————————————————————
test('换一批/冷却：exclude 后不重复；refresh=1 窗口后移；候选不足回卷仍 3–5 条；nextExclude 累计；seed 确定性', () => {
  const signals = richSignals();
  const first = S.suggestionsFromSignals(signals, { now: NOW, limit: 5 });
  const firstIds = first.items.map((i) => i.id);
  assert.equal(first.batch.hasMore, true);
  // exclude 首屏 id + refresh=1 → 不重复
  const second = S.suggestionsFromSignals(signals, { now: NOW, limit: 5, exclude: firstIds.join(','), refresh: true });
  assert.equal(second.items.length, 5);
  assert.ok(second.items.every((i) => !firstIds.includes(i.id)), '换一批不应重复已展示 id: ' + JSON.stringify(second.items.map((i) => i.id)));
  assert.equal(second.batch.excludedCount, 5);
  assert.ok(second.batch.nextExclude.length >= firstIds.length + 5);
  for (const id of firstIds) assert.ok(second.batch.nextExclude.includes(id));
  // refresh=1 且无 exclude → 窗口后移（与默认不同，仍 3–5 条）
  const rotated = S.suggestionsFromSignals(signals, { now: NOW, limit: 5, refresh: true });
  assert.equal(rotated.batch.rotatedBy, 5);
  assert.equal(rotated.items.length, 5);
  assert.notDeepEqual(rotated.items.map((i) => i.id), firstIds);
  assert.deepEqual(S.suggestionsFromSignals(signals, { now: NOW, limit: 5, refresh: true }).items.map((i) => i.id), rotated.items.map((i) => i.id), '同一 refresh 请求结果确定');
  // exclude 到所有候选都没了 → 回卷补齐，仍 3–5 条、不重复
  const { all } = collectAll(asSignals(signals), { limit: 5 });
  const everyId = all.map((i) => i.id);
  assert.ok(everyId.length >= 8);
  const wrapped = S.suggestionsFromSignals(signals, { now: NOW, limit: 5, exclude: everyId.join(',') });
  assert.equal(wrapped.items.length, 5);
  assert.equal(new Set(wrapped.items.map((i) => i.id)).size, 5, '回卷后同批仍不得重复');
  assert.equal(wrapped.batch.cooledCount, everyId.length, '所有候选都在冷却里 → 回卷');
  assert.ok(wrapped.items.every((i) => everyId.includes(i.id)));
  // seed：同 seed 同数据稳定；不同 seed 走确定性轮转（至少 seedUsed 标记正确）
  const s1 = S.suggestionsFromSignals(signals, { now: NOW, limit: 5, seed: 'alpha' });
  const s2 = S.suggestionsFromSignals(signals, { now: NOW, limit: 5, seed: 'alpha' });
  assert.deepEqual(s1.items.map((i) => i.id), s2.items.map((i) => i.id));
  assert.equal(s1.batch.seedUsed, true);
  // limit 夹紧 3..5；非法回落 4；exclude 未知 id 无害且计入 excludedCount
  assert.equal(S.suggestionsFromSignals(signals, { now: NOW, limit: 1 }).items.length, 3);
  assert.equal(S.suggestionsFromSignals(signals, { now: NOW, limit: 99 }).items.length, 5);
  assert.equal(S.suggestionsFromSignals(signals, { now: NOW, limit: 'x' }).items.length, 4);
  const unknown = S.suggestionsFromSignals(signals, { now: NOW, limit: 4, exclude: 'sg-not-exist-1,sg-not-exist-2' });
  assert.equal(unknown.batch.excludedCount, 2);
  assert.deepEqual(unknown.items.map((i) => i.id), S.suggestionsFromSignals(signals, { now: NOW, limit: 4 }).items.map((i) => i.id));
  // parseSuggestionQuery 夹紧
  const q = S.parseSuggestionQuery({ get: (k) => ({ limit: '99', surface: 'bogus', refresh: '1', exclude: 'a,b,a', seed: ' s ' }[k] || null) });
  assert.equal(q.limit, 5); assert.equal(q.surface, 'inspiration'); assert.equal(q.refresh, true); assert.deepEqual(q.exclude, ['a', 'b']); assert.equal(q.seed, 's');
});

// ———————————————————————— 5) 无静态 6 句依赖（源码静态检查） ————————————————————————
test('前端灵感不再默认展示写死 6 句：PROMPTS 仅留作 allowlist/回归；默认走 /api/tomorrow/suggestions；失败兜底是通用起步', () => {
  const src = fs.readFileSync(path.join(ROOT, 'public', 'tomorrow-inspiration.js'), 'utf8');
  assert.ok(src.includes('/api/tomorrow/suggestions'), '必须拉动态接口');
  assert.ok(src.includes('__TMN_INSPIRATION_LEGACY_PROMPTS'), '旧 PROMPTS 仅以 legacy allowlist 暴露');
  assert.ok(!/PROMPTS\s*\.\s*(forEach|map|filter|reduce|slice\s*\(\s*\)\s*\.\s*forEach)/.test(src), 'PROMPTS 不得进入渲染/请求路径');
  assert.ok(!/data-tmn-prompt="'\s*\+\s*esc\s*\(\s*p\s*\)/.test(src), '不得再逐条渲染静态 PROMPTS');
  assert.ok(src.includes('没连上你的数据'), '失败需明示非个性化');
  assert.ok(src.includes('不是个性化推荐'), '失败/起步需明示不是个性化推荐');
  assert.ok(src.includes('data-tmn-more'), '需有换一批');
  assert.ok(src.includes('tomorrow:data-changed'), '数据变化事件应触发刷新');
  assert.ok(src.includes('coolAdd(') && src.includes('COOL_KEY'), '点击需有冷却记录');
  assert.ok(src.includes('不自动发送') || src.includes('不提交、不抢发'), '点击只填输入框不自动发');
  // 失败兜底数组：3 条通用起步，与旧 6 句零交集
  const m = /var FALLBACK_STARTERS\s*=\s*\[([^\]]*)\]/.exec(src);
  assert.ok(m, '需有 FALLBACK_STARTERS');
  const fb = [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
  assert.deepEqual(fb, ['先记一件今天想做的事', '设个提醒', '我还能做什么']);
  for (const p of fb) assert.ok(!LEGACY.includes(p), '兜底不得复用旧 6 句: ' + p);
  // 源码中旧 6 句只出现在 PROMPTS 声明里（整文件只出现一次「帮我记一件事」等）
  for (const p of LEGACY) assert.equal(src.split(p).length - 1, 1, '旧句只应出现一次（PROMPTS 声明）: ' + p);
});

test('S2/S3 快捷入口动态化：主聊/旁聊/Today 不再写死 4 句；容器走同一 API（surface=chat|side|today），点击只填输入框不自动发', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'tomorrow.html'), 'utf8');
  const htmlLive = html.replace(/<!--[\s\S]*?-->/g, ''); /* 历史说明注释不算渲染面 */
  assert.ok(htmlLive.includes('id="todayQuick"'));
  assert.ok(htmlLive.includes('data-tmn-quick="today"'), 'Today 快捷应为空动态容器');
  assert.ok(htmlLive.includes('data-tmn-quick="chat"'), '主聊快捷应为空动态容器');
  assert.ok(!/data-today-quick=/.test(htmlLive), 'Today 快捷不得再写死 data-today-quick 按钮');
  assert.ok(!/data-chip="/.test(htmlLive), '主聊快捷不得再写死 data-chip 按钮');
  assert.ok(!/data-vizchip/.test(htmlLive), '主聊快捷不得再写死 data-vizchip 按钮');
  for (const old of ['今天还有什么安排？', '帮我整理今天的任务。', '今天有什么重要的事？', '帮我记一件事。']) {
    assert.ok(!htmlLive.includes(old), 'HTML 不应再硬编码快捷句: ' + old);
  }
  const chat = fs.readFileSync(path.join(ROOT, 'public', 'js', 'tomorrow-chat.js'), 'utf8');
  const m = /function sideStarterHtml\(\)\{([\s\S]*?)\n  \}/.exec(chat);
  assert.ok(m, 'sideStarterHtml 仍应存在');
  assert.ok(m[1].includes('data-tmn-quick="side"'), '旁聊 starter 应输出动态容器');
  assert.ok(!/data-chip="|data-vizchip|帮我回一条消息/.test(m[1]), '旁聊 starter 不得再写死 4 句');
  const insp = fs.readFileSync(path.join(ROOT, 'public', 'tomorrow-inspiration.js'), 'utf8');
  assert.ok(!insp.includes('data-tmn-prompt'), '旧静态属性 data-tmn-prompt 不得残留（allowlist requiresNotLive）');
  assert.ok(insp.includes('data-tmn-quick-text') && insp.includes('quickSurfaceOf') && insp.includes('upgradeQuickContainers'));
  assert.ok(insp.includes("?surface=' + encodeURIComponent(surface)") || insp.includes("?surface="), '快捷应带 surface 参数');
  assert.ok(insp.includes('ENDPOINT') && insp.includes('/api/tomorrow/suggestions'));
  assert.ok(insp.includes('window.goTab'), 'Today 快捷点一下切到对话页');
  assert.ok(!/addUserMsg|botReply/.test(insp), '动态快捷只填输入框，不调用自动发送函数');
  assert.ok(insp.includes("surface === 'today' ? 4 : 3"), 'Today 取 4 条、主/旁聊取 3 条');
});

test('S5 空态起步动态化：v4Quick 不再写死三件套，改走 __tmnQuickFetch(surface=today)；空数据/失败诚实通用起步、点击只填输入框', () => {
  const v4 = fs.readFileSync(path.join(ROOT, 'public', 'tomorrow-v4.js'), 'utf8');
  const insp = fs.readFileSync(path.join(ROOT, 'public', 'tomorrow-inspiration.js'), 'utf8');
  assert.ok(v4.includes("window.__tmnQuickFetch('today', 3)"), 'v4Quick 应复用同一动态建议服务（surface=today, 3 条）');
  assert.ok(!v4.includes("data-q=\"note\""), 'v4Quick 不应再写死「记一件事」按钮');
  assert.ok(!v4.includes('data-q="routine"'), 'v4Quick 不应再写死「设个定时提醒」按钮');
  assert.ok(!v4.includes('设个定时提醒</b>'), 'v4Quick 不应再写死三件套文案');
  assert.ok(v4.includes('data-tmn-v4q-text'), 'v4Quick 应由动态 items 构建按钮');
  assert.ok(v4.includes('不是个性化推荐'), 'v4Quick 失败时须明示不是个性化推荐');
  assert.ok(v4.includes("$('composerInput')") && !/addUserMsg|botReply/.test(v4.slice(v4.indexOf("window.__tmnQuickFetch('today', 3)"))), 'v4Quick 点击只填输入框不自动发');
  assert.ok(insp.includes('window.__tmnQuickFetch = tmnQuickFetch'), 'inspiration 暴露同一动态建议取数 helper 给 v4Quick');
  const helper = insp.slice(insp.indexOf('function tmnQuickFetch('));
  assert.ok(helper.includes("'?surface=' + encodeURIComponent(surf)") && helper.includes('FALLBACK_STARTERS.slice(0, lim)'), 'helper 走同一 API，失败返回通用起步');
});

test('S7 输入框 placeholder 动态化：主输入框不再写死「发消息给 Tomorrow」，改为当前 top 动态建议/通用占位；语音状态不被覆盖', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public', 'tomorrow.html'), 'utf8');
  const chat = fs.readFileSync(path.join(ROOT, 'public', 'js', 'tomorrow-chat.js'), 'utf8');
  const insp = fs.readFileSync(path.join(ROOT, 'public', 'tomorrow-inspiration.js'), 'utf8');
  assert.ok(!html.includes('发消息给 Tomorrow'), 'HTML 主输入框不再写死 placeholder');
  assert.ok(!chat.includes('发消息给 Tomorrow'), '聊天脚本重置 placeholder 不再写死旧句');
  assert.equal((chat.match(/^.*__tmnComposerPlaceholder.*$/gm) || []).length, 3, '语音三处重置应回到动态 placeholder');
  assert.ok(insp.includes('window.__tmnComposerPlaceholder = composerPlaceholderText'));
  assert.ok(insp.includes("return '试试：' + t"), 'placeholder 采用当前 top 建议（带「试试：」）');
  assert.ok(insp.includes("return '说说你现在想做什么'"), '无建议时给不发日期的通用占位');
  assert.ok(insp.includes("if (cur.indexOf('正在') === 0) { return; }"), '语音聆听/识别中不覆盖状态文案');
  assert.ok(insp.includes('applyComposerPlaceholder();') && insp.includes('function applyComposerPlaceholder()'));
  // 动态 placeholder 不写死日期/例子（如「明天下午提醒我交方案」不在 inspiration 里）
  assert.ok(!insp.includes('明天下午提醒我交方案') && !insp.includes('补上时间，比如'));
});

test('S6 情境 TIPS 动态化：public 不再硬编码 TIPS 数组（staticScan 口径 0）；tips 由 suggestions API 按 owner 状态下发（pending 优先/材料缺口），attach/nomem 情境提示仍保留', () => {
  const v4 = fs.readFileSync(path.join(ROOT, 'public', 'tomorrow-v4.js'), 'utf8');
  const insp = fs.readFileSync(path.join(ROOT, 'public', 'tomorrow-inspiration.js'), 'utf8');
  // 1) 静态面：A1 staticScan 的 TIPS 规则（var/let/const TIPS = [ ... text: '...' ]）不再命中任何静态句
  const tipsRe = /(?:var|let|const)\s+TIPS\s*=\s*\[([\s\S]*?)\]\s*;/g;
  assert.equal([...v4.matchAll(tipsRe)].length, 0, '不得再保留硬编码 TIPS 数组');
  assert.ok(!v4.includes('可以直接把 PDF、Word 或图片发给我'), '旧 attach TIPS 文案不得留在 public');
  assert.ok(!v4.includes('想说点不想被记住的'), '旧 nomem TIPS 文案不得留在 public');
  for (const m of v4.matchAll(/text\s*:\s*'((?:[^'\\]|\\.)*)'/g)) assert.ok(!/PDF|图片发给我|不想被记住|这次聊天不记/.test(m[1]), 'public 不应有静态 TIPS 文案: ' + m[1]);
  // 2) 动态接线：API tips → __tmnTipsFetch → tipItems → 状态型/情境型触发 → tipShow（一次性/可关闭）
  assert.ok(insp.includes('window.__tmnTipsFetch = tmnTipsFetch'), 'inspiration 暴露 tips 取数 helper');
  const helper = insp.slice(insp.indexOf('function tmnTipsFetch('));
  assert.ok(helper.includes('body && body.tips'), 'tips 来自 suggestions API 响应');
  assert.ok(v4.includes('__tmnTipsFetch'), 'v4 从 API 取 tips');
  assert.ok(v4.includes('TIP_TRIGGERS') && v4.includes('showStateTip') && v4.includes('showTipFor(t)') && v4.includes('tipShow(t)'), '动态 TIPS 触发链仍在');
  assert.ok(v4.includes("t.trigger !== 'state'") && v4.includes("t.trigger === 'attach'") && v4.includes("t.trigger === 'nomem'"), '状态型与附件/不记两条情境型都保留');
  assert.ok(v4.includes('window.__v4TipsSeen = tipsSeen'), '一次性 seen 记忆保留');
  assert.ok(v4.includes("addEventListener('focus'") && v4.includes('showStateTip();'), '状态型提示在聚焦时可见、不依赖关键词');
  // 3) API tips 内容：有 pending → 状态型 pending 提示；attach/nomem 两条情境帮助提示（文案由服务端下发）
  const r = S.suggestionsFromSignals(richSignals(), { now: NOW, limit: 4 });
  assert.ok(Array.isArray(r.tips));
  const pendingTip = r.tips.find((t) => t.id === 'pending');
  assert.ok(pendingTip && pendingTip.trigger === 'state' && pendingTip.text === '有 1 条待确认的记忆，要不要现在过一下？');
  assert.ok(r.tips.some((t) => t.id === 'attach' && t.trigger === 'attach' && t.text.includes('PDF')));
  assert.ok(r.tips.some((t) => t.id === 'nomem' && t.trigger === 'nomem' && t.text.includes('这次聊天不记')));
  assert.ok(!JSON.stringify(r.tips).includes('周末想带豆包去公园'), 'tips 不泄露 pending 原文');
  // 4) 空账号：没有状态型假提示，只下发两条情境帮助（不假装个性化）；无 pending 但材料有缺口 → artifact-gaps 状态提示
  const empty = S.suggestionsFromSignals({ owner: 'empty-owner', now: NOW, businessDate: '2026-12-15' }, { now: NOW, limit: 4 });
  assert.equal(empty.tips.filter((t) => t.trigger === 'state').length, 0, '空账号不出状态型提示');
  assert.deepEqual(empty.tips.map((t) => t.id), ['attach', 'nomem']);
  const noPending = richSignals();
  noPending.pendingExtract = [];
  const gapTip = S.suggestionsFromSignals(noPending, { now: NOW, limit: 4 }).tips.find((t) => t.id === 'artifact-gaps');
  assert.ok(gapTip && gapTip.trigger === 'state' && /《客户提案》还有 1 处缺口/.test(gapTip.text));
});

// ———————————————————————— 6) in-process 真路由集成（demo 会话 + 临时 SQLite/JSON 存储） ————————————————————————
const bounds = S.businessDayBounds(Date.now(), 'Asia/Shanghai');
const DAY = 24 * 3600000;
const iso = (ms) => new Date(ms).toISOString();
let seeded = false;
function seedAll() {
  if (seeded) return;
  seeded = true;
  // 任务（demo 单 owner：owner_id=null 是既有 tasks.list 口径；真账号模式同路由走 owner 分区）
  const create = store.store.tasks.create;
  assert.equal(create({ id: 'it-today', name: '整理周报素材', description: '整理周报素材', status: 'queued', taskType: 'plan', dueAt: bounds.startMs + 12 * 3600000 }).ok, true);
  assert.equal(create({ id: 'it-soon', name: '准备季度汇报材料', description: '准备季度汇报材料', status: 'queued', taskType: 'plan', dueAt: bounds.startMs + 3 * DAY + 12 * 3600000 }).ok, true);
  assert.equal(create({ id: 'it-overdue', name: '取快递', description: '取快递', status: 'queued', taskType: 'plan', dueAt: bounds.startMs - 2 * DAY + 12 * 3600000 }).ok, true);
  assert.equal(create({ id: 'it-undated', name: '给客户回电话', description: '给客户回电话', status: 'queued', taskType: 'plan', dueAt: null }).ok, true);
  assert.equal(create({ id: 'it-test', name: '回归测试·交材料', description: '回归测试·交材料', status: 'queued', taskType: 'plan', dueAt: bounds.startMs + 12 * 3600000 }).ok, true);
  // 日程
  const cal1 = calendarApp.scheduleEntry(ACTOR, { title: '产品评审会', startAt: iso(bounds.startMs + 14 * 3600000) });
  assert.equal(cal1.status, 200, JSON.stringify(cal1.body));
  const cal2 = calendarApp.scheduleEntry(ACTOR, { title: '客户方案评审会', startAt: iso(bounds.startMs + 3 * DAY + 10 * 3600000) });
  assert.equal(cal2.status, 200, JSON.stringify(cal2.body));
  const cal3 = calendarApp.scheduleEntry(ACTOR, { title: '验收用日程·可删除', startAt: iso(bounds.startMs + 15 * 3600000) });
  assert.equal(cal3.status, 200, JSON.stringify(cal3.body));
  const calOther = calendarApp.scheduleEntry('other-actor', { title: '别人的秘密日程', startAt: iso(bounds.startMs + 14 * 3600000) });
  assert.equal(calOther.status, 200);
  // 记忆
  const mem = memory.createMemoryStore();
  const saved = [
    mem.save(ACTOR, { scope: 'global', text: '用户养的柯基犬豆包很粘人。', subject: 'self', certainty: 'confirmed', type: 'fact' }),
    mem.save(ACTOR, { scope: 'global', text: '用户下周要进行产品评审，需要把准备工作拆成待办步骤', subject: 'self', certainty: 'stated', type: 'goal' }),
    mem.save(ACTOR, { scope: 'global', text: 'GA26测试，我每周四晚上打羽毛球', subject: 'self', certainty: 'stated', type: 'fact' }),
    mem.save(ACTOR, { scope: 'global', text: '我明天要做什么？', subject: 'self', certainty: 'stated', type: 'fact' }),
    mem.save('other-actor', { scope: 'global', text: '别人养的猫叫秘密布丁', subject: 'self', certainty: 'confirmed', type: 'fact' }),
  ];
  for (const r of saved) assert.equal(r.ok, true, JSON.stringify(r));
  // 待确认（文件域；候选管线关闭时 listPending 全量返回）
  fs.writeFileSync(process.env.TOMORROW_EXTRACT_PATH, JSON.stringify({ version: 1, pending: [
    { id: 'it-pending-1', actor: ACTOR, text: '周末想带豆包去公园', type: 'fact', scope: 'global', at: new Date().toISOString() },
    { id: 'it-pending-test', actor: ACTOR, text: '验收任务测试候选', type: 'fact', scope: 'global', at: new Date().toISOString() },
    { id: 'it-pending-other', actor: 'other-actor', text: '别人的待确认', type: 'fact', scope: 'global', at: new Date().toISOString() },
  ] }));
  // 材料登记表（owner 域 JSON）
  fs.writeFileSync(process.env.TOMORROW_WORK_ARTIFACTS_PATH, JSON.stringify({ version: 1, items: [
    { owner: ACTOR, hash: 'it-art-1', kind: 'document', template: 'proposal', title: '客户提案', filename: '客户提案.docx', createdAt: '2026-12-14T09:00:00.000Z', gaps: [{ sectionId: 'risks', need: '需要你确认风险' }], sourcesCount: 5 },
    { owner: 'other-actor', hash: 'it-art-other', kind: 'document', template: 'proposal', title: '别人的提案', filename: '别人的提案.docx', createdAt: '2026-12-14T10:00:00.000Z', gaps: [], sourcesCount: 3 },
  ] }));
  // 项目（SQLite，需 TOMORROW_TASK_BOARD=1）
  const proj = projectsApp.createProject(ACTOR, { name: '照护计划' });
  assert.equal(proj.status, 201, JSON.stringify(proj.body));
  // 审计 T2：项目下挂一件未完成任务 → 路由层也覆盖有依据的「进展报告」（价值门不误杀）。
  const projId = proj.body.id || (proj.body.item && proj.body.item.id) || (proj.body.project && proj.body.project.id);
  assert.ok(projId, JSON.stringify(proj.body));
  assert.equal(create({ id: 'it-proj', name: '整理照护记录', description: '整理照护记录', status: 'queued', taskType: 'plan', dueAt: null }).ok, true);
  const linked = taskBoardApp.updateTaskOrganization(ACTOR, 'it-proj', { projectId: projId });
  assert.equal(linked.status, 200, JSON.stringify(linked.body));
  // 注：demo 单 owner 模式下 projectOwnerKey(other-actor) 也归一为 null（与 tasks 同契约），
  // 所以「他人项目」不能在 demo 模式里用另一个 actor 字符串造；账号模式由 projectOwnerKey(actor) 分区（已有单测）。
}

function collectRouteAll({ limit = 5 } = {}) {
  return (async () => {
    const all = []; const seen = new Set(); let exclude = ''; let last = null;
    for (let i = 0; i < 15; i += 1) {
      const r = await get('?surface=inspiration&limit=' + limit + (exclude ? '&exclude=' + encodeURIComponent(exclude) : '') + (i > 0 ? '&refresh=1' : ''));
      assert.equal(r.status, 200, JSON.stringify(r.body));
      last = r;
      for (const it of r.body.items) if (!seen.has(it.id)) { seen.add(it.id); all.push(it); }
      const next = (r.body.batch.nextExclude || []).join(',');
      if (!r.body.batch.hasMore || next === exclude) break;
      exclude = next;
    }
    return { all, last };
  })();
}

test('GET /api/tomorrow/suggestions：未登录 401；登录 200 + 形状/实时头/真实来源/路由合法/过滤/owner 隔离', async () => {
  seedAll();
  const unauth = await get('', { token: null });
  assert.equal(unauth.status, 401);
  assert.equal(unauth.body.object, 'error');
  const r = await get('?surface=inspiration&limit=5');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.headers.get('cache-control') || '', /private/i);
  assert.match(r.headers.get('cache-control') || '', /no-store/i);
  const b = r.body;
  assert.equal(b.object, 'suggestions');
  assert.equal(b.ownerScoped, true);
  assert.equal(b.surface, 'inspiration');
  assert.equal(b.businessDate, bounds.key);
  assert.equal(b.timezone, 'Asia/Shanghai');
  assert.equal(typeof b.version, 'string'); assert.ok(b.version.length >= 12);
  assert.equal(typeof b.asOf, 'string'); assert.ok(Number.isFinite(Date.parse(b.asOf)));
  assert.equal(b.count, b.items.length);
  assert.ok(b.count >= 3 && b.count <= 5);
  assert.equal(b.mode, 'live');
  assert.equal(b.personalized, true);
  assert.equal(b.appropriate, true);
  assert.ok(b.batch && Array.isArray(b.batch.nextExclude));
  assert.equal(b.cooldown.mode, 'exclude');
  assert.equal(b.cooldown.ttlHours, 24);
  assert.ok(b.signals.tasks >= 4);
  // 今天有到期任务+日程 → 出整理/可视化；且全部建议均为 chat composer + 对应 intent
  const texts = b.items.map((i) => i.text);
  assert.ok(b.items.some((i) => i.action === 'organize' && i.text.includes('整理今天的')), JSON.stringify(texts));
  assert.ok(b.items.some((i) => i.action === 'visual' && i.text === '把今天的 2 项安排做成可视化页'), JSON.stringify(texts));
  for (const it of b.items) {
    assert.equal(it.route.composer, 'chat', it.text);
    assert.equal(it.route.intent, EXPECTED_INTENT[it.action], it.text);
    assert.equal(router.composerRoute(it.text).route, 'chat', it.text);
    assert.equal(router.routeIntent(it.text).decision, 'route', it.text);
    assert.ok(!LEGACY.includes(it.text));
    assert.ok(it.sourceRefs.length > 0, it.text);
    for (const ref of it.sourceRefs) {
      assert.ok(['task', 'event', 'memory', 'pending', 'artifact', 'project', 'conversation'].includes(ref.type), JSON.stringify(ref));
      assert.equal(typeof ref.id, 'string'); assert.ok(ref.id.length > 0);
      assert.ok(!/other|别人的|验收|回归测试|GA26/.test(ref.id + ' ' + (ref.label || '')), '不得引用他人/测试对象: ' + JSON.stringify(ref));
    }
    assert.ok(!/别人的|验收|回归测试|GA26|我替你办成了|虚构事实/.test(it.text), it.text);
  }
  // 收集所有批次：覆盖任务/日程/记忆/待确认/材料/项目；所有 sourceRefs 必须存在于「本 owner 的合格对象」
  const { all } = await collectRouteAll({ limit: 5 });
  const kinds = new Set(all.map((i) => i.kind));
  for (const k of ['today', 'task', 'event', 'memory', 'pending', 'artifact']) assert.ok(kinds.has(k), '集成候选应覆盖 ' + k + '，实际: ' + [...kinds].join(','));
  // 2026-12-17 价值门：项目/对话「下一步清单」模板不再出；接口在 dropped.byValue 里说明原因。
  assert.ok(!kinds.has('conversation'), [...kinds].join(','));
  assert.ok(!all.some((i) => i.kind === 'project' && /下一步清单/.test(i.text)), '项目「下一步清单」模板不得出现');
  const report = all.find((i) => i.kind === 'project');
  assert.ok(report && /^给「照护计划」项目出一份进展报告$/.test(report.text), '有未完成任务的项目照常出进展报告: ' + (report && report.text));
  assert.ok(report.sourceRefs.some((r) => r.type === 'project' && r.id === projectIdOf('照护计划')));
  const allIds = new Set(); for (const it of all) for (const ref of it.sourceRefs) allIds.add(ref.type + ':' + ref.id);
  for (const must of ['task:it-today', 'task:it-soon', 'task:it-overdue', 'event:' + calIdOf('产品评审会'), 'pending:it-pending-1', 'artifact:it-art-1']) {
    assert.ok(allIds.has(must), '缺少真实来源 ' + must + '；实际: ' + [...allIds].join(','));
  }
  for (const bad of ['it-test', 'it-pending-test', 'it-pending-other', 'it-art-other', 'it-new-task', 'it-never-existed']) {
    for (const pref of ['task', 'event', 'pending', 'artifact', 'project', 'conversation', 'memory']) assert.ok(!allIds.has(pref + ':' + bad), '不应出现 ' + pref + ':' + bad);
  }
  // 他人/测试内容不得出现在任何建议文本或来源标签里
  const blob = JSON.stringify(all);
  for (const secret of ['别人的秘密日程', '别人养的猫叫秘密布丁', '别人的提案', '别人的项目', '别人的待确认', '验收用日程', '回归测试·交材料', 'GA26', '虚构事实', '周末想带豆包去公园']) {
    assert.ok(!blob.includes(secret), '不得泄露/回显: ' + secret);
  }
  // 今天无「可视化」以外无依据句；测试/他人标题不得成为 chip
  for (const it of all) {
    assert.equal(S.checkSuggestionRoute(it.text, it.action).ok, true, it.text);
    assert.equal(router.composerRoute(it.text).route, 'chat', it.text);
    assert.ok(!LEGACY.includes(it.text));
    assert.equal(it.appropriate, true);
  }
  // 兜底检查：真实数据足够 → 首屏不拿通用起步占位；只有把 live 候选轮完后才可能用起步句补足 3 条下限
  assert.ok(!b.items.some((i) => i.kind === 'starter'), '首屏数据充足不应出现通用起步');
  const liveAll = all.filter((i) => i.kind !== 'starter');
  assert.ok(liveAll.length >= 9, 'live 候选应足够多（8–15 左右）: ' + liveAll.length);
  for (const it of all.filter((i) => i.kind === 'starter')) {
    assert.equal(it.starter, true);
    assert.equal(it.personalized, false);
    assert.equal(it.grounded, false);
    assert.deepEqual(it.sourceRefs, []);
  }
});

function calIdOf(title) {
  const r = calendarApp.listCalendar(ACTOR);
  const hit = r.items.find((x) => x.title === title);
  assert.ok(hit, 'calendar seed missing ' + title);
  return hit.id;
}
function projectIdOf(name) {
  const r = projectsApp.listProjectItems(ACTOR);
  const hit = (r.body.items || []).find((x) => x.name === name);
  assert.ok(hit, 'project seed missing ' + name);
  return hit.id;
}

test('GET 集成：同数据稳定；exclude/refresh 换一批不重复；注入新数据→version/建议变；删 pending→建议消失', async () => {
  seedAll();
  const a = await get('?limit=5');
  const b = await get('?limit=5');
  assert.equal(a.status, 200); assert.equal(b.status, 200);
  assert.deepEqual(a.body.items, b.body.items);
  assert.equal(a.body.version, b.body.version);
  const firstIds = a.body.items.map((i) => i.id);
  // 换一批：exclude + refresh=1 → 不重复首屏 id
  const next = await get('?limit=5&refresh=1&exclude=' + encodeURIComponent(firstIds.join(',')));
  assert.equal(next.status, 200);
  assert.equal(next.body.items.length, 5);
  assert.ok(next.body.items.every((i) => !firstIds.includes(i.id)), '换一批不得重复: ' + JSON.stringify(next.body.items.map((i) => i.id)));
  assert.ok(next.body.batch.nextExclude.length >= firstIds.length + 5);
  // refresh=1 无 exclude → 窗口后移，确与默认不同且确定
  const rot1 = await get('?limit=5&refresh=1');
  const rot2 = await get('?limit=5&refresh=1');
  assert.notDeepEqual(rot1.body.items.map((i) => i.id), firstIds);
  assert.deepEqual(rot1.body.items.map((i) => i.id), rot2.body.items.map((i) => i.id));
  // 参数夹紧 / surface 回显 / 非法 surface 回落
  assert.equal((await get('?limit=99')).body.items.length, 5);
  assert.equal((await get('?limit=1')).body.items.length, 3);
  assert.equal((await get('?limit=7&surface=weird')).body.surface, 'inspiration');
  assert.equal((await get('?limit=7&surface=today')).body.surface, 'today');
  // 注入新数据：明天到期的新任务 → version 变 + 新任务进入建议
  const beforeAdd = await get('?limit=5');
  const created = store.store.tasks.create({ id: 'it-new-task', name: '准备客户提案终稿', description: '准备客户提案终稿', status: 'queued', taskType: 'plan', dueAt: bounds.startMs + DAY + 10 * 3600000 });
  assert.equal(created.ok, true);
  const afterAdd = await get('?limit=5');
  assert.notEqual(afterAdd.body.version, beforeAdd.body.version, '注入新任务后 version 应变');
  const addedHit = afterAdd.body.items.find((it) => it.sourceRefs.some((r) => r.type === 'task' && r.id === 'it-new-task'));
  assert.ok(addedHit, '新到期任务应进入默认首批: ' + JSON.stringify(afterAdd.body.items.map((i) => i.text)));
  assert.match(addedHit.text, /准备客户提案终稿/);
  assert.notDeepEqual(afterAdd.body.items.map((i) => i.id), beforeAdd.body.items.map((i) => i.id));
  // 删数据：移除 pending 文件 → 待确认建议消失、version 变
  const beforeDel = await get('?limit=5');
  fs.writeFileSync(process.env.TOMORROW_EXTRACT_PATH, JSON.stringify({ version: 1, pending: [] }));
  const afterDel = await get('?limit=5');
  assert.notEqual(afterDel.body.version, beforeDel.body.version, '删 pending 后 version 应变');
  assert.ok(!afterDel.body.items.some((i) => i.kind === 'pending'), '删 pending 后首批不应再有 pending');
  assert.ok(!afterDel.body.items.some((i) => i.sourceRefs.some((r) => r.id === 'it-pending-1')));
  const { all: afterAll } = await collectRouteAll({ limit: 5 });
  assert.ok(!afterAll.some((i) => i.kind === 'pending'), '删 pending 后任何批次都不应再有 pending');
});

test('空 owner（各读口注入空集）：走生产入口也诚实起步、appropriate，不引用他人/旧数据', async () => {
  // 说明：demo 单 owner 模式下 tasks.list 不按 owner 过滤（既有契约）；真实账号模式由 storeForOwner(actor) 分区。
  // 这里用完全空的 reads 走生产入口 buildSuggestions，验证「读到了但为空」→ 诚实 starter（不是 503/不是假装个性化）。
  const out = S.buildSuggestions('nobody-owner', {
    now: Date.now(), limit: 4,
    reads: { openTasks: [], events: [], facts: [], pending: [], artifacts: [], projects: [], conversations: [], recentTopics: [] },
  });
  assert.equal(out.mode, 'starter', '无数据 actor 仅起步: ' + JSON.stringify(out.items.map((i) => i.text)));
  assert.equal(out.personalized, false);
  assert.equal(out.appropriate, true);
  assert.equal(out.items.length, 4);
  assert.ok(out.items.every((i) => i.kind === 'starter' && i.sourceRefs.length === 0));
  assert.ok(out.items.every((i) => !/可视化|今天的安排|别人|提案|豆包/.test(i.text)));
  assert.ok(!JSON.stringify(out).includes('it-today'));
  assert.ok(!JSON.stringify(out).includes('other-actor'));
});
