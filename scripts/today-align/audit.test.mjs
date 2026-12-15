// Today-Align v1 · audit self tests（node --test scripts/today-align/audit.test.mjs）
// 真实调规则/信号/静态扫描；不依赖网络/生产；fixture 为合成最小合规数据。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTodaySignals } from './signals.mjs';
import { buildCleanFixture, FROZEN_OLD_X9FEED } from './red-proofs.mjs';
import {
  classifyFact, isLowQualityText, normalizeTaskTitle, businessDateOf, dayRangeOf, weekRangeOf,
  isTestTitle, isOpenTask, bigramSet, overlaps, loadAllowlist,
} from './lib/common.mjs';
import { scanStaticSurfaces } from './lib/staticScan.mjs';
import { analyzeTasks } from './lib/tasks.mjs';
import {
  judgeRoute, routeCategoryOf, evaluateBrief, evaluateFacts, evaluateInsights, evaluateTasks,
  evaluateMaterials, evaluateFeed, evaluateSources, evaluateCrossReads, DOMAIN_ORDER,
} from './lib/rules.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKTREE = path.resolve(HERE, '..', '..');
const OWNER = 'own-29f1a908-8be1-4369-844e-5a1c565869ec';
const FIXED = '2026-12-15T04:00:00.000Z';
const NOW = Date.parse(FIXED);
const clone = (x) => structuredClone(x);
const cleanFx = () => buildCleanFixture(OWNER);

// ---------- signals ----------
test('signals: 契约字段/业务日(Asia-Shanghai)/eligible 过滤/版本指纹', async () => {
  const fx = cleanFx();
  const s = await buildTodaySignals('beta05', NOW, { root: WORKTREE, fixture: fx });
  for (const k of ['owner', 'businessDate', 'now', 'version', 'openTasks', 'dueTasks', 'todayEvents', 'weekEvents', 'eligibleUserFacts', 'pendingExtract', 'pendingHold', 'artifacts', 'projects', 'recentTopics', 'sourceHealth', 'recentActivity']) {
    assert.ok(k in s, 'missing signal field ' + k);
  }
  assert.equal(s.owner, OWNER);
  assert.equal(s.businessDate, '2026-12-15'); // 2026-12-15T04:00Z = 上海 12:00
  assert.equal(s.openTasks.length, 1);
  assert.equal(s.openTasks[0].title, '带豆包去洗澡');
  assert.equal(s.eligibleUserFacts.length, 1);
  assert.match(s.version, /^v1-[0-9a-f]{32}$/);
  assert.equal(s.sourceHealth.activeSources, 2);
  assert.equal(s.sourceHealth.todayTotal, 1);
  assert.equal(s.taskHygiene.duplicateGroups.length, 0);
  // 同一数据 → 稳定 version；数据变 → version 变
  const s2 = await buildTodaySignals('beta05', NOW, { root: WORKTREE, fixture: cleanFx() });
  assert.equal(s.version, s2.version);
  const fx3 = cleanFx();
  fx3.tasks[0].title = '带豆包去洗澡（改期）';
  fx3.tasks[0].name = '带豆包去洗澡（改期）';
  const s3 = await buildTodaySignals('beta05', NOW, { root: WORKTREE, fixture: fx3 });
  assert.notEqual(s3.version, s.version);
});

test('signals: dueTasks/todayEvents/weekEvents 按上海业务日/周界过滤；污染事实不进 eligible；owner 隔离', async () => {
  const fx = cleanFx();
  fx.events = [
    { id: 'evt-today', title: '带豆包去洗澡', startAt: '2026-12-15T02:00:00.000Z', ownerId: OWNER },
    { id: 'evt-nextweek', title: '下周复盘', startAt: '2026-12-22T02:00:00.000Z', ownerId: OWNER },
  ];
  fx.tasks.push({ id: 'task-today', name: '今天交材料', title: '今天交材料', status: 'succeeded', taskType: 'plan', disposition: 'pending', dueAt: Date.parse('2026-12-15T06:00:00.000Z'), ownerId: OWNER });
  fx.facts.push({ factId: 'fact-bad', actor: OWNER, text: '我替你办成了：生成了文件《客户提案.docx》', type: 'fact' });
  fx.facts.push({ factId: 'fact-q', actor: OWNER, text: '我住在哪个城市', type: 'fact', topic: '我住在哪个城市' });
  // 另一个 owner 的数据
  const OTHER = 'own-other-11111111-1111-4111-8111-111111111111';
  fx.facts.push({ factId: 'fact-other', actor: OTHER, text: '另一个账号养了一只猫叫团子', topic: '宠物' });
  fx.tasks.push({ id: 'task-other', name: '另一个账号的任务', title: '另一个账号的任务', status: 'queued', taskType: 'plan', disposition: null, dueAt: Date.parse('2026-12-15T07:00:00.000Z'), ownerId: OTHER });
  fx.artifacts.push({ owner: OTHER, hash: 'other-art', kind: 'document', title: '别人的材料', sections: [], sources: [], sourcesCount: 0, gaps: [], createdAt: '2026-12-14T00:00:00.000Z' });
  const s = await buildTodaySignals('beta05', NOW, { root: WORKTREE, fixture: fx });
  assert.ok(s.dueTasks.some((t) => t.id === 'task-today'));
  assert.ok(!s.dueTasks.some((t) => t.id === 'task-t1'), 'Dec 19 task not due today');
  assert.equal(s.todayEvents.length, 1);
  assert.equal(s.weekEvents.length, 1);
  assert.equal(s.todayEvents[0].id, 'evt-today');
  assert.ok(!s.eligibleUserFacts.some((f) => f.factId === 'fact-bad'), 'system_outcome excluded');
  assert.ok(!s.eligibleUserFacts.some((f) => f.factId === 'fact-q'), 'question topic excluded');
  assert.ok(!s.eligibleUserFacts.some((f) => f.factId === 'fact-other'), 'owner isolation facts');
  assert.ok(!s.openTasks.some((t) => t.id === 'task-other'), 'owner isolation tasks');
  assert.ok(!s.artifacts.some((a) => a.hash === 'other-art'), 'owner isolation artifacts');
  assert.ok(!s.recentTopics.some((t) => /住在哪个城市/.test(t.topic)), 'question not in recentTopics');
  // 另一 owner 的信号只含自己的数据
  const so = await buildTodaySignals(OTHER, NOW, { root: WORKTREE, fixture: fx });
  assert.ok(so.openTasks.some((t) => t.id === 'task-other'));
  assert.ok(!so.openTasks.some((t) => t.id === 'task-t1'));
  assert.ok(so.eligibleUserFacts.some((f) => f.factId === 'fact-other'));
  assert.ok(!so.eligibleUserFacts.some((f) => f.factId === 'fact-clean-1'));
  assert.ok(so.artifacts.some((a) => a.hash === 'other-art'));
});

test('signals: pending hold 标注 + 任务 hygiene 标记（重复/冲突/测试/逾期）', async () => {
  const fx = cleanFx();
  fx.pending = [{ id: 'ex-1', actor: OWNER, text: '帮我把明天的会改成几点？', type: 'fact', at: '2026-12-14T20:00:00.000Z' }, { id: 'ex-2', actor: OWNER, text: '我养了一只猫叫团子', type: 'fact', at: '2026-12-14T20:01:00.000Z' }];
  fx.tasks.push(
    { id: 'task-dup-a', name: '交季度报告', title: '交季度报告', status: 'succeeded', taskType: 'plan', disposition: null, dueAt: Date.parse('2026-12-17T10:00:00Z'), ownerId: OWNER },
    { id: 'task-dup-b', name: '交季度报告', title: '交季度报告', status: 'succeeded', taskType: 'plan', disposition: null, dueAt: Date.parse('2026-12-20T10:00:00Z'), ownerId: OWNER },
    { id: 'task-test', name: '回归测试·交材料', title: '回归测试·交材料', status: 'queued', taskType: 'plan', disposition: null, ownerId: OWNER },
    { id: 'task-old', name: '跟王总开会', title: '跟王总开会', status: 'succeeded', taskType: 'plan', disposition: 'pending', dueAt: Date.parse('2026-12-01T02:00:00Z'), ownerId: OWNER },
  );
  const s = await buildTodaySignals('beta05', NOW, { root: WORKTREE, fixture: fx });
  assert.ok(s.pendingExtract.length >= 1);
  assert.ok(Array.isArray(s.pendingHold));
  const dup = s.openTasks.find((t) => t.id === 'task-dup-a');
  assert.equal(dup.duplicate, true);
  assert.equal(dup.conflict, true);
  assert.equal(s.openTasks.find((t) => t.id === 'task-test').testOrSeed, true);
  assert.equal(s.openTasks.find((t) => t.id === 'task-old').overdue, true);
  assert.equal(s.taskHygiene.duplicateGroups.some((g) => g.title === '交季度报告'), true);
  assert.equal(s.taskHygiene.conflictGroups.length, 1);
});

// ---------- common / classifiers ----------
test('classifyFact: system_outcome / meta_test 黑名单 与 合法用户事实', () => {
  assert.equal(classifyFact('用户姓名是 GA26测试员'), 'meta_test');
  assert.equal(classifyFact('验收任务a5be3a开会'), 'meta_test');
  assert.equal(classifyFact('这周任务堆了 8 个'), 'user_fact');
  assert.equal(classifyFact('我替你办成了：生成了文件《客户提案.docx》'), 'system_outcome');
  assert.equal(classifyFact('我替你办成了：任务《睡觉》已经完成'), 'system_outcome');
  assert.equal(classifyFact('我是说我后端怎么调整你才不会这样我是你的开发者'), 'meta_test');
  assert.equal(classifyFact('用户不希望演示文稿做成11页且每页留有很多空白。'), 'meta_test');
  assert.equal(classifyFact('测试口令是青柠七号'), 'meta_test');
  assert.equal(classifyFact('我喜欢喝美式不加糖'), 'user_fact');
  assert.equal(classifyFact({ text: '用户养的柯基犬豆包很粘人。', factKind: 'system_outcome' }), 'system_outcome');
  assert.equal(isLowQualityText('你好'), true);
  assert.equal(isLowQualityText('我是做什么工作的'), true);
  assert.equal(isLowQualityText('带豆包去洗澡'), false);
  assert.equal(isTestTitle('回归测试·交材料'), true);
  assert.equal(isTestTitle('开会（GA26评审）'), true);
  assert.equal(isTestTitle('带豆包去洗澡'), false);
  assert.equal(normalizeTaskTitle('去取快递'), normalizeTaskTitle('取快递'));
});

test('business day/week bounds: Asia/Shanghai (UTC+8) 边界', () => {
  assert.equal(businessDateOf('2026-12-14T15:59:59Z'), '2026-12-14');
  assert.equal(businessDateOf('2026-12-14T16:00:00Z'), '2026-12-15');
  const d = dayRangeOf('2026-12-15T04:00:00Z');
  assert.equal(d.businessDate, '2026-12-15');
  assert.equal(new Date(d.start).toISOString(), '2026-12-14T16:00:00.000Z');
  assert.equal(new Date(d.end).toISOString(), '2026-12-15T16:00:00.000Z');
  // 2026-12-15 是周二；本周一 = 2026-12-14（上海）= 2026-12-13T16:00Z
  const w = weekRangeOf('2026-12-15T04:00:00Z');
  assert.equal(new Date(w.start).toISOString(), '2026-12-13T16:00:00.000Z');
  assert.equal(new Date(w.end).toISOString(), '2026-12-20T16:00:00.000Z');
});

// ---------- static surfaces / allowlist ----------
test('static_surfaces: 6 句 PROMPTS 仍渲染 → allowlist(requiresNotLive) 被拒并报 6 违规；不再渲染 → 豁免生效', () => {
  const live = "var PROMPTS = [\n  '帮我记一件事',\n  '整理今天的安排',\n  '把这周复盘一下',\n  '给这件事列个待办计划',\n  '生成一份提案文档',\n  '把今天的安排做成可视化页'\n];\nPROMPTS.forEach(function(p){ b.setAttribute('data-tmn-prompt', p); });\n";
  const al = loadAllowlist(WORKTREE);
  assert.ok(al.entries.some((e) => e.id === 'route-regression-old-prompts' && e.requiresNotLive === true));
  const r1 = scanStaticSurfaces({ root: WORKTREE, publicFiles: { 'public/tomorrow-inspiration.js': live }, allowlist: al });
  assert.equal(r1.stats.prompts, 6);
  assert.equal(r1.violations.filter((v) => v.rule === 'static_prompt').length, 6);
  assert.equal(r1.exemptionsRejected.length, 6);
  assert.equal(r1.exemptionsApplied.length, 0);
  const notLive = "var PROMPTS = [\n  '帮我记一件事',\n  '整理今天的安排',\n  '把这周复盘一下',\n  '给这件事列个待办计划',\n  '生成一份提案文档',\n  '把今天的安排做成可视化页'\n];\n// 仅路由回归样本，不再渲染\n";
  const r2 = scanStaticSurfaces({ root: WORKTREE, publicFiles: { 'public/tomorrow-inspiration.js': notLive }, allowlist: al });
  assert.equal(r2.violations.length, 0);
  assert.equal(r2.exemptionsApplied.length, 6);
});

test('static_surfaces: chips/today-quick/data-vizchip/v4Quick/TIPS 静态面均被扫描；演示 label 不误报', () => {
  const html = '<!doctype html><body><div class="today-quick"><button data-today-quick="今天还有什么安排？">今天还有什么安排？</button></div><div class="chips"><button data-chip="帮我记一件事">帮我记一件事</button><button data-vizchip="1">生成可视化页</button></div><textarea id="composerInput" placeholder="发消息给 Tomorrow"></textarea><button data-chip="演示：帮我记一件事">演示：帮我记一件事</button></body>';
  const r = scanStaticSurfaces({ root: WORKTREE, publicFiles: { 'public/tomorrow.html': html } });
  assert.equal(r.stats.todayQuick, 1);
  assert.equal(r.stats.chips, 3); // 含 1 条「演示：」label（扫到但豁免）
  assert.equal(r.stats.placeholders, 1);
  assert.equal(r.violations.filter((v) => v.rule === 'static_chip').length, 2);
  assert.ok(r.exemptionsApplied.some((e) => /演示/.test(e.text)));
  assert.ok(r.violations.every((v) => !/演示：/.test(v.text || '')), 'demo-labelled text exempt');
  const v4 = "var TIPS = [{ id: 'a', re: /pdf/, text: '可以直接发 PDF。' }];\nfunction tipsStart(){ if (TIPS.length) tipShow(TIPS[0]); }\nvar qs = document.createElement('div'); qs.id = 'v4Quick';\nqs.innerHTML = '<p class=\"v4-q-t\">可以先从这几件开始</p>' + '<button type=\"button\" class=\"v4-q\" data-q=\"note\"><b>记一件事</b><span>x</span></button>' + '<button data-q=\"routine\"><b>设个定时提醒</b></button>';\nqs.addEventListener('click', function(){});\n";
  const r2 = scanStaticSurfaces({ root: WORKTREE, publicFiles: { 'public/tomorrow-v4.js': v4 } });
  assert.equal(r2.stats.tips, 1);
  assert.equal(r2.stats.starters, 2);
  assert.equal(r2.violations.filter((v) => v.rule === 'static_tips').length, 1);
  assert.equal(r2.violations.filter((v) => v.rule === 'static_starter').length, 2);
});

// ---------- routes ----------
test('routes: visual/organize/retro 不得 plan/task；真任务/提醒仍 plan/event；整理纪要=doc 不误判', () => {
  const doc = { intent: 'document', target: 'documents.generate' };
  const chat = { intent: 'chat', target: 'chat.plain' };
  const task = { intent: 'task', target: 'tasks.create' };
  const event = { intent: 'event', target: 'events.create' };
  const crChat = { route: 'chat' };
  const crPlan = { route: 'plan' };
  assert.equal(routeCategoryOf('把今天的安排做成可视化页'), 'visual');
  assert.equal(routeCategoryOf('整理今天的安排'), 'organize');
  assert.equal(routeCategoryOf('把这周复盘一下'), 'retro');
  assert.equal(routeCategoryOf('帮我整理一份会议纪要：'), 'doc');
  assert.equal(routeCategoryOf('明天下午三点提醒我开会'), 'true_task');
  assert.equal(routeCategoryOf('给这件事列个待办计划'), 'organize');
  assert.equal(judgeRoute('把今天的安排做成可视化页', doc, crChat).illegal, false);
  assert.equal(judgeRoute('把今天的安排做成可视化页', task, crPlan).illegal, true);
  assert.equal(judgeRoute('整理今天的安排', chat, crChat).illegal, false);
  assert.equal(judgeRoute('整理今天的安排', task, crPlan).illegal, true);
  assert.equal(judgeRoute('把这周复盘一下', doc, crChat).illegal, true, 'retro must stay chat');
  assert.equal(judgeRoute('把这周复盘一下', chat, crChat).illegal, false);
  assert.equal(judgeRoute('明天下午三点提醒我开会', event, crPlan).illegal, false);
  assert.equal(judgeRoute('明天下午三点提醒我开会', chat, crChat).illegal, true);
  assert.equal(judgeRoute('帮我整理一份会议纪要：', doc, crChat).illegal, false);
});

// ---------- brief ----------
test('brief_consistency: clean=0；28 vs 1 注入 → 计数/首卡/待处置/文本全红；恢复=0；源变重读不一致→红', () => {
  const fx = cleanFx();
  const store = { tasks: fx.tasks, briefs: fx.briefs, briefsBatch: fx.briefsBatch, fixtureMode: true, version: 'clean' };
  const ctx = { now: NOW };
  assert.equal(evaluateBrief(store, ctx).total, 0);
  const bad = clone(store);
  bad.briefs = { ...bad.briefs, morning: '今天有 28 张卡片等你看，最上面是「买牛奶」。', liveText: '今天有 28 张卡片等你看，最上面是「买牛奶」。', evening: '今天完成 0 件，还有 28 件未处理。', counts: { cards: 28, firstCard: { id: 'task-milk', title: '买牛奶' }, pendingTasks: 28 } };
  const d = evaluateBrief(bad, ctx);
  const rules = new Set(d.violations.map((v) => v.rule));
  for (const r of ['cards_mismatch', 'first_card_mismatch', 'text_card_count_mismatch', 'text_first_task_mismatch', 'pending_mismatch', 'text_pending_mismatch']) assert.ok(rules.has(r), 'missing rule ' + r);
  // 恢复
  assert.equal(evaluateBrief(store, ctx).total, 0);
  // 源变：新增一个 pending 任务 → 待处置 2 vs 简报 1；文本「还有 1 件」也不一致
  const changed = clone(store);
  changed.tasks.push({ id: 'task-new', name: '新增待办', title: '新增待办', status: 'queued', taskType: 'plan', disposition: null, dueAt: null, ownerId: OWNER });
  const dc = evaluateBrief(changed, ctx);
  assert.ok(dc.violations.some((v) => v.rule === 'pending_mismatch'));
  assert.ok(dc.violations.some((v) => v.rule === 'text_pending_mismatch'));
  // 跨业务日：now 次日 → 业务日/批次日期不一致
  const dn = evaluateBrief(store, { now: Date.parse('2026-12-16T04:00:00.000Z') });
  assert.ok(dn.violations.some((v) => v.rule === 'businessDate_mismatch'));
  assert.ok(dn.violations.some((v) => v.rule === 'batch_day_mismatch'));
});

// ---------- facts ----------
test('facts_hygiene: clean=0；system_outcome/test 事实 + profile/proactive/insight 输入污染 → 各规则命中', () => {
  const fx = cleanFx();
  const mk = (o = {}) => ({ facts: o.facts ?? fx.facts, profiles: o.profiles ?? fx.profiles, proactive: o.proactive ?? fx.proactive, x9: fx.x9, insights: o.insights ?? fx.insights, fixtureMode: true, coverage: { facts: { complete: true } } });
  assert.equal(evaluateFacts(mk(), { now: NOW }).total, 0);
  const facts = [
    ...fx.facts,
    { factId: 'f-meta', actor: OWNER, text: '用户姓名是 GA26测试员', type: 'fact' },
    { factId: 'f-sys', actor: OWNER, text: '我替你办成了：生成了文件《客户提案.docx》', type: 'fact' },
  ];
  const profiles = fx.profiles.map((p) => ({ ...p, text: p.text + ' 你的姓名条目是 GA26测试员', sections: p.sections.map((s) => ({ ...s, text: s.text + ' 你的姓名条目是 GA26测试员', basis: [...s.basis, 'f-meta'] })) }));
  const proactive = [...fx.proactive, { id: 'pq-bad', actor: OWNER, kind: 'nudge', text: '你刚记下一条重要发现（f-sys）：我替你办成了：生成了文件《客户提案.docx》', read: false }];
  const insights = [{ topic: '开会', type: 'theme', sources: [{ id: 'plan-1', type: 'task', text: '明天10点提醒我开会，会议主题是GA26界面测试' }] }];
  const d = evaluateFacts(mk({ facts, profiles, proactive, insights }), { now: NOW });
  const rules = new Set(d.violations.map((v) => v.rule));
  for (const r of ['polluted_fact', 'profile_polluted', 'proactive_polluted', 'insight_input_polluted']) assert.ok(rules.has(r), 'missing ' + r);
  const polluted = d.violations.find((v) => v.id.endsWith('meta_test'));
  assert.equal(polluted.count, 1);
  assert.equal(d.violations.find((v) => v.id.endsWith('system_outcome')).count, 1);
});

test('facts_hygiene D3/D1 legacy source: 被存活 artifact 引用的 meta_test 事实单列不报；引用移除后照报；未引用污染照报', () => {
  const fx = cleanFx();
  const meta = { factId: 'fact-accept-legacy', actor: OWNER, text: '验收任务a5be3a开会', type: 'fact' };
  const facts = [...fx.facts, meta];
  const art = clone(fx.artifacts[0]);
  art.sources = [...art.sources, { type: 'memory', id: 'fact-accept-legacy', factId: 'fact-accept-legacy', label: '验收任务a5be3a开会' }];
  art.sourcesCount = 3;
  art.sections[0].sourceRefs = [...art.sections[0].sourceRefs, 'fact-accept-legacy'];
  const mk = (arts) => ({ facts, profiles: fx.profiles, proactive: fx.proactive, x9: fx.x9, insights: fx.insights, artifacts: arts, tasks: fx.tasks, fixtureMode: true, coverage: { facts: { complete: true } } });
  const d1 = evaluateFacts(mk([art]), { now: NOW });
  assert.equal(d1.violations.filter((v) => v.rule === 'polluted_fact').length, 0, 'referenced legacy meta fact not reported as polluted');
  assert.equal(d1.stats.legacySourceFacts.length, 1);
  assert.equal(d1.stats.legacySourceFacts[0].factId, 'fact-accept-legacy');
  // 引用移除 → 恢复违规
  const d2 = evaluateFacts(mk(fx.artifacts), { now: NOW });
  assert.equal(d2.violations.filter((v) => v.rule === 'polluted_fact').length, 1);
  assert.equal(d2.stats.legacySourceFacts.length, 0);
  // 未被引用的污染事实（system_outcome）照报
  const facts3 = [...fx.facts, meta, { factId: 'fact-sys-x', actor: OWNER, text: '我替你办成了：生成了文件《x.docx》', type: 'fact' }];
  const d3 = evaluateFacts({ facts: facts3, profiles: fx.profiles, proactive: fx.proactive, x9: fx.x9, insights: fx.insights, artifacts: [art], tasks: fx.tasks, fixtureMode: true, coverage: { facts: { complete: true } } }, { now: NOW });
  assert.equal(d3.stats.legacySourceFacts.length, 1);
  assert.ok(d3.violations.some((v) => v.id.endsWith('system_outcome') && v.count === 1));
});

// ---------- insights ----------
test('insights_quality: clean=0；question/greeting/meta 噪声 + 测试来源 + 缺类型 → 红', () => {
  const fx = cleanFx();
  const clean = { insights: fx.insights, candidates: fx.candidates, fixtureMode: true };
  assert.equal(evaluateInsights(clean, { now: NOW }).total, 0);
  const candidates = [
    { candidateId: 'c1', kind: 'repeat', category: 'understand', basis: ['e1'], status: 'pending', text: '你最近反复提到「我住在哪个城市」' },
    { candidateId: 'c2', kind: 'repeat', category: 'understand', basis: ['e2'], status: 'pending', text: '你最近反复提到「你好」' },
    { candidateId: 'c3', kind: 'change', category: 'understand', basis: ['e3'], status: 'pending', text: '你对「被检索的记忆」的说法变过 17 次' },
    { candidateId: 'c4', kind: 'repeat', category: 'understand', basis: [], status: 'pending', text: '好久没听你提「people」了' },
  ];
  const insights = [
    { topic: '一分钟后提醒我', type: 'theme', sources: [{ id: 'plan-1', type: 'task', text: '一分钟后提醒我' }] },
    { topic: '开会', sources: [{ id: 'plan-2', type: 'task', text: '明天10点提醒我开会，会议主题是GA26界面测试' }] },
  ];
  const d = evaluateInsights({ insights, candidates, fixtureMode: true }, { now: NOW });
  const byRule = (r) => d.violations.filter((v) => v.rule === r).length;
  assert.ok(byRule('candidate_topic_noise') >= 4, '4 noisy candidates (incl people meta label)');
  assert.ok(byRule('low_quality_insight_topic') >= 1);
  assert.ok(byRule('insight_source_polluted') >= 1);
  assert.ok(byRule('insight_missing_type') >= 1);
  assert.ok(byRule('candidate_missing_source_or_type') >= 1);
});

// ---------- tasks ----------
test('tasks_hygiene: clean=0；重复/冲突/测试/长期逾期 各自命中；归一化「去取快递=取快递」', () => {
  const fx = cleanFx();
  const clean = { tasks: fx.tasks, fixtureMode: true, coverage: { tasks: { complete: true } } };
  assert.equal(evaluateTasks(clean, { now: NOW }).total, 0);
  const tasks = [
    ...fx.tasks,
    { id: 'q1', name: '交季度报告', title: '交季度报告', status: 'succeeded', taskType: 'plan', disposition: null, dueAt: Date.parse('2026-12-17T10:00:00Z'), ownerId: OWNER },
    { id: 'q2', name: '交季度报告', title: '交季度报告', status: 'succeeded', taskType: 'plan', disposition: null, dueAt: Date.parse('2026-12-20T10:00:00Z'), ownerId: OWNER },
    { id: 'sleep1', name: '睡觉', title: '睡觉', status: 'succeeded', taskType: 'plan', disposition: null, dueAt: Date.parse('2026-12-16T10:00:00Z'), ownerId: OWNER },
    { id: 'sleep2', name: '睡觉', title: '睡觉', status: 'succeeded', taskType: 'plan', disposition: null, dueAt: null, ownerId: OWNER },
    { id: 'p1', name: '取快递', title: '取快递', status: 'succeeded', taskType: 'plan', disposition: null, dueAt: Date.parse('2026-12-16T10:00:00Z'), ownerId: OWNER },
    { id: 'p2', name: '去取快递', title: '去取快递', status: 'succeeded', taskType: 'plan', disposition: null, dueAt: Date.parse('2026-12-18T10:00:00Z'), ownerId: OWNER },
    { id: 'test1', name: '回归测试·交材料', title: '回归测试·交材料', status: 'queued', taskType: 'plan', disposition: null, ownerId: OWNER },
    { id: 'old1', name: '跟王总开会', title: '跟王总开会', status: 'succeeded', taskType: 'plan', disposition: 'pending', dueAt: Date.parse('2026-12-01T02:00:00Z'), ownerId: OWNER },
    { id: 'ignored-old', name: '已忽略旧任务', title: '已忽略旧任务', status: 'succeeded', taskType: 'plan', disposition: 'ignored', dueAt: Date.parse('2026-11-01T02:00:00Z'), ownerId: OWNER },
  ];
  const a = analyzeTasks(tasks, NOW);
  assert.equal(a.testTasks.length, 1);
  assert.ok(a.duplicateGroups.some((g) => g.key === normalizeTaskTitle('交季度报告') && g.conflict));
  assert.ok(a.duplicateGroups.some((g) => g.key === normalizeTaskTitle('取快递') && g.conflict), '去取快递/取快递 normalized');
  assert.equal(a.duplicateGroups.length, 3);
  assert.equal(a.conflictGroups.length, 2);
  assert.equal(a.overdueCount, 1);
  const d = evaluateTasks({ tasks, fixtureMode: true, coverage: { tasks: { complete: true } } }, { now: NOW });
  const rules = new Set(d.violations.map((v) => v.rule));
  for (const r of ['test_or_seed_tasks', 'duplicate_task_group', 'conflict_due_group']) assert.ok(rules.has(r), 'missing ' + r);
  assert.ok(!rules.has('long_overdue_tasks'), 'long overdue is advisory per §5 threshold, not a gate violation');
  assert.equal(d.warnings.length, 1);
  assert.equal(d.warnings[0].rule, 'long_overdue_tasks');
  assert.equal(d.stats.overdueAdvisory.gateRequired, false);
  assert.equal(d.stats.overdue, 1);
  assert.ok(d.violations.some((v) => v.rule === 'duplicate_task_group' && /交季度报告/.test(v.title)));
  assert.ok(d.violations.some((v) => v.rule === 'conflict_due_group' && /交季度报告/.test(v.title)));
});

test('tasks test detection: 与产品 isTestTask 同口径（标题+描述+result.sourceText）→ 标题正常的测试任务不能漏报（防假绿）', async () => {
  const { analyzeTasks, isTestTaskLike } = await import('./lib/tasks.mjs');
  const tasks = [
    // 标题像正常任务，但描述是 GA26 测试 → 产品 isTestTask=true（R7.1 V2 实测漏报样例）
    { id: 't-ga26', name: '开会', title: '开会', description: '会议主题是GA26界面测试', status: 'succeeded', taskType: 'plan', disposition: null, dueAt: null, ownerId: OWNER },
    // 标题正常，描述带「一分钟后提醒我」→ 测试
    { id: 't-min', name: '行动清单（4 项）', title: '行动清单（4 项）', description: '明天10点提醒我开会…一分钟后提醒我…', status: 'succeeded', taskType: 'plan', disposition: null, dueAt: null, ownerId: OWNER },
    // 标题+描述都正常 → 不是测试
    { id: 't-legit', name: '跟李总开会', title: '跟李总开会', description: '明天下午三点和李总开会', status: 'succeeded', taskType: 'plan', disposition: null, dueAt: null, ownerId: OWNER },
    { id: 't-src', name: '整理材料', title: '整理材料', description: '普通任务', status: 'succeeded', taskType: 'plan', disposition: null, dueAt: null, ownerId: OWNER, result: { sourceText: '帮我跑一下验收清单' } },
  ];
  assert.equal(isTestTaskLike(tasks[0]), true, 'GA26 in description must be test');
  assert.equal(isTestTaskLike(tasks[1]), true, '一分钟后 in description must be test');
  assert.equal(isTestTaskLike(tasks[2]), false);
  assert.equal(isTestTaskLike(tasks[3]), true, 'result.sourceText test marker must be test');
  const a = analyzeTasks(tasks, NOW);
  assert.deepEqual(a.testTasks.map((t) => t.id).sort(), ['t-ga26', 't-min', 't-src']);
  const d = evaluateTasks({ tasks, fixtureMode: true, coverage: { tasks: { complete: true } } }, { now: NOW });
  const tv = d.violations.filter((v) => v.rule === 'test_or_seed_tasks');
  assert.equal(tv.length, 1);
  assert.equal(tv[0].count, 3);
  assert.ok(tv[0].evidence.items.some((i) => i.id === 't-ga26' && /GA26界面测试/.test(i.description)));
  assert.ok(tv[0].evidence.items.some((i) => i.id === 't-min' && /一分钟后/.test(i.description)));
  // 清理这两类测试任务后 → test=0（与 final3 同样场景）
  const cleaned = tasks.filter((t) => !['t-ga26', 't-min', 't-src'].includes(t.id));
  const d2 = evaluateTasks({ tasks: cleaned, fixtureMode: true, coverage: { tasks: { complete: true } } }, { now: NOW });
  assert.equal(d2.total, 0);
  assert.equal(d2.stats.testOrSeed, 0);
});

// ---------- materials ----------
test('materials_quality: spec 截胡探针（stub 返回 proposal → 红）；clean 产物 0；重复来源/空节/无关源/缺口>3/未列 manifest 分别红', () => {
  const fx = cleanFx();
  const baseStore = { artifacts: fx.artifacts, tasks: fx.tasks, facts: fx.facts, fixtureMode: true };
  const cleanRouter = { workArtifactSpec: () => null };
  assert.equal(evaluateMaterials(baseStore, { router: cleanRouter, now: NOW }).total, 0);
  const hijackRouter = { workArtifactSpec: (t) => (t === '做一份客户提案' ? { kind: 'document', template: 'proposal' } : null) };
  const dh = evaluateMaterials(baseStore, { router: hijackRouter, now: NOW });
  const h = dh.violations.filter((v) => v.rule === 'spec_hijack');
  assert.equal(h.length, 1);
  assert.match(h[0].title, /做一份客户提案/);
  // repeated source
  const a = clone(fx.artifacts[0]);
  a.sections = [{ id: 'body', kind: 'text', title: '正文', sourceRefs: ['task-t1', 'fact-clean-1'] }, { id: 'extra', kind: 'text', title: '补充', sourceRefs: ['fact-clean-1'] }];
  let d = evaluateMaterials({ ...baseStore, artifacts: [a] }, { router: cleanRouter, now: NOW });
  assert.ok(d.violations.some((v) => v.rule === 'repeated_source'));
  // empty section (unacknowledged) + gap overflow
  const b = clone(fx.artifacts[0]);
  b.sections = [...b.sections, { id: 'empty-1', kind: 'text', title: '空节', sourceRefs: [] }];
  b.gaps = [{ sectionId: 'a', need: '1' }, { sectionId: 'b', need: '2' }, { sectionId: 'c', need: '3' }, { sectionId: 'd', need: '4' }];
  d = evaluateMaterials({ ...baseStore, artifacts: [b] }, { router: cleanRouter, now: NOW });
  assert.ok(d.violations.some((v) => v.rule === 'empty_section'));
  assert.ok(d.violations.some((v) => v.rule === 'gap_concentration'));
  // declared gap is NOT an empty section
  const b2 = clone(fx.artifacts[0]);
  b2.sections = [...b2.sections, { id: 'risks', kind: 'risks', title: '风险', sourceRefs: [] }];
  b2.gaps = [{ sectionId: 'risks', need: '需要你确认风险' }];
  d = evaluateMaterials({ ...baseStore, artifacts: [b2] }, { router: cleanRouter, now: NOW });
  assert.equal(d.violations.filter((v) => v.rule === 'empty_section').length, 0);
  // unrelated source
  const c = clone(fx.artifacts[0]);
  c.sources = [...c.sources, { type: 'memory', id: 'fact-clean-1', label: '我周五要交方案，顺便帮我建个任务提醒我周四晚上检查一下' }];
  c.sourcesCount = 3;
  d = evaluateMaterials({ ...baseStore, artifacts: [c] }, { router: cleanRouter, now: NOW });
  assert.ok(d.violations.some((v) => v.rule === 'unrelated_source'));
  // unlisted ref + manifest mismatch
  const e = clone(fx.artifacts[0]);
  e.sections[0].sourceRefs.push('task-not-listed');
  e.sourcesCount = 5;
  d = evaluateMaterials({ ...baseStore, artifacts: [e] }, { router: cleanRouter, now: NOW });
  assert.ok(d.violations.some((v) => v.rule === 'unlisted_source_ref'));
  assert.ok(d.violations.some((v) => v.rule === 'source_manifest_mismatch'));
  assert.ok(overlaps('我周五要交方案', bigramSet('带豆包去洗澡 · 周报')) === 0);
});

test('materials D3/D1 legacy: 被存活 artifact 引用保留的 meta_test 来源（fact-9046 类）不按普通无关源报；其他无关源照报', () => {
  const fx = cleanFx();
  const meta = { factId: 'fact-accept-legacy', actor: OWNER, text: '验收任务a5be3a开会', type: 'fact' };
  const facts = [...fx.facts, meta];
  const art = clone(fx.artifacts[0]);
  art.sources = [...art.sources, { type: 'memory', id: 'fact-accept-legacy', factId: 'fact-accept-legacy', label: '验收任务a5be3a开会' }];
  art.sourcesCount = 3;
  art.sections[0].sourceRefs = [...art.sections[0].sourceRefs, 'fact-accept-legacy'];
  const cleanRouter = { workArtifactSpec: () => null };
  const d = evaluateMaterials({ artifacts: [art], tasks: fx.tasks, facts, fixtureMode: true }, { router: cleanRouter, now: NOW });
  assert.equal(d.violations.filter((v) => v.rule === 'unrelated_source').length, 0);
  assert.equal(d.stats.legacySourceSkipped.length, 1);
  // 再加一个真正无关的普通 memory 源 → 仍报 unrelated
  const art2 = clone(art);
  art2.sources.push({ type: 'memory', id: 'fact-clean-1', label: '我周五要交方案，顺便帮我建个任务提醒我周四晚上检查一下' });
  art2.sourcesCount = 4;
  const d2 = evaluateMaterials({ artifacts: [art2], tasks: fx.tasks, facts, fixtureMode: true }, { router: cleanRouter, now: NOW });
  const un = d2.violations.filter((v) => v.rule === 'unrelated_source');
  assert.equal(un.length, 1);
  assert.ok(un[0].evidence.unrelated.some((u) => /周五要交方案/.test(u.label)));
  assert.ok(!un[0].evidence.unrelated.some((u) => u.id === 'fact-accept-legacy'));
});

// ---------- feed ----------
test('feed_truth: 旧 aiWanted 二值过滤 + 假标签 → label_overclaim 红；标签诚实 → 绿', async () => {
  const fx = cleanFx();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-feed-test-'));
  try {
    fs.mkdirSync(path.join(tmp, 'server/tomorrow'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'server/tomorrow/x9Feed.js'), FROZEN_OLD_X9FEED);
    const store = { x9feed: fx.x9feed, fixtureMode: true, base: null };
    const bad = await evaluateFeed(store, { root: tmp, publicFiles: { 'public/js/tomorrow-chat.js': 'var menu={desc:"按你的指示筛的资讯"}; var toast="版块说明已保存，下次按新指示筛";\n' }, now: NOW });
    assert.equal(bad.violations.filter((v) => v.rule === 'feed_label_overclaim').length, 2);
    assert.equal(bad.stats.probe.ok, true);
    assert.equal(bad.stats.probe.promptFiltered, false);
    assert.ok(bad.stats.probe.nonStock.length >= 1);
    const good = await evaluateFeed(store, { root: tmp, publicFiles: { 'public/js/tomorrow-chat.js': 'var menu={desc:"AI 资讯"}; var toast="已保存";\n' }, now: NOW });
    assert.equal(good.total, 0);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

// ---------- source truth ----------
test('source_truth: 假 active（device/mcp 无计数）→ 红；真实 active（itemCount>0/lastCollectedAt）与注明演示的 mock → 绿', () => {
  const fx = cleanFx();
  const clean = { sources: fx.sources, collectStatus: fx.collectStatus, fixtureMode: true, businessDate: '2026-12-15' };
  assert.equal(evaluateSources(clean, { now: NOW }).total, 0);
  const bad = clone(clean);
  bad.sources = bad.sources.map((s) => (s.id === 'device' ? { ...s, status: 'active', kind: 'h5', itemCount: 0, lastCollectedAt: null } : s));
  bad.sources.push({ id: 'mcp', name: 'MCP', kind: 'h5', status: 'active', capabilities: ['read'], note: '', itemCount: 0, lastCollectedAt: null });
  bad.collectStatus = { ...bad.collectStatus, activeSources: 4, reservedSources: 0 };
  const d = evaluateSources(bad, { now: NOW });
  const vs = d.violations.filter((v) => v.rule === 'active_without_evidence');
  assert.deepEqual(vs.map((v) => v.evidence.sourceId).sort(), ['device', 'mcp']);
  assert.equal(d.stats.activeWithoutEvidence.length, 2);
  // 假 active 但 itemCount>0 → 有真实证据，可 active
  bad.sources = bad.sources.map((s) => (s.id === 'device' ? { ...s, itemCount: 2, lastCollectedAt: NOW } : s));
  const d2 = evaluateSources(bad, { now: NOW });
  assert.equal(d2.violations.filter((v) => v.rule === 'active_without_evidence').length, 1);
});

// ---------- cross reads ----------
test('cross_reads: clean=0；缺 origin / trace 来源 available=false / 列表丢 origin / sourceRefs 查无对象 → 红', () => {
  const fx = cleanFx();
  const a = fx.artifacts[0];
  const traceFor = (art, { unavailable = [] } = {}) => ({ [art.hash]: { status: 200, body: { object: 'workTrace', artifacts: [{ hash: art.hash, title: art.title, sourcesCount: art.sourcesCount, gaps: art.gaps }], sources: (art.sources || []).map((s) => ({ ref: s.id, type: s.type, id: s.id, label: s.label, available: !unavailable.includes(s.id) })) } } });
  const mk = (o = {}) => ({ artifacts: o.artifacts ?? fx.artifacts, facts: fx.facts, tasks: fx.tasks, projects: [], traces: o.traces ?? traceFor(a), coverage: { trace: { complete: true } }, fixtureMode: true, apiArtifacts: o.apiArtifacts ?? null, root: WORKTREE });
  const ctx = { root: WORKTREE, now: NOW };
  assert.equal(evaluateCrossReads(mk(), ctx).total, 0);
  const noOrigin = clone(a); noOrigin.origin = null;
  assert.ok(evaluateCrossReads(mk({ artifacts: [noOrigin], traces: traceFor(noOrigin) }), ctx).violations.some((v) => v.rule === 'artifact_origin_missing'));
  const unav = evaluateCrossReads(mk({ traces: traceFor(a, { unavailable: ['task-t1'] }) }), ctx);
  assert.ok(unav.violations.some((v) => v.rule === 'trace_unavailable_source_ref'));
  const api = evaluateCrossReads(mk({ apiArtifacts: [{ ...a, origin: null }] }), ctx);
  assert.ok(api.violations.some((v) => v.rule === 'artifact_list_origin_dropped'));
  const dangling = clone(a); dangling.sources = [...dangling.sources, { type: 'task', id: 'task-ghost', label: '带豆包去洗澡 ghost' }]; dangling.sourcesCount = 3; dangling.sections[0].sourceRefs.push('task-ghost');
  const dd = evaluateCrossReads(mk({ artifacts: [dangling], traces: traceFor(dangling) }), ctx);
  assert.ok(dd.violations.some((v) => v.rule === 'source_ref_unresolved'));
});

test('routes(A4 契约): sourceRefs 支持 {type,id,label} 对象；starter 通用起步可空 refs；非 starter 空/dangling 仍红', async () => {
  const { evaluateRoutes } = await import('./lib/rules.mjs');
  const router = {
    routeIntent: (t) => (/可视化/.test(t) ? { intent: 'document', target: 'documents.generate' } : { intent: 'chat', target: 'chat.plain' }),
    composerRoute: () => ({ route: 'chat' }),
  };
  const baseStore = {
    tasks: [{ id: 'task-t1' }], facts: [{ factId: 'fact-1' }], artifacts: [], projects: [], events: [], pending: [], asks: [],
    conversations: [{ id: 'conv-1', title: '主对话' }], x9: null, skills: [], fixtureMode: true, base: null, suggestionProbe: { available: true },
    suggestions: [
      { id: 's1', text: '把今天的安排做成可视化页', sourceRefs: [{ type: 'task', id: 'task-t1', label: '任务·带豆包去洗澡' }], starter: false, personalized: true },
      { id: 's2', text: '先记一件今天想做的事', kind: 'starter', starter: true, grounded: false, personalized: false, sourceRefs: [] },
      { id: 's3', text: '整理今天的安排', sourceRefs: [{ type: 'conversation', id: 'conv-1', label: '对话·主对话' }] },
    ],
  };
  const ctx = { router, staticScan: { candidates: [] }, root: WORKTREE, now: NOW };
  const ok = await evaluateRoutes(baseStore, ctx);
  assert.equal(ok.violations.filter((v) => v.rule.startsWith('suggestion_')).length, 0, JSON.stringify(ok.violations.map((v) => v.rule)));
  const badStore = { ...baseStore, suggestions: [{ id: 's4', text: '把今天的安排做成可视化页', sourceRefs: [] }, { id: 's5', text: '整理今天的安排', sourceRefs: [{ type: 'task', id: 'task-ghost' }] }] };
  const bad = await evaluateRoutes(badStore, ctx);
  assert.equal(bad.violations.filter((v) => v.rule === 'suggestion_missing_source_refs').length, 1);
  assert.equal(bad.violations.filter((v) => v.rule === 'suggestion_dangling_source_ref').length, 1);
});

test('E1 env gate: prod-like snapshot 通过；缺 FEED_BATCHES / CARD_SCHEMA_V2=0 → fail（Gate 直接 fail）', async () => {
  const { buildExpected, checkEnvGate } = await import('./env-snapshot.mjs');
  const exp = buildExpected({ root: WORKTREE });
  const env = { ...exp.switches, ...exp.critical };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-env-'));
  try {
    const p = path.join(tmp, 'env.json');
    const write = (o) => fs.writeFileSync(p, JSON.stringify({ schemaVersion: 'today-align-env-snapshot-v1', keys: o }));
    write(env);
    let r = await checkEnvGate({ root: WORKTREE, envSnapshotPath: p, base: null });
    assert.equal(r.status, 'pass', JSON.stringify(r.failures.slice(0, 5)));
    assert.ok(r.checks.some((c) => c.name === 'critical:FEED_BATCHES' && c.pass));
    const noFeed = { ...env }; delete noFeed.FEED_BATCHES; write(noFeed);
    r = await checkEnvGate({ root: WORKTREE, envSnapshotPath: p, base: null });
    assert.equal(r.status, 'fail');
    assert.ok(r.failures.some((f) => /critical_missing:FEED_BATCHES/.test(f)), JSON.stringify(r.failures.slice(0, 4)));
    write({ ...env, CARD_SCHEMA_V2: '0' });
    r = await checkEnvGate({ root: WORKTREE, envSnapshotPath: p, base: null });
    assert.equal(r.status, 'fail');
    assert.ok(r.failures.some((f) => /critical_mismatch:CARD_SCHEMA_V2/.test(f)));
    // 无快照 → fail（不能靠 live flags 自证全部生产开关）
    r = await checkEnvGate({ root: WORKTREE, envSnapshotPath: path.join(tmp, 'missing.json'), base: null });
    assert.equal(r.status, 'fail');
    assert.ok(r.failures.some((f) => /missing env snapshot/.test(f)));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('D1 conditional fact.workRefs: 只工作引用事实必达；未引用 facts informational；不造 workRef', async () => {
  const { computeD1FactWorkRefs } = await import('./audit.mjs');
  const fx = cleanFx();
  let d = computeD1FactWorkRefs({ facts: fx.facts, artifacts: fx.artifacts, tasks: fx.tasks });
  assert.equal(d.requiredCount, 1, 'fact-clean-1 referenced by artifact sources/sections');
  assert.equal(d.coveredCount, 1);
  assert.equal(d.informationalCount, 0);
  assert.equal(d.verified, true);
  // 加一条无工作关联的普通事实（爸爸钓鱼/家庭偏好类）→ informational，不要求 workRef，不计违规
  const facts2 = [...fx.facts, { factId: 'fact-family-1', actor: OWNER, text: '用户的爸爸喜欢钓鱼，周末常去城郊的湖。', type: 'fact' }];
  d = computeD1FactWorkRefs({ facts: facts2, artifacts: fx.artifacts, tasks: fx.tasks });
  assert.equal(d.requiredCount, 1);
  assert.equal(d.coveredCount, 1);
  assert.equal(d.informationalCount, 1);
  assert.equal(d.verified, true);
  assert.ok(!('fact-family-1' in d.workRefs), 'informational fact must not get fabricated workRef');
  // 被工作对象引用但 fact 已不存在（curate 误归档）→ dangling → verified false
  d = computeD1FactWorkRefs({ facts: fx.facts.filter((f) => f.factId !== 'fact-clean-1'), artifacts: fx.artifacts, tasks: fx.tasks });
  assert.equal(d.verified, false);
  assert.ok(d.danglingWorkRefFacts.includes('fact-clean-1'));
});

test('domain registry: 10 域（9 内容域 + cross_reads）都在 DOMAIN_ORDER', () => {
  assert.deepEqual(DOMAIN_ORDER, ['static_surfaces', 'routes', 'brief_consistency', 'facts_hygiene', 'insights_quality', 'tasks_hygiene', 'materials_quality', 'feed_truth', 'source_truth', 'cross_reads']);
});
