// Today-Align v1 · domain rules (real checks; no always-pass, no hiding unfixed items in allowlist)
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  P0, P1, classifyFact, isLowQualityText, isSystemOrTestText, TEST_FACT_RE, SYSTEM_OUTCOME_RE, DEV_META_RE,
  quotedTopics, clip, normText, bigramSet, overlaps, isOpenTask, taskTitle, isTestTitle, normalizeTaskTitle,
  stableStringify, businessDateOf, dayRangeOf,
} from './common.mjs';
import { analyzeTasks, isPendingLike } from './tasks.mjs';
import { sourceTruthViolations, annotateSources } from './collect.mjs';

export const DOMAIN_META = Object.freeze({
  static_surfaces: { title: '静态提示面（public/**）', standard: 'T3/T5', weight: 12 },
  routes: { title: '建议句路由合法性', standard: 'T6', weight: 10 },
  brief_consistency: { title: '简报/今日批次/任务同源一致', standard: 'T1', weight: 14 },
  facts_hygiene: { title: '事实分型与「懂你」层清洁', standard: 'T2', weight: 14 },
  insights_quality: { title: '照见/重要发现质量', standard: 'T2/P1-C', weight: 10 },
  tasks_hygiene: { title: '任务重复/冲突/测试/逾期', standard: 'T1/P1-C', weight: 12 },
  materials_quality: { title: '活材料质量与模板截胡', standard: 'T4', weight: 14 },
  feed_truth: { title: '动态资讯标签与实现一致', standard: 'T5', weight: 6 },
  source_truth: { title: '数据源 active 真实性', standard: 'T5', weight: 6 },
  cross_reads: { title: '跨读口/来源可追溯一致', standard: 'T7', weight: 8 },
});

export const DOMAIN_ORDER = ['static_surfaces', 'routes', 'brief_consistency', 'facts_hygiene', 'insights_quality', 'tasks_hygiene', 'materials_quality', 'feed_truth', 'source_truth', 'cross_reads'];

const SEV_PENALTY = { p0: 25, p1: 10, p2: 4 };
function scoreOf(violations) {
  const penalty = violations.reduce((n, v) => n + (v.penalty != null ? v.penalty : (SEV_PENALTY[v.severity] || 10)), 0);
  return Math.max(0, Math.round(100 - Math.min(100, penalty)));
}

export function makeDomain(name, violations, coverage, stats = {}, extra = {}) {
  const meta = DOMAIN_META[name];
  const vs = violations.slice().sort((a, b) => String(a.severity).localeCompare(String(b.severity)) || String(a.id).localeCompare(String(b.id)));
  const p0 = vs.filter((v) => v.severity === P0).length;
  const p1 = vs.filter((v) => v.severity === P1).length;
  const cov = coverage || { mode: 'unknown', complete: true, missing: [] };
  const dom = {
    name, title: meta.title, standard: meta.standard, weight: meta.weight,
    total: vs.length, p0, p1, violations: vs, score: scoreOf(vs),
    coverage: { mode: cov.mode || 'unknown', complete: cov.complete !== false, missing: cov.missing || [], ...(cov.note ? { note: cov.note } : {}) },
    stats, ...extra,
  };
  return dom;
}

// ============================================================================
// routes
// ============================================================================
const TASK_PROBES = ['明天下午三点提醒我开会', '下周三下午两点提醒我交季度报告'];

export function routeCategoryOf(text) {
  const s = String(text || '');
  // 具体提醒/待办句（有「提醒我」等真实对象）→ 真任务/提醒，仍须 plan/event；先于「报告/方案」等文档词判定。
  if (/提醒我|待办提醒/.test(s)) return 'true_task';
  if (/可视化|看板|时间线|仪表盘|一张图|报告页/.test(s)) return 'visual';
  if (/复盘/.test(s)) return 'retro';
  // 「整理安排/整理任务/梳理日程/列个待办」才是 organizer；「整理成表格/会议纪要/文档」是文档产出。
  if (/(?:整理|梳理).{0,10}(?:安排|任务|日程|待办|清单)|帮我整理今天|列个待办|待办计划|帮我记一下.*待办/.test(s)) return 'organize';
  if (/评审/.test(s)) return 'review';
  if (/提案文档|提案|生成.{0,8}(?:提案|文档|周报|报告)|周报|报告|纪要|文档|表格|邮件/.test(s)) return 'doc';
  // 「设个定时提醒」只是打开提醒表单的技能入口，不是具体任务句 → other（chat 合法）。
  return 'other';
}

export function judgeRoute(text, ri, cr, category = null) {
  const cat = category || routeCategoryOf(text);
  const intent = ri && ri.intent;
  const target = ri && ri.target;
  const route = cr && cr.route;
  const toPlan = route === 'plan' || intent === 'task' || target === 'tasks.create';
  if (cat === 'visual') {
    if (toPlan) return { illegal: true, why: `visual 句被路由到 plan/task（routeIntent=${intent}/${target}, composerRoute=${route}）` };
    if (!(intent === 'document' || intent === 'chat')) return { illegal: true, why: `visual 句应走 document/page 或 chat（实际 ${intent}/${target}）` };
    if (!(route === 'chat' || route === 'document')) return { illegal: true, why: `composerRoute 应为 chat/document（实际 ${route}）` };
    return { illegal: false, cat };
  }
  if (cat === 'organize' || cat === 'retro') {
    if (toPlan) return { illegal: true, why: `${cat} 句被路由到 plan/task（routeIntent=${intent}/${target}, composerRoute=${route}）` };
    if (intent !== 'chat') return { illegal: true, why: `${cat} 句应走 chat（实际 ${intent}/${target}）` };
    if (route !== 'chat') return { illegal: true, why: `${cat} 句 composerRoute 应为 chat（实际 ${route}）` };
    return { illegal: false, cat };
  }
  if (cat === 'review' || cat === 'doc') {
    if (toPlan) return { illegal: true, why: `${cat} 句被路由到 plan/task（routeIntent=${intent}/${target}, composerRoute=${route}）` };
    return { illegal: false, cat };
  }
  if (cat === 'true_task') {
    if (!(route === 'plan' || ['task', 'event', 'routine'].includes(intent))) {
      return { illegal: true, why: `真任务/提醒应走 plan（或 event/task 路由），实际 routeIntent=${intent}/${target}, composerRoute=${route}` };
    }
    return { illegal: false, cat };
  }
  return { illegal: false, cat };
}

export async function evaluateRoutes(store, ctx) {
  const router = ctx.router;
  const violations = [];
  const coverageMissing = [];
  if (!router) {
    return makeDomain('routes', [], { mode: 'none', complete: false, missing: ['intentRouter import failed'] }, {});
  }
  // 聊天层第二判定：reply.js 对「显式待办句」会在 composerRoute=chat 时改走 task（ak7-task-explicit）。
  // 只读 import 纯函数 deterministicTaskEligible 做交叉核对（不调用 /api/chat、不写 store）。
  let chatLayerEligible = null;
  let chatLayerInfo = { available: false };
  try {
    const rp = path.join(ctx.root, 'server/tomorrow/chat/reply.js');
    if (fs.existsSync(rp)) {
      const rm = await import(pathToFileURL(rp).href);
      if (typeof rm.deterministicTaskEligible === 'function') {
        chatLayerEligible = rm.deterministicTaskEligible;
        chatLayerInfo = { available: true, note: 'deterministicTaskEligible imported (chat layer override ak7-task-explicit)' };
      }
    }
  } catch (e) { chatLayerInfo = { available: false, error: String((e && e.message) || e).slice(0, 140) }; }
  if (!chatLayerInfo.available && !store.fixtureMode) coverageMissing.push('chat_layer deterministicTaskEligible probe');
  const candidates = [];
  for (const c of ctx.staticScan.candidates || []) {
    candidates.push({ text: c.text, source: 'static', surfaces: c.surfaces, occurrences: c.occurrences });
  }
  // skills starter: 与 public/tomorrow-v4.js 的 starter(sk) 同规则
  if (Array.isArray(store.skills)) {
    for (const sk of store.skills) {
      if (!sk || sk.enabled === false) continue;
      const ex = (sk.examples && sk.examples[0]) || '';
      const cut = ex.search(/[：:]/);
      const text = cut > 0 ? ex.slice(0, cut + 1) : (ex || ('帮我' + (sk.name || '')));
      if (text) candidates.push({ text, source: 'skills_api', surfaces: ['skills_starter'], skillId: sk.id || null });
    }
  } else {
    coverageMissing.push('skills_api (no --base; starter candidates unavailable)');
  }
  // dynamic suggestions
  const dynAvailable = Array.isArray(store.suggestions);
  if (!dynAvailable) {
    if (store.suggestionProbe && store.suggestionProbe.available === false) {
      // 真实缺口：T3/T6 要求动态建议，before 未实现 → 记为违规（不是豁免）
      violations.push({
        id: 'routes:dynamic_suggestions_missing', domain: 'routes', rule: 'dynamic_suggestions_missing', severity: P1,
        title: '动态建议读口缺失（/api/tomorrow/suggestions 404）',
        message: '当前只有静态候选句；T3/T6 要求按当前 signals 动态生成 3–5 条并带真实 sourceRefs',
        evidence: store.suggestionProbe,
        suggestion: '实现 /api/tomorrow/suggestions（A4）并替换静态灵感/快捷；audit 将逐条校验 route + sourceRefs',
      });
    } else if (!store.fixtureMode) {
      coverageMissing.push('suggestions_api (no --base; dynamic suggestions unavailable)');
    }
  } else {
    for (const it of store.suggestions) {
      const text = it && (it.text || it.sentence || it.prompt || it.title);
      if (!text) continue;
      candidates.push({ text: String(text), source: 'suggestions_api', item: it });
    }
  }
  // 真任务/提醒探针（保证修正路由时没有把真任务打回 chat）
  for (const p of TASK_PROBES) candidates.push({ text: p, source: 'true_task_probe', surfaces: ['true_task_probe'] });

  const validRefs = new Set();
  for (const f of store.facts) if (f.factId) validRefs.add(f.factId);
  for (const t of store.tasks) if (t.id) validRefs.add(t.id);
  for (const a of store.artifacts) { if (a.hash) validRefs.add(a.hash); if (a.docId) validRefs.add(a.docId); }
  for (const p of store.projects) if (p.id) validRefs.add(p.id);
  for (const e of store.events) if (e.id) validRefs.add(e.id);
  for (const p of store.pending || []) if (p && p.id) validRefs.add(String(p.id));
  for (const a of store.asks || []) if (a && a.askId) validRefs.add(String(a.askId));
  for (const c of store.conversations || []) if (c && c.id) validRefs.add(String(c.id));
  validRefs.add('main');
  for (const k of ['activities', 'ideas', 'library']) for (const x of ((store.x9 && store.x9[k]) || [])) if (x && x.id) validRefs.add(String(x.id));
  // sourceRefs 必须指向 owner 数据中真实存在的对象（metric:* 为派生统计，放行）。
  // 仅看前缀不算有效：task-does-not-exist 这类 dangling 必须被抓住。
  const schemeOk = (ref) => String(ref).startsWith('metric:') || validRefs.has(String(ref));

  const seen = new Set();
  const checks = [];
  for (const c of candidates) {
    const key = `${c.source}:${c.text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    let ri = null, cr = null, err = null;
    try { ri = router.routeIntent(c.text); cr = router.composerRoute(c.text); } catch (e) { err = String((e && e.message) || e).slice(0, 160); }
    if (err) {
      violations.push({ id: `routes:eval_error:${c.text.slice(0, 20)}`, domain: 'routes', rule: 'route_eval_error', severity: P0, title: `候选句路由评估失败「${clip(c.text, 28)}」`, message: err, text: c.text, source: c.source });
      continue;
    }
    const verdict = judgeRoute(c.text, ri, cr);
    const check = {
      text: c.text, source: c.source, surfaces: c.surfaces || [], category: verdict.cat,
      routeIntent: { intent: ri.intent, target: ri.target, reasonCode: ri.reasonCode || null },
      composerRoute: { route: cr.route, target: cr.target || null }, legal: !verdict.illegal, why: verdict.why || null,
      occurrences: c.occurrences || undefined,
    };
    checks.push(check);
    if (verdict.illegal) {
      violations.push({
        id: `routes:illegal_route:${c.text.slice(0, 24)}`, domain: 'routes', rule: 'illegal_route', severity: P0,
        title: `建议句路由非法「${clip(c.text, 28)}」`,
        message: verdict.why,
        text: c.text, source: c.source, category: verdict.cat,
        evidence: { routeIntent: check.routeIntent, composerRoute: check.composerRoute, occurrences: c.occurrences || undefined },
        suggestion: 'visual/organize/retro 不得 plan/task（整理/复盘→chat）；真任务/提醒仍须 plan/event',
      });
    }
    // 聊天层实际意图交叉核对：organizer/doc/visual 句若 composer/routeIntent 都 chat，但聊天层 deterministicTaskEligible=true
    // → /api/chat 实际会落 task（如「给这件事列个待办计划」），与「整理/待办计划→chat」口径不一致。
    if (chatLayerEligible && check.composerRoute.route === 'chat' && check.routeIntent.intent === 'chat' && ['organize', 'retro', 'review', 'doc', 'visual'].includes(verdict.cat)) {
      let eligible = false;
      try { eligible = chatLayerEligible(c.text) === true; } catch { eligible = false; }
      if (eligible) {
        check.chatLayer = { deterministicTaskEligible: true };
        violations.push({
          id: `routes:chat_layer_route_mismatch:${c.text.slice(0, 24)}`, domain: 'routes', rule: 'chat_layer_route_mismatch', severity: P0,
          title: `聊天层把建议句「${clip(c.text, 28)}」改路由到 task（composer/routeIntent=chat）`,
          message: 'composerRoute=chat、routeIntent=chat，但聊天层 deterministicTaskEligible=true → /api/chat 实际以 ak7-task-explicit 落 task；应走 chat（待办计划由对话处理，不应直接建任务）',
          text: c.text, source: c.source, category: verdict.cat,
          evidence: { composerRoute: check.composerRoute, routeIntent: check.routeIntent, deterministicTaskEligible: true },
          suggestion: '让聊天层显式待办判定与 composerRoute/routeIntent 同一口径（organizer/待办计划句 → chat），或补充分类澄清再建任务',
        });
      }
    }
    if (c.source === 'suggestions_api') {
      const it = c.item || {};
      const rawRefs = Array.isArray(it.sourceRefs) ? it.sourceRefs : (Array.isArray(it.sources) ? it.sources : []);
      // A4 sourceRefs 形如 {type,id,label}（也兼容字符串/旧 {id}）；starter 通用起步按契约可 sourceRefs:[]（不假装个性化，不校验来源）。
      const refIds = rawRefs.map((r) => (typeof r === 'string' ? r : (r && (r.id || r.ref || r.factId || r.memoryId || r.hash || r.taskId)) || '')).filter(Boolean).map(String);
      const isStarter = it.starter === true || it.kind === 'starter' || (it.grounded === false && it.personalized === false);
      const refs = refIds;
      const nonEmpty = refs.filter(Boolean);
      if (isStarter && !nonEmpty.length) {
        // 通用起步句：合法（route 仍已校验）；不计 missing/dangling。
      } else if (!nonEmpty.length) {
        violations.push({
          id: `routes:suggestion_missing_source_refs:${c.text.slice(0, 24)}`, domain: 'routes', rule: 'suggestion_missing_source_refs', severity: P0,
          title: `动态建议缺真实 sourceRefs「${clip(c.text, 28)}」`,
          message: '动态句必须带当前 signals 中真实对象的 sourceRefs；无数据应诚实空，不能推无依据句',
          text: c.text, evidence: { item: { id: it.id || null, sourceRefs: refs } },
        });
      }
      const bad = nonEmpty.filter((r) => !schemeOk(String(r)));
      if (bad.length) {
        violations.push({
          id: `routes:suggestion_dangling_source_ref:${c.text.slice(0, 24)}`, domain: 'routes', rule: 'suggestion_dangling_source_ref', severity: P0,
          title: `动态建议 sourceRefs 指向不存在来源「${clip(c.text, 24)}」`,
          message: `无效引用：${bad.join(', ')}`, text: c.text, evidence: { badRefs: bad, itemId: it.id || null },
        });
      }
    }
  }
  const illegal = violations.filter((v) => v.rule === 'illegal_route').length;
  const cov = { mode: store.fixtureMode ? 'fixture' : (store.base ? 'hybrid' : 'data'), complete: coverageMissing.length === 0, missing: coverageMissing, note: `router=${ctx.routerPath || 'intentRouter.js'}` };
  return makeDomain('routes', violations, cov, {
    candidatesChecked: checks.length, staticCandidates: (ctx.staticScan.candidates || []).length,
    skillsCandidates: Array.isArray(store.skills) ? store.skills.length : 0, suggestionsChecked: dynAvailable ? store.suggestions.length : 0,
    illegal, trueTaskProbes: TASK_PROBES.length, chatLayerProbe: chatLayerInfo, checks: checks.slice(0, 80),
  });
}

// ============================================================================
// brief_consistency
// ============================================================================
function parseEndOfDay(brief, batch) {
  const b = brief || {};
  const bt = batch || {};
  const expected = dayRangeOf(Date.now()).businessDate; // placeholder; overwritten by caller ctx now
  return { expected };
}

export function evaluateBrief(store, ctx) {
  const violations = [];
  const missing = [];
  const now = ctx.now;
  const expectedDate = businessDateOf(now);
  const briefs = store.briefs;
  const batchResp = store.briefsBatch;
  const batch = batchResp ? (batchResp.batch || batchResp) : null;
  const tasks = store.tasks || [];
  const taskAnalysis = analyzeTasks(tasks, now);
  const pendingTasks = taskAnalysis.open.filter((t) => (t.taskType || 'plan') === 'plan' && isPendingLike(t)).length;

  if (!briefs || !batch) {
    const ms = [];
    if (!briefs) ms.push('briefs read model (/api/tomorrow/briefs)');
    if (!batch) ms.push('briefs?view=batch read model');
    return makeDomain('brief_consistency', [], { mode: store.fixtureMode ? 'fixture' : (store.base ? 'hybrid' : 'data'), complete: false, missing: ms }, { pendingTasks, expectedBusinessDate: expectedDate });
  }
  const b = briefs;
  const members = Array.isArray(batch.members) ? batch.members : [];
  const memberIds = Array.isArray(batch.memberTaskIds) ? batch.memberTaskIds : [];
  const batchCount = Number.isFinite(Number(batch.count)) ? Number(batch.count) : members.length;
  const firstMember = members[0] || null;
  const firstTitle = firstMember ? String(firstMember.title || firstMember.text || firstMember.name || '') : null;
  const firstId = memberIds[0] || (firstMember && (firstMember.taskId || firstMember.id)) || null;
  const batchDay = batchResp.dayKey || batch.dayKey || null;

  // --- 业务日 / 时区 ---
  if (!b.businessDate) {
    violations.push({ id: 'brief_consistency:missing_businessDate', domain: 'brief_consistency', rule: 'missing_businessDate', severity: P1, title: '简报缺少 businessDate（业务日）', message: 'briefs 响应未声明业务日，无法证明与今日批次同一 Asia/Shanghai 业务日；基线 G8', evidence: { expected: expectedDate }, suggestion: 'briefs 增加 businessDate/timeZone（Asia/Shanghai）并与批次 dayKey 同源' });
  } else if (b.businessDate !== expectedDate) {
    violations.push({ id: 'brief_consistency:businessDate_mismatch', domain: 'brief_consistency', rule: 'businessDate_mismatch', severity: P0, title: `简报业务日 ${b.businessDate} ≠ 期望 ${expectedDate}`, message: `now=${new Date(now).toISOString()} → Asia/Shanghai ${expectedDate}`, evidence: { declared: b.businessDate, expected: expectedDate }, suggestion: '统一按 Asia/Shanghai 业务日计算' });
  }
  if (batchDay && expectedDate && batchDay !== expectedDate) {
    violations.push({ id: 'brief_consistency:batch_day_mismatch', domain: 'brief_consistency', rule: 'batch_day_mismatch', severity: P0, title: `今日批次 dayKey ${batchDay} ≠ 期望业务日 ${expectedDate}`, message: '批次与业务日不一致（G8）', evidence: { batchDay, expectedDate } });
  }
  if (!batchDay) {
    violations.push({ id: 'brief_consistency:missing_batch_dayKey', domain: 'brief_consistency', rule: 'missing_batch_dayKey', severity: P1, title: '批次响应缺 dayKey', message: 'briefs?view=batch 未返回 dayKey', evidence: {} });
  }
  if (b.timeZone && b.timeZone !== 'Asia/Shanghai' && b.timeZone !== 'Asia/Shanghai') {
    violations.push({ id: 'brief_consistency:timezone_mismatch', domain: 'brief_consistency', rule: 'timezone_mismatch', severity: P1, title: `简报时区 ${b.timeZone} 非 Asia/Shanghai`, message: '业务日须 Asia/Shanghai（G8）', evidence: { timeZone: b.timeZone } });
  }

  // --- asOf / dataVersion ---
  const asOf = b.asOf || null;
  const dataVersion = b.dataVersion || b.version || null;
  if (!asOf || !Number.isFinite(Date.parse(String(asOf)))) {
    violations.push({ id: 'brief_consistency:missing_asOf', domain: 'brief_consistency', rule: 'missing_asOf', severity: P1, title: '简报缺少可解析的 asOf', message: 'T1 要求来源变→失效重算/带 asOf；briefs 响应无 asOf', evidence: { asOf }, suggestion: 'briefs 增加 asOf(ISO) 与 dataVersion（同一 signals.version）' });
  }
  if (!dataVersion) {
    violations.push({ id: 'brief_consistency:missing_dataVersion', domain: 'brief_consistency', rule: 'missing_dataVersion', severity: P1, title: '简报缺少 dataVersion/version', message: '无来源版本指纹，无法判断陈旧/失效（G1）', evidence: {}, suggestion: 'briefs 增加 dataVersion（signals.version）' });
  }

  // --- counts / firstCard / pendingTasks ---
  const counts = b.counts && typeof b.counts === 'object' ? b.counts : null;
  if (!counts) {
    violations.push({ id: 'brief_consistency:missing_counts', domain: 'brief_consistency', rule: 'missing_counts', severity: P0, title: '简报缺少 counts 对账字段', message: `无 counts:{cards,firstCard,pendingTasks}；独立真值：今日批次 ${batchCount} 张、首卡「${clip(firstTitle, 30)}」、待处置 ${pendingTasks} 件`, evidence: { batchCount, firstTitle, pendingTasks }, suggestion: 'briefs 增加 counts 并与批次/任务 store 同源计算' });
  } else {
    if (Number(counts.cards) !== batchCount) {
      violations.push({ id: 'brief_consistency:cards_mismatch', domain: 'brief_consistency', rule: 'cards_mismatch', severity: P0, title: `简报卡片数 ${counts.cards} ≠ 今日批次 ${batchCount}`, message: `briefs.counts.cards=${counts.cards}，今日批次 count=${batchCount}（G1）`, evidence: { declared: counts.cards, batchCount, batchId: batch.id || null }, suggestion: 'briefs 卡片数与今日组合同源计算（feed/batches view=today 或 briefs?view=batch）' });
    }
    const fc = counts.firstCard || null;
    const fcTitle = fc && (fc.title != null ? String(fc.title) : null);
    if (!fc || !fcTitle) {
      violations.push({ id: 'brief_consistency:missing_firstCard', domain: 'brief_consistency', rule: 'missing_firstCard', severity: P0, title: '简报缺少 firstCard（首卡）', message: `独立真值首卡「${clip(firstTitle, 30)}」`, evidence: { expectedTitle: firstTitle, expectedId: firstId } });
    } else {
      if (firstTitle && fcTitle !== firstTitle) {
        violations.push({ id: 'brief_consistency:first_card_mismatch', domain: 'brief_consistency', rule: 'first_card_mismatch', severity: P0, title: `简报首卡「${clip(fcTitle, 24)}」≠ 今日批次首卡「${clip(firstTitle, 24)}」`, message: 'briefs.counts.firstCard 与今日批次 members[0] 不一致', evidence: { declared: fc, expectedTitle: firstTitle, expectedId: firstId } });
      }
      if (fc.id && firstId && String(fc.id) !== String(firstId)) {
        violations.push({ id: 'brief_consistency:first_card_id_mismatch', domain: 'brief_consistency', rule: 'first_card_id_mismatch', severity: P0, title: '简报首卡 id 与今日批次首成员不一致', message: `declared=${fc.id} expected=${firstId}`, evidence: { declared: fc.id, expected: firstId } });
      }
    }
    if (counts.pendingTasks == null) {
      violations.push({ id: 'brief_consistency:missing_pendingTasks', domain: 'brief_consistency', rule: 'missing_pendingTasks', severity: P0, title: '简报缺少 counts.pendingTasks（待处置）', message: `独立真值 pendingTasks=${pendingTasks}（plan 且 disposition pending/空，status≠canceled）`, evidence: { pendingTasks } });
    } else if (Number(counts.pendingTasks) !== pendingTasks) {
      violations.push({ id: 'brief_consistency:pending_mismatch', domain: 'brief_consistency', rule: 'pending_mismatch', severity: P0, title: `简报待处置 ${counts.pendingTasks} ≠ 任务 store ${pendingTasks}`, message: `briefs.counts.pendingTasks=${counts.pendingTasks}，store 独立计数=${pendingTasks}（taskType=plan, disposition pending/空, status≠canceled）`, evidence: { declared: counts.pendingTasks, computed: pendingTasks }, suggestion: 'pendingTasks 与任务待处置同源投影（同一 signals/任务 store）' });
    }
  }

  // --- text consistency: 数字 / 首卡 / 待处置 ---
  const morningText = String(b.liveText || b.morning || '');
  const eveningText = String(b.evening || '');
  const declaredCards = counts && counts.cards != null ? Number(counts.cards) : null;
  const numPatterns = [/今天有\s*(\d+)\s*张卡片/, /今天\s*(\d+)\s*张卡/, /今天\s*(\d+)\s*件事/];
  for (const re of numPatterns) {
    const m = re.exec(morningText);
    if (m) {
      const n = Number(m[1]);
      if (n !== batchCount || (declaredCards != null && n !== declaredCards)) {
        violations.push({ id: 'brief_consistency:text_card_count_mismatch', domain: 'brief_consistency', rule: 'text_card_count_mismatch', severity: P0, title: `简报文本「今天 ${n} 件事」≠ 今日批次 ${batchCount}`, message: `文本「${clip(morningText, 70)}」；今日批次 count=${batchCount}（G1：28 vs 1 类）`, evidence: { textNumber: n, batchCount, declaredCards, text: clip(morningText, 140) } });
      }
      break;
    }
  }
  const fm = /最上面是[「『"“]([^」』"”]+)[」』"”]/.exec(morningText);
  if (fm && firstTitle && fm[1] !== firstTitle) {
    violations.push({ id: 'brief_consistency:text_first_task_mismatch', domain: 'brief_consistency', rule: 'text_first_task_mismatch', severity: P0, title: `简报文本首卡「${clip(fm[1], 22)}」≠ 批次首卡「${clip(firstTitle, 22)}」`, message: `文本「${clip(morningText, 80)}」`, evidence: { textFirst: fm[1], expected: firstTitle } });
  } else if (!fm && /今天\s*\d+\s*件事\s*[：:]\s*([^。；;]+)/.test(morningText)) {
    const mm = /今天\s*\d+\s*件事\s*[：:]\s*([^。；;]+)/.exec(morningText);
    const t = mm[1].trim();
    if (firstTitle && t && !t.includes(firstTitle)) {
      violations.push({ id: 'brief_consistency:text_first_task_mismatch', domain: 'brief_consistency', rule: 'text_first_task_mismatch', severity: P0, title: `简报文本首卡「${clip(t, 22)}」≠ 批次首卡「${clip(firstTitle, 22)}」`, message: `文本「${clip(morningText, 80)}」`, evidence: { textFirst: t, expected: firstTitle } });
    }
  }
  const pm = /还有\s*(\d+)\s*件未处理/.exec(eveningText);
  if (pm) {
    const n = Number(pm[1]);
    if (n !== pendingTasks) {
      violations.push({ id: 'brief_consistency:text_pending_mismatch', domain: 'brief_consistency', rule: 'text_pending_mismatch', severity: P0, title: `简报文本「还有 ${n} 件未处理」≠ 任务 store ${pendingTasks}`, message: `文本「${clip(eveningText, 80)}」；独立 pending=${pendingTasks}`, evidence: { textNumber: n, computed: pendingTasks, text: clip(eveningText, 140) } });
    }
  }

  return makeDomain('brief_consistency', violations, { mode: store.fixtureMode ? 'fixture' : 'hybrid', complete: true }, {
    expectedBusinessDate: expectedDate, batchId: batch.id || null, batchDay, batchCount, batchMemberIds: memberIds.length,
    firstTitle, firstId, pendingTasks, declaredCounts: counts || null,
    morning: clip(morningText, 160), evening: clip(eveningText, 160),
    asOf, dataVersion: dataVersion || null,
    recheck: { method: 'source fingerprint (version) changes when tasks/facts/artifacts/briefs change; see audit.test.mjs 源变重读用例', version: store.version },
  });
}

// ============================================================================
// facts_hygiene
// ============================================================================
export function evaluateFacts(store, ctx) {
  const violations = [];
  const facts = store.facts || [];
  const classified = facts.map((f) => ({ fact: f, kind: classifyFact(f) }));
  const metaAll = classified.filter((x) => x.kind === 'meta_test');
  const sysAll = classified.filter((x) => x.kind === 'system_outcome');
  // D3/D1 conditional legacy source：仅「被存活工作对象（当前 work-artifacts 的 sources/sectionRefs、task result memoryRefs）引用而保留」
  // 的 meta_test/system_outcome fact 允许作为 legacy source 单列（读口 eligibleUserFacts 已过滤、不进懂你层；仍检查 profile/proactive/insights 输入）。
  // 不是放行未修污染：未被存活工作对象引用的污染事实照报；引用移除后立刻恢复违规（见 audit.test）。
  const referencedByWork = new Set();
  for (const a of (store.artifacts || [])) {
    for (const s of (a.sources || [])) if ((s.type === 'memory' || s.type === 'fact') && s.id) referencedByWork.add(String(s.factId || s.id));
    for (const sec of (a.sections || [])) for (const r of (sec.sourceRefs || [])) if (String(r).startsWith('fact-')) referencedByWork.add(String(r));
  }
  for (const t of (store.tasks || [])) {
    const res = t.result || {};
    for (const list of [res.memoryRefs, res.memoryLinks, res.memoryRefIds]) if (Array.isArray(list)) for (const x of list) { const id = typeof x === 'string' ? x : (x && (x.factId || x.id || x.ref)); if (id && String(id).startsWith('fact-')) referencedByWork.add(String(id)); }
  }
  const meta = metaAll.filter((x) => !referencedByWork.has(x.fact.factId));
  const sys = sysAll.filter((x) => !referencedByWork.has(x.fact.factId));
  const legacySourceFacts = [...metaAll, ...sysAll].filter((x) => referencedByWork.has(x.fact.factId)).map((x) => ({ factId: x.fact.factId, kind: x.kind, text: clip(x.fact.text, 110), workRef: '被存活 artifact/task 引用；D3 legacy source 保留（eligible 读口过滤、不进懂你层）' }));
  const pollutedIds = new Set([...metaAll, ...sysAll].map((x) => x.fact.factId));
  const itemOf = (x) => ({ factId: x.fact.factId, text: clip(x.fact.text, 110), createdAt: x.fact.createdAt || null, topic: x.fact.topic || null });

  if (meta.length) {
    violations.push({
      id: 'facts_hygiene:polluted_facts:meta_test', domain: 'facts_hygiene', rule: 'polluted_fact', severity: P0,
      title: `测试/验收/开发元事实进入 memory facts：${meta.length} 条`,
      message: `命中分型 meta_test：${meta.slice(0, 6).map((x) => clip(x.fact.text, 26)).join(' / ')}${meta.length > 6 ? ' …' : ''}`,
      count: meta.length, evidence: { items: meta.map(itemOf) },
      suggestion: 'A2 factKind 分型 + curate-baseline 归档（保留原文可恢复）；读口 eligibleUserFacts 过滤',
    });
  }
  if (sys.length) {
    violations.push({
      id: 'facts_hygiene:polluted_facts:system_outcome', domain: 'facts_hygiene', rule: 'polluted_fact', severity: P0,
      title: `助手动作/自动提交（我替你办成了…）进入 memory facts：${sys.length} 条`,
      message: `命中分型 system_outcome：${sys.slice(0, 4).map((x) => clip(x.fact.text, 28)).join(' / ')}${sys.length > 4 ? ' …' : ''}`,
      count: sys.length, evidence: { items: sys.map(itemOf) },
      suggestion: 'autoCommit 改走 system_outcome 只进活动/产物；存量归档；不进画像/照见/重要发现/点子/灵感',
    });
  }

  // 画像 / 档案输入（memorySummary 等非 diary profile）
  const profiles = (store.profiles || []).filter((p) => p.kind !== 'diary');
  const badProfiles = [];
  for (const p of profiles) {
    const texts = [p.text, ...(p.sections || []).flatMap((s) => [s.title, s.text])].filter(Boolean);
    const hits = texts.filter((t) => isSystemOrTestText(t));
    const basisPolluted = [];
    for (const s of p.sections || []) for (const b of s.basis || []) if (pollutedIds.has(b) || pollutedIds.has(String(b).replace(/^fact:/, ''))) basisPolluted.push(b);
    if (hits.length || basisPolluted.length) badProfiles.push({ profileId: p.profileId, kind: p.kind, updatedAt: p.updatedAt, textHits: hits.map((t) => clip(t, 90)), basisPolluted: [...new Set(basisPolluted)] });
  }
  if (badProfiles.length) {
    const allBasis = [...new Set(badProfiles.flatMap((p) => p.basisPolluted))];
    violations.push({
      id: 'facts_hygiene:profile_polluted', domain: 'facts_hygiene', rule: 'profile_polluted', severity: P0,
      title: `画像/档案输入被测试/系统事实污染：${badProfiles.length} 个 profile`,
      message: `如 ${badProfiles[0].kind}: ${clip(badProfiles[0].textHits[0] || ('basis ' + badProfiles[0].basisPolluted.join(',')), 90)}`,
      count: badProfiles.length, evidence: { profiles: badProfiles.map((p) => ({ profileId: p.profileId, kind: p.kind, textHits: p.textHits.slice(0, 2), basisPolluted: p.basisPolluted.slice(0, 8) })), basisPolluted: allBasis.slice(0, 12) },
      suggestion: 'profile/summary 输入改走 eligibleUserFacts()（A2）；清理 memorySummary 并重建',
    });
  }

  // proactive queue（重要发现/提醒输入）
  const pq = store.proactive || [];
  const badPQ = pq.filter((q) => isSystemOrTestText(q.text || ''));
  if (badPQ.length) {
    violations.push({
      id: 'facts_hygiene:proactive_polluted', domain: 'facts_hygiene', rule: 'proactive_polluted', severity: P0,
      title: `proactive 队列/重要发现输入含 system/test/system_outcome：${badPQ.length} 条`,
      message: `如「${clip(badPQ[0].text || '', 80)}」`,
      count: badPQ.length, evidence: { total: pq.length, polluted: badPQ.length, items: badPQ.slice(0, 8).map((q) => ({ id: q.id, text: clip(q.text, 110), kind: q.kind || null, createdAt: q.createdAt || null })) },
      suggestion: 'proactive 读口过滤 eligible facts；清理存量队列；「我替你办成了」只作活动流不进重要发现',
    });
  }

  // ideas / library（点子输入）
  const x9 = store.x9 || {};
  const ideaItems = [...(x9.ideas || []), ...(x9.library || [])];
  const badIdeas = ideaItems.filter((i) => isSystemOrTestText(typeof i === 'string' ? i : (i.text || '')));
  if (badIdeas.length) {
    violations.push({
      id: 'facts_hygiene:ideas_polluted', domain: 'facts_hygiene', rule: 'ideas_polluted', severity: P1,
      title: `点子/资源库输入含 system/test 文本：${badIdeas.length} 条`,
      message: `如「${clip(typeof badIdeas[0] === 'string' ? badIdeas[0] : badIdeas[0].text, 70)}」`,
      count: badIdeas.length, evidence: { items: badIdeas.slice(0, 6).map((i) => clip(typeof i === 'string' ? i : i.text, 90)) },
    });
  }

  // 重要发现读口输入：insights sources 命中（与 insights_quality 各自独立判定）
  const insights = Array.isArray(store.insights) ? store.insights : [];
  const badIns = [];
  for (const it of insights) {
    for (const s of (it.sources || [])) {
      const t = s.text || s.label || '';
      if (isSystemOrTestText(t)) badIns.push({ topic: it.topic || it.title || '', sourceId: s.id || null, text: clip(t, 90) });
    }
  }
  if (badIns.length) {
    violations.push({
      id: 'facts_hygiene:insight_input_polluted', domain: 'facts_hygiene', rule: 'insight_input_polluted', severity: P0,
      title: `重要发现输入命中测试/系统文本：${badIns.length} 处`,
      message: `如 topic「${clip(badIns[0].topic, 24)}」←「${badIns[0].text}」`,
      count: badIns.length, evidence: { hits: badIns.slice(0, 10) },
      suggestion: 'insights 读口过滤 eligible facts / 非测试任务；A5 过滤后此处清零',
    });
  }

  const x9Check = store.x9 === null && !store.fixtureMode ? ['x9/ideas (not loaded)'] : [];
  const covMode = store.fixtureMode ? 'fixture' : (store.base ? 'hybrid' : 'data');
  const cov = { mode: covMode, complete: (store.coverage.facts?.complete !== false), missing: [...(store.coverage.facts?.missing || []), ...x9Check] };
  return makeDomain('facts_hygiene', violations, cov, {
    totalFacts: facts.length, metaTest: meta.length, systemOutcome: sys.length,
    metaTestAll: metaAll.length, systemOutcomeAll: sysAll.length,
    legacySourceFacts,
    legacySourcePolicy: 'D3/D1 conditional：仅被存活 work artifact sources/sectionRefs 或 task memoryRefs 引用而保留的 meta_test/system_outcome 事实作为 legacy source 单列（eligible 读口过滤、不进懂你层、profile/proactive/insights 输入仍须 0 命中）；未引用污染照报；引用移除后恢复违规；不是 allowlist。',
    eligibleBuiltin: facts.length - meta.length - sys.length - legacySourceFacts.length,
    pollutedFactIds: [...pollutedIds], profileCount: profiles.length, badProfiles: badProfiles.length,
    proactiveTotal: pq.length, proactivePolluted: badPQ.length, ideasPolluted: badIdeas.length, insightInputPolluted: badIns.length,
    examples: [...meta, ...sys].slice(0, 12).map((x) => ({ factId: x.fact.factId, kind: x.kind, text: clip(x.fact.text, 70) })),
  });
}

// ============================================================================
// insights_quality
// ============================================================================
export function evaluateInsights(store, ctx) {
  const violations = [];
  const insights = Array.isArray(store.insights) ? store.insights : null;
  const candidatesRaw = Array.isArray(store.candidates) ? store.candidates : null;
  const candidates = (candidatesRaw || []).filter((c) => !c.status || c.status === 'pending');

  if (insights) {
    for (const it of insights) {
      const topic = String(it.topic || it.title || it.text || '');
      const srcs = Array.isArray(it.sources) ? it.sources : [];
      const badTopic = isLowQualityText(topic) || isSystemOrTestText(topic) || /一分钟后|回归|验收|GA26|测试/.test(topic);
      if (badTopic) {
        violations.push({
          id: `insights_quality:low_quality_topic:${topic.slice(0, 20)}`, domain: 'insights_quality', rule: 'low_quality_insight_topic', severity: P0,
          title: `重要发现低质主题「${clip(topic, 28)}」`, message: '主题为 question/greeting/meta/test 噪声，不应作为洞察输出',
          evidence: { topic, itemKeys: Object.keys(it), sources: srcs.map((s) => ({ id: s.id, text: clip(s.text || '', 90) })) },
          suggestion: '照见/重要发现按 eligible facts + 质量过滤；无高质量内容就返回空',
        });
      }
      if (!srcs.length) {
        violations.push({ id: `insights_quality:missing_sources:${topic.slice(0, 20)}`, domain: 'insights_quality', rule: 'insight_missing_sources', severity: P0, title: `重要发现「${clip(topic, 24)}」无来源引用`, message: '每条洞察必须带 sources[] 与 citation/可追溯 id', evidence: { topic } });
      } else {
        const badSrc = srcs.filter((s) => !s || (!s.id && !s.citation));
        if (badSrc.length) violations.push({ id: `insights_quality:source_missing_id:${topic.slice(0, 20)}`, domain: 'insights_quality', rule: 'insight_source_missing_id', severity: P0, title: `重要发现「${clip(topic, 24)}」来源缺 id`, message: `${badSrc.length} 个 source 无 id/citation`, evidence: { badSrc: badSrc.slice(0, 3) } });
        const polluted = srcs.filter((s) => isSystemOrTestText(s.text || s.label || '') || /一分钟后|回归测试|GA26|验收/.test(String(s.text || '')));
        if (polluted.length) {
          violations.push({
            id: `insights_quality:polluted_sources:${topic.slice(0, 20)}`, domain: 'insights_quality', rule: 'insight_source_polluted', severity: P0,
            title: `重要发现「${clip(topic, 22)}」来源含测试/系统文本（${polluted.length}）`,
            message: `如「${clip(polluted[0].text || '', 70)}」`,
            evidence: { topic, polluted: polluted.slice(0, 6).map((s) => ({ id: s.id || null, text: clip(s.text || '', 110), at: s.at || null })) },
            suggestion: '过滤测试/验收/系统任务与事实来源；无干净来源就不输出该条',
          });
        }
      }
      const hasType = !!(it.type || it.kind || it.category);
      if (!hasType) {
        violations.push({ id: `insights_quality:missing_type:${topic.slice(0, 20)}`, domain: 'insights_quality', rule: 'insight_missing_type', severity: P1, title: `重要发现「${clip(topic, 24)}」缺 type/category`, message: '每条洞察需带 type/category（来源/类型可核对）', evidence: { itemKeys: Object.keys(it) } });
      }
    }
  }

  if (candidates) {
    for (const c of candidates) {
      const text = String(c.text || '');
      const qs = quotedTopics(text);
      const metaLabelRe = /^(?:people|life|health|work|user)$/i;
      const badQs = qs.filter((q) => isLowQualityText(q) || isSystemOrTestText(q) || /一分钟后|回归测试|GA26|验收|测试|办成的事/.test(q) || metaLabelRe.test(String(q).trim()));
      let bad = badQs.length > 0;
      const why = [];
      if (badQs.length) why.push(`topic=${badQs.map((q) => clip(q, 30)).join(' / ')}`);
      if (!qs.length && (isLowQualityText(text) || isSystemOrTestText(text))) { bad = true; why.push('text 低质'); }
      if (/被检索的记忆|说法变过|身份/.test(text) && /说法变过|被检索的记忆/.test(text)) { bad = true; why.push('meta 重复/被检索记忆'); }
      if (bad) {
        violations.push({
          id: `insights_quality:candidate_noise:${(c.candidateId || text).slice(0, 20)}`, domain: 'insights_quality', rule: 'candidate_topic_noise', severity: P0,
          title: `照见候选低质/问候/meta 噪声「${clip(text, 34)}」`,
          message: `来源 topic 为 question/greeting/meta：${why.join('；')}`,
          evidence: { candidateId: c.candidateId || null, kind: c.kind || null, category: c.category || null, text, basis: c.basis || [] },
          suggestion: '照见候选按 eligible facts 的主题/行为/时间模式生成；过滤 question/greeting/meta/test/system；无内容返回空',
        });
      }
      const hasKind = !!(c.kind || c.type || c.category);
      const basis = Array.isArray(c.basis) ? c.basis : (Array.isArray(c.sources) ? c.sources : null);
      if (!hasKind || !basis || basis.length === 0) {
        violations.push({ id: `insights_quality:candidate_missing_source_type:${(c.candidateId || text).slice(0, 20)}`, domain: 'insights_quality', rule: 'candidate_missing_source_or_type', severity: P1, title: `照见候选缺来源/类型「${clip(text, 28)}」`, message: `hasKind=${hasKind} basis=${basis ? basis.length : 'missing'}`, evidence: { candidateId: c.candidateId || null, keys: Object.keys(c) } });
      }
    }
  }

  const missing = [];
  if (!insights) missing.push('insights read model (/api/tomorrow/insights)');
  if (!candidatesRaw) missing.push('insight/candidates read model');
  const cov = { mode: store.fixtureMode ? 'fixture' : (store.base ? 'hybrid' : 'data'), complete: missing.length === 0, missing };
  return makeDomain('insights_quality', violations, cov, {
    insightItems: insights ? insights.length : null, candidateItems: candidates.length,
    lowQualityCandidates: violations.filter((v) => v.rule === 'candidate_topic_noise').length,
    pollutedInsightItems: violations.filter((v) => v.rule === 'insight_source_polluted').length,
  });
}

// ============================================================================
// tasks_hygiene
// ============================================================================
export function evaluateTasks(store, ctx) {
  const violations = [];
  const analysis = analyzeTasks(store.tasks || [], ctx.now, { isTestTask: ctx && ctx.isTestTaskFn });
  if (analysis.testTasks.length) {
    violations.push({
      id: 'tasks_hygiene:test_or_seed_tasks', domain: 'tasks_hygiene', rule: 'test_or_seed_tasks', severity: P0,
      title: `测试/验收/seed 任务仍为 open：${analysis.testTasks.length} 条`,
      message: `示例：${analysis.testTasks.slice(0, 6).map((t) => clip(taskTitle(t), 22)).join(' / ')}${analysis.testTasks.length > 6 ? ' …' : ''}`,
      count: analysis.testTasks.length,
      evidence: { items: analysis.testTasks.slice(0, 40).map((t) => ({ id: t.id, title: taskTitle(t), description: clip(t.description || '', 80), sourceText: clip((t.result && t.result.sourceText) || '', 60), disposition: t.disposition, status: t.status, dueAt: t.dueAt, matchedText: '产品 isTestTask 口径：title+name+description+result.sourceText+result.title' })) },
      suggestion: 'curate-baseline 归档测试/seed 任务到归档清单（保留原文可恢复）；不计入 Today 待处置/提醒',
    });
  }
  for (const g of analysis.duplicateGroups) {
    violations.push({
      id: `tasks_hygiene:duplicate_group:${g.key.slice(0, 24)}`, domain: 'tasks_hygiene', rule: 'duplicate_task_group', severity: P0,
      title: `未处理重复任务组「${clip(g.title, 28)}」×${g.count}`, message: `同题重复：${g.count} 条 open${g.conflict ? '（同时截止冲突）' : ''}；建议 ${g.suggestion}`,
      evidence: { key: g.key, taskIds: g.taskIds, dueAts: g.dueAts, conflict: g.conflict, suggestion: g.suggestion },
      suggestion: g.suggestion,
    });
  }
  for (const g of analysis.conflictGroups) {
    violations.push({
      id: `tasks_hygiene:conflict_group:${g.key.slice(0, 24)}`, domain: 'tasks_hygiene', rule: 'conflict_due_group', severity: P0,
      title: `同题冲突截止组「${clip(g.title, 28)}」：${new Set(g.dueAts.filter((d) => d != null)).size} 个截止`,
      message: `同题 ${g.count} 条、不同 dueAt=${JSON.stringify(g.dueAts)}；需用户确认保留/合并/标 ignored`,
      evidence: { key: g.key, taskIds: g.taskIds, dueAts: g.dueAts, suggestion: g.suggestion },
      suggestion: g.suggestion,
    });
  }
  // 长期逾期：总控 §5 阈值只要求「输出建议（archive/merge/ignore）」；不是 Gate 红线（重复/冲突/测试 seed 才是 0）。
  // 保留为 advisory/warning：仍完整列在报告（stats + warnings + top-level warnings），供 lead/V2 审阅，但不 gate fail。
  const overdueWarnings = [];
  if (analysis.overdueGroups.length) {
    const og = analysis.overdueGroups[0];
    overdueWarnings.push({
      id: 'tasks_hygiene:long_overdue_advisory', domain: 'tasks_hygiene', rule: 'long_overdue_tasks', severity: P1, advisory: true,
      title: `长期逾期（>7 天）仍待处置（advisory）：${og.count} 条`, message: `示例：${og.titles.slice(0, 8).join(' / ')}`,
      count: og.count, evidence: { taskIds: og.taskIds.slice(0, 40), titles: og.titles, suggestion: og.suggestion },
      suggestion: og.suggestion,
      note: 'advisory：总控 §5 未把长期逾期列为 Gate 红线；仅输出归档/忽略/改期建议，不静默放过。',
    });
  }
  const cov = { mode: store.fixtureMode ? 'fixture' : (store.base && !store.coverage.tasks ? 'api' : (store.coverage.tasks?.mode || 'data')), complete: store.coverage.tasks?.complete !== false, missing: store.coverage.tasks?.missing || [] };
  return makeDomain('tasks_hygiene', violations, cov, {
    total: (store.tasks || []).length, open: analysis.openCount, testOrSeed: analysis.testTasks.length,
    testDetection: (ctx && ctx.isTestTaskFn) ? 'product:server/tomorrow/taskQuality.isTestTask (title+name+description+result.sourceText+result.title)' : 'builtin mirror of product isTestTask (title+name+description+result.sourceText+result.title)',
    testTaskDetails: analysis.testTasks.map((t) => ({ id: t.id, title: taskTitle(t), description: clip(t.description || '', 80), sourceText: clip((t.result && t.result.sourceText) || '', 60) })),
    duplicateGroups: analysis.duplicateGroups.length, conflictGroups: analysis.conflictGroups.length, overdue: analysis.overdueCount,
    duplicateDetails: analysis.duplicateGroups.map((g) => ({ key: g.key, title: g.title, taskIds: g.taskIds, conflict: g.conflict, dueAts: g.dueAts })),
    conflictDetails: analysis.conflictGroups.map((g) => ({ key: g.key, title: g.title, taskIds: g.taskIds, dueAts: g.dueAts })),
    overdueExamples: analysis.overdueGroups[0]?.titles || [],
    overdueAdvisory: analysis.overdueGroups[0] ? { count: analysis.overdueGroups[0].count, taskIds: analysis.overdueGroups[0].taskIds, titles: analysis.overdueGroups[0].titles, suggestion: analysis.overdueGroups[0].suggestion, gateRequired: false, note: 'advisory（总控 §5：输出建议）' } : null,
    advisoryCount: overdueWarnings.length,
  }, { warnings: overdueWarnings });
}

// ============================================================================
// materials_quality
// ============================================================================
export const MATERIAL_PROBES = [
  '做一份客户提案', '写本周周报', '做个方案', '评审一下这个方案', '复盘一下这周', '做一个可视化页',
  '把今天的安排做成可视化页', '生成一份客户提案文档', '给客户提案生成一份提案文档', '给我做一份周报',
];
export const MATERIAL_SOURCE_BLACKLIST_RE = /GA26|验收|测试|我替你办成了|虚构事实|开发者|回归测试|回归验证|ttfa1c|a5be3a/;

export function evaluateMaterials(store, ctx) {
  const violations = [];
  const missing = [];
  const router = ctx.router;
  const stats = { probes: MATERIAL_PROBES.length, hijacked: [], artifactCount: 0, repeatedSourceArtifacts: 0, emptySections: 0, gapOverflow: 0, unrelatedSources: 0, manifestMismatch: 0, unlistedRefs: 0 };
  // --- 模板截胡探针（真调 workArtifactSpec）---
  if (!router || typeof router.workArtifactSpec !== 'function') {
    missing.push('intentRouter.workArtifactSpec');
  } else {
    for (const probe of MATERIAL_PROBES) {
      let spec = null, err = null;
      try { spec = router.workArtifactSpec(probe); } catch (e) { err = String((e && e.message) || e).slice(0, 160); }
      if (err) { violations.push({ id: `materials_quality:probe_error:${probe.slice(0, 16)}`, domain: 'materials_quality', rule: 'probe_error', severity: P1, title: `workArtifactSpec 探针异常「${clip(probe, 24)}」`, message: err, evidence: { probe } }); continue; }
      if (spec) {
        stats.hijacked.push({ probe, spec });
        violations.push({
          id: `materials_quality:spec_hijack:${probe.slice(0, 18)}`, domain: 'materials_quality', rule: 'spec_hijack', severity: P0,
          title: `关键词模板截胡：「${clip(probe, 26)}」被抢进 ${spec.kind}/${spec.template}`,
          message: `workArtifactSpec(${JSON.stringify(probe)}) → ${JSON.stringify(spec)}；默认应走模型+真实来源，模板仅显式脚手架`,
          evidence: { probe, spec },
          suggestion: '取消常见关键词固定模板截胡：仅显式「用/按…模板/脚手架」才返回 spec；默认模型+真实来源（A3）',
        });
      }
    }
  }
  // --- artifacts 质量 ---
  const artifacts = [...(store.artifacts || [])].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))).slice(0, 20);
  stats.artifactCount = artifacts.length;
  const taskById = new Map((store.tasks || []).map((t) => [t.id, t]));
  const factIds = new Set((store.facts || []).map((f) => f.factId));
  const taskIds = new Set((store.tasks || []).map((t) => t.id));
  // D3/D1 legacy source：被存活 work artifact 引用而保留的 meta_test/system_outcome fact（如 fact-9046）——
  // facts_hygiene 已条件化单列；materials 的 unrelated-source 不再把它当普通无关源报（仅此条件；其余无关/测试源照报）。
  const legacyMetaIds = new Set();
  {
    const metaIds = new Set((store.facts || []).filter((f) => ['meta_test', 'system_outcome'].includes(classifyFact(f))).map((f) => f.factId));
    for (const art of (store.artifacts || [])) {
      for (const s of art.sources || []) if ((s.type === 'memory' || s.type === 'fact') && metaIds.has(String(s.factId || s.id))) legacyMetaIds.add(String(s.factId || s.id));
      for (const sec of art.sections || []) for (const r of sec.sourceRefs || []) if (metaIds.has(String(r))) legacyMetaIds.add(String(r));
    }
  }
  stats.legacySourceSkipped = [];
  for (const a of artifacts) {
    const sections = Array.isArray(a.sections) ? a.sections : [];
    const gaps = Array.isArray(a.gaps) ? a.gaps : [];
    const sources = Array.isArray(a.sources) ? a.sources : [];
    const hasDetail = a.hasSectionsField || (a.sections != null);
    if (!a.hasSectionsField) {
      // base-only list projection: no sections detail
      if (missing.indexOf('artifact.sections (list API projects without sections; use --data)') < 0) missing.push('artifact.sections (list API projects without sections; use --data)');
    }
    if (a.hasSectionsField && sections.length === 0) {
      violations.push({ id: `materials_quality:no_sections:${a.hash.slice(0, 10)}`, domain: 'materials_quality', rule: 'no_sections', severity: P1, title: `材料「${clip(a.title, 24)}」无 sections`, message: '产物 sections 为空，无法核对来源/缺口', evidence: { hash: a.hash } });
    }
    if (!hasDetail) continue;
    // repeated source across sections（忽略 metric:）
    const refSections = new Map();
    for (const s of sections) {
      for (const r of s.sourceRefs || []) {
        if (String(r).startsWith('metric:')) continue;
        if (!refSections.has(r)) refSections.set(r, []);
        refSections.get(r).push(s.title || s.id || '?');
      }
    }
    const repeated = [...refSections.entries()].filter(([, arr]) => arr.length > 1).map(([ref, arr]) => ({ ref, sections: arr, count: arr.length }));
    if (repeated.length) {
      stats.repeatedSourceArtifacts += 1;
      violations.push({
        id: `materials_quality:repeated_source:${a.hash.slice(0, 10)}`, domain: 'materials_quality', rule: 'repeated_source', severity: P0,
        title: `材料「${clip(a.title, 24)}」同一来源在多个章节复读：${repeated.length} 个来源`,
        message: repeated.slice(0, 4).map((r) => `${r.ref.slice(0, 22)} ×${r.count}（${r.sections.slice(0, 4).join('、')}）`).join('；'),
        evidence: { hash: a.hash, title: a.title, repeated },
        suggestion: '同一来源只服务 1 节（metric 统计除外）；其他节改用真实新来源或合并，禁止同段复读多节',
      });
    }
    // empty section（未声明 gap 的 sources-free 节）
    const gapSections = new Set(gaps.map((g) => g.sectionId).filter(Boolean));
    const empty = [];
    for (const s of sections) {
      const refs = s.sourceRefs || [];
      if (refs.length) continue;
      const declared = gapSections.has(s.id) || gaps.some((g) => (g.need || '').includes(s.title) || (s.title || '').includes(g.sectionId || '\u0000'));
      if (!declared) empty.push({ id: s.id, title: s.title });
    }
    if (empty.length) {
      stats.emptySections += empty.length;
      violations.push({
        id: `materials_quality:empty_section:${a.hash.slice(0, 10)}`, domain: 'materials_quality', rule: 'empty_section', severity: P0,
        title: `材料「${clip(a.title, 24)}」有 ${empty.length} 个空节（无 sourceRefs 且未声明缺口）`,
        message: empty.map((s) => `「${s.title || s.id}」`).join('、'),
        evidence: { hash: a.hash, empty, gaps },
        suggestion: '无来源的节要么删掉/并入，要么在 gaps[] 明示缺口（缺口总数 ≤3）；不留空节',
      });
    }
    if (gaps.length > 3) {
      stats.gapOverflow += 1;
      violations.push({ id: `materials_quality:gap_concentration:${a.hash.slice(0, 10)}`, domain: 'materials_quality', rule: 'gap_concentration', severity: P0, title: `材料「${clip(a.title, 24)}」缺口 ${gaps.length} 条 >3`, message: gaps.map((g) => g.need).slice(0, 6).join('；'), evidence: { hash: a.hash, gaps } });
    }
    // manifest 一致性
    const manifestIds = new Set(sources.map((s) => s.id).filter(Boolean));
    if (Number.isFinite(Number(a.sourcesCount)) && Number(a.sourcesCount) !== sources.length) {
      stats.manifestMismatch += 1;
      violations.push({ id: `materials_quality:source_manifest_mismatch:${a.hash.slice(0, 10)}`, domain: 'materials_quality', rule: 'source_manifest_mismatch', severity: P0, title: `材料「${clip(a.title, 24)}」sourcesCount=${a.sourcesCount} 但 sources 明细 ${sources.length} 条`, message: '来源清单与计数不一致（旧客户提案 sourcesCount=5/sources=[] 类）', evidence: { hash: a.hash, sourcesCount: a.sourcesCount, sourcesLen: sources.length } });
    }
    const refs = [...refSections.keys()];
    const unlisted = refs.filter((r) => !manifestIds.has(r));
    if (unlisted.length) {
      stats.unlistedRefs += unlisted.length;
      violations.push({
        id: `materials_quality:unlisted_source_ref:${a.hash.slice(0, 10)}`, domain: 'materials_quality', rule: 'unlisted_source_ref', severity: P0,
        title: `材料「${clip(a.title, 24)}」章节引用了 ${unlisted.length} 个未列入 sources 的来源`,
        message: unlisted.slice(0, 6).join(', '), evidence: { hash: a.hash, unlisted, manifestIds: [...manifestIds].slice(0, 20) },
        suggestion: 'sections[].sourceRefs 的每个 id 都必须在 sources[] 明细里（每节只引真用到的）',
      });
    }
    // 来源有效性（store 内）：fact/task 需存在于 owner 数据（metric 放行）
    const dangling = [];
    for (const s of sources) {
      if (s.type === 'metric' || String(s.id).startsWith('metric:')) continue;
      if (s.type === 'memory' || s.type === 'fact') {
        const fid = s.factId || s.id;
        if (fid && !factIds.has(fid)) dangling.push({ id: fid, type: s.type });
      } else if (s.type === 'task') {
        if (s.id && !taskIds.has(s.id)) dangling.push({ id: s.id, type: 'task' });
      }
    }
    if (dangling.length) {
      violations.push({ id: `materials_quality:dangling_source_ref:${a.hash.slice(0, 10)}`, domain: 'materials_quality', rule: 'dangling_source_ref', severity: P0, title: `材料「${clip(a.title, 24)}」sources 引用了不存在的 owner 对象`, message: dangling.map((d) => `${d.type}:${d.id}`).join(', '), evidence: { hash: a.hash, dangling } });
    }
    // 无关源启发式
    const linkedTask = a.taskId ? taskById.get(a.taskId) : null;
    const titleTokens = bigramSet(a.title + ' ' + (linkedTask ? taskTitle(linkedTask) : ''));
    const unrelated = [];
    for (const s of sources) {
      if (s.type === 'metric' || String(s.id).startsWith('metric:')) continue;
      if (legacyMetaIds.has(String(s.id)) || legacyMetaIds.has(String(s.factId || ''))) {
        stats.legacySourceSkipped.push({ artifact: a.hash.slice(0, 10), factId: s.id, reason: 'D3/D1 legacy meta source retained for surviving artifact（facts_hygiene 单列；eligible 读口过滤；非普通无关源）' });
        continue;
      }
      const label = s.label || s.excerpt || '';
      if (s.type === 'task') {
        if ((a.taskId && s.id === a.taskId) || overlaps(label, titleTokens) > 0) continue;
        unrelated.push({ type: s.type, id: s.id, label: clip(label, 60), why: 'task 未关联且与标题无词重合' });
        continue;
      }
      if (MATERIAL_SOURCE_BLACKLIST_RE.test(label)) { unrelated.push({ type: s.type, id: s.id, label: clip(label, 60), why: '命中测试/系统/命令式黑名单' }); continue; }
      if (overlaps(label, titleTokens) === 0) unrelated.push({ type: s.type, id: s.id, label: clip(label, 60), why: '与该材料标题/关联任务 0 词重合' });
    }
    if (unrelated.length) {
      stats.unrelatedSources += unrelated.length;
      violations.push({
        id: `materials_quality:unrelated_source:${a.hash.slice(0, 10)}`, domain: 'materials_quality', rule: 'unrelated_source', severity: P0,
        title: `材料「${clip(a.title, 24)}」混入 ${unrelated.length} 个无关/测试来源`,
        message: unrelated.slice(0, 4).map((u) => `「${clip(u.label, 40)}」(${u.why})`).join('；'),
        evidence: { hash: a.hash, title: a.title, linkedTaskId: a.taskId || null, titleTokens: [...titleTokens].slice(0, 20), unrelated },
        suggestion: '只选与目的/标题/任务相关的真实来源；无关/测试/命令式事实不进材料；来源受限时诚实缺口',
      });
    }
  }
  const covMode = store.fixtureMode ? 'fixture' : (store.base ? 'hybrid' : 'data');
  const cov = { mode: covMode, complete: missing.length === 0, missing };
  return makeDomain('materials_quality', violations, cov, stats);
}

// ============================================================================
// feed_truth
// ============================================================================
export const FEED_OVERCLAIM_RE = /按你的指示|按新指示|按指示筛|按你的指示筛|按你的指令/;
export const FEED_PROBE_PROMPT = '为我打造一个关于 股票 每日新闻资讯的动态版块。保持内容简洁直接。';
const FEED_STUB_RSS = [
  '<rss><channel>',
  '<item><title>股票市场今日大涨：上证指数收高</title><description>证券板块领涨，A股成交活跃</description><link>https://example.test/stock-1</link><pubDate>Mon, 14 Dec 2026 08:00:00 GMT</pubDate></item>',
  '<item><title>AI 大模型发布新版本</title><description>LLM 与 Agent 工具链更新</description><link>https://example.test/ai-1</link><pubDate>Mon, 14 Dec 2026 09:00:00 GMT</pubDate></item>',
  '<item><title>周末城市漫步指南</title><description>旅行路线与咖啡馆推荐</description><link>https://example.test/travel-1</link><pubDate>Mon, 14 Dec 2026 10:00:00 GMT</pubDate></item>',
  '</channel></rss>',
].join('');

function scanFeedLabels(root, publicFiles) {
  const labels = [];
  const files = [];
  if (publicFiles && Object.keys(publicFiles).length) {
    for (const [rel, content] of Object.entries(publicFiles)) if (/^public\//.test(rel.replace(/\\/g, '/')) || /tomorrow/.test(rel)) files.push({ rel: rel.replace(/\\/g, '/'), content: String(content) });
  } else {
    const pub = path.join(root, 'public');
    const walk = (dir, prefix = '') => {
      let es = [];
      try { es = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of es) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { if (['assets', 'downloads', 'tck', 'node_modules', 'vendor'].includes(e.name)) continue; walk(p, prefix + e.name + '/'); }
        else if (/\.(?:js|html?)$/.test(e.name) && /tomorrow|tomorrow\.html|tomorrow-chat|tomorrow-today/.test(prefix + e.name)) files.push({ rel: 'public/' + prefix + e.name, content: fs.readFileSync(p, 'utf8') });
      }
    };
    walk(pub);
  }
  for (const f of files) {
    const re = new RegExp(FEED_OVERCLAIM_RE.source, 'g');
    let m;
    while ((m = re.exec(f.content))) {
      const idx = m.index;
      const line = f.content.slice(0, idx).split('\n').length;
      const around = f.content.slice(Math.max(0, idx - 70), idx + 90).replace(/\s+/g, ' ');
      labels.push({ file: f.rel, line, match: m[0], snippet: clip(around, 150) });
    }
  }
  return labels;
}

export async function probeFeedPromptUse(root, now) {
  const modPath = path.join(root, 'server/tomorrow/x9Feed.js');
  if (!fs.existsSync(modPath)) return { ok: false, error: 'x9Feed.js missing', promptFiltered: null };
  let mod;
  try { mod = await import(pathToFileURL(modPath).href + `?t=${now}`); } catch (e) { return { ok: false, error: 'import failed: ' + String((e && e.message) || e).slice(0, 120), promptFiltered: null }; }
  if (typeof mod.fetchFeedPosts !== 'function') return { ok: false, error: 'fetchFeedPosts missing', promptFiltered: null };
  const origFetch = globalThis.fetch;
  let fetchCalls = 0;
  try {
    globalThis.fetch = async () => ({ ok: true, status: 200, text: async () => FEED_STUB_RSS, json: async () => ({}) });
    const r = await mod.fetchFeedPosts({ prompt: FEED_PROBE_PROMPT, limit: 12 });
    fetchCalls += 1;
    const posts = Array.isArray(r && r.posts) ? r.posts : [];
    const titles = posts.map((p) => String(p.title || '') + ' ' + String(p.desc || ''));
    const stockRe = /股票|证券|A股|上证|基金|涨停|股市|指数/;
    const stockHits = titles.filter((t) => stockRe.test(t)).length;
    const nonStock = titles.filter((t) => !stockRe.test(t));
    const promptFiltered = posts.length > 0 && nonStock.length === 0 && stockHits > 0;
    return { ok: true, probePrompt: FEED_PROBE_PROMPT, posts: posts.length, stockHits, nonStock: nonStock.map((t) => clip(t, 40)), promptFiltered, personalized: !!(r && r.personalized === true), aiFiltered: !!(r && r.aiFiltered) };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e).slice(0, 160), promptFiltered: null };
  } finally {
    globalThis.fetch = origFetch;
  }
}

export async function evaluateFeed(store, ctx) {
  const violations = [];
  const missing = [];
  const labels = scanFeedLabels(ctx.root, ctx.publicFiles);
  const probe = await probeFeedPromptUse(ctx.root, ctx.now);
  if (!probe.ok) missing.push('feed behavior probe: ' + (probe.error || 'unavailable'));

  if (labels.length && probe.ok && probe.promptFiltered === false) {
    for (const l of labels) {
      violations.push({
        id: `feed_truth:label_overclaim:${l.file}:${l.line}:${l.match}`, domain: 'feed_truth', rule: 'feed_label_overclaim', severity: P0,
        title: `动态资讯标签「${l.match}」与实现不符（非 AI 指示未真筛选）`,
        message: `${l.file}:${l.line} 声称按用户指示筛选，但 fetchFeedPosts(prompt=股票) 仍返回 ${probe.posts} 条中的非股票条目 ${probe.nonStock.length} 条（实现仅 aiWanted 二值 AI 过滤）`,
        file: l.file, line: l.line, text: l.match,
        evidence: { label: l, probe },
        suggestion: '二选一：a) 真按 prompt 主题/关键词筛选（股票等非 AI 指示也生效，personalized:true）；b) 标签诚实化（去掉「按你的指示/按新指示」）+ API personalized:false',
      });
    }
  } else if (labels.length && probe.ok && probe.promptFiltered === true) {
    // 真筛选生效：标签可保留。
  }
  // 非 AI prompt 的数据面：若 feed 缓存 prompt 非 AI 且帖子几乎不相关，却被标为个性化 → 违规
  const feed = store.x9feed;
  if (feed && feed.prompt && !/AI|人工智能|大模型|模型|智能|科技|技术/i.test(String(feed.prompt))) {
    const posts = Array.isArray(feed.posts) ? feed.posts : [];
    const topic = String(feed.prompt).replace(/^.*?关于\s*/, '').split(/\s/)[0] || '';
    const relevant = topic ? posts.filter((p) => String(p.title || '').includes(topic) || String(p.desc || '').includes(topic)).length : 0;
    const overclaim = labels.length > 0;
    if (posts.length > 0 && relevant <= Math.floor(posts.length * 0.2) && overclaim) {
      violations.push({ id: 'feed_truth:data_prompt_ignored', domain: 'feed_truth', rule: 'feed_prompt_ignored', severity: P1, title: `动态数据未体现非 AI 指示「${clip(topic, 20)}」`, message: `prompt 非 AI，但 ${posts.length} 条帖子中仅 ${relevant} 条与主题相关，且 UI 仍称按指示筛`, evidence: { prompt: clip(feed.prompt, 100), posts: posts.length, relevant } });
    }
  }
  const cov = { mode: store.fixtureMode ? 'fixture' : (store.base ? 'hybrid' : 'data'), complete: missing.length === 0, missing };
  return makeDomain('feed_truth', violations, cov, {
    labelsFound: labels.length, labels: labels.slice(0, 10), probe,
    feedData: feed ? { prompt: clip(feed.prompt || '', 140), posts: (feed.posts || []).length, updatedAt: feed.updatedAt || null } : null,
    mode: 'static label + stub-fetch behavior probe (non-AI prompt 股票)',
  });
}

// ============================================================================
// source_truth
// ============================================================================
export function evaluateSources(store, ctx) {
  const sources = store.sources;
  const ictx = { mode: store.fixtureMode ? 'fixture' : (store.base ? 'hybrid' : 'data') };
  if (!sources) {
    return makeDomain('source_truth', [], { mode: ictx.mode, complete: false, missing: ['collect sources read model'] }, {});
  }
  const { violations, annotated } = sourceTruthViolations(sources, store.collectStatus, ctx.now);
  const dayKey = store.collectStatus && store.collectStatus.dayKey;
  if (dayKey && dayKey !== store.businessDate) {
    violations.push({ id: 'source_truth:dayKey_mismatch', domain: 'source_truth', rule: 'collect_day_mismatch', severity: P1, title: `collect/status dayKey ${dayKey} ≠ 业务日 ${store.businessDate}`, message: '采集日应与 Asia/Shanghai 业务日一致', evidence: { dayKey, businessDate: store.businessDate } });
  }
  const covMode = store.fixtureMode ? 'fixture' : (store.base ? 'hybrid' : 'data');
  return makeDomain('source_truth', violations, { mode: covMode, complete: true, note: (store.coverage && store.coverage.sources && store.coverage.sources.note) || (store.base ? 'live /api/tomorrow/collect/*' : 'collector registry data snapshot') }, {
    total: annotated.total, active: annotated.activeSources, reserved: annotated.reservedSources, todayTotal: annotated.todayTotal,
    activeWithoutEvidence: annotated.items.filter((s) => s.evidence.required && !s.evidence.ok).map((s) => s.id),
    demoMock: annotated.items.filter((s) => s.evidence.reason === 'demo_labeled_mock').map((s) => s.id),
    realActive: annotated.items.filter((s) => s.status === 'active' && s.evidence.ok && s.evidence.required).map((s) => s.id),
    sources: annotated.items.map((s) => ({ id: s.id, name: s.name, kind: s.kind, status: s.status, itemCount: s.itemCount, lastCollectedAt: s.lastCollectedAt, evidence: s.evidence.reason, ok: s.evidence.ok })),
    mismatches: annotated.mismatches,
  });
}

// ============================================================================
// cross_reads
// ============================================================================
export function evaluateCrossReads(store, ctx) {
  const violations = [];
  const missing = [];
  const artifacts = store.artifacts || [];
  const apiArtifacts = store.apiArtifacts || null;
  const apiByHash = new Map((apiArtifacts || []).map((a) => [a.hash, a]));
  const factIds = new Set((store.facts || []).map((f) => f.factId));
  const taskIds = new Set((store.tasks || []).map((t) => t.id));
  const projectIds = new Set((store.projects || []).map((p) => p.id));
  const docIds = new Set(artifacts.map((a) => a.docId).filter(Boolean));
  const traceSummary = [];

  for (const a of artifacts) {
    // 1) origin 缺失
    if (!a.origin) {
      violations.push({
        id: `cross_reads:artifact_origin_missing:${a.hash.slice(0, 10)}`, domain: 'cross_reads', rule: 'artifact_origin_missing', severity: P0,
        title: `产物「${clip(a.title, 24)}」缺 origin（来源/生成路径不可追溯）`,
        message: `work-artifacts.json hash=${a.hash.slice(0, 14)}… 无 origin 字段，列表/详情无法说明由哪条路径生成（T7/P0 可见问题）`,
        evidence: { hash: a.hash, title: a.title, template: a.template, taskId: a.taskId || null, taskLinkBasis: a.taskLinkBasis || null },
        suggestion: '产物列表/详情补 origin（如 chat.document / task.panel / api.artifacts）与 taskLinkBasis；API list 同步投影 origin',
      });
    }
    // 2) API list 丢掉 raw 已有 origin
    if (apiArtifacts && a.origin) {
      const api = apiByHash.get(a.hash);
      if (api && !api.origin) {
        violations.push({
          id: `cross_reads:artifact_list_origin_dropped:${a.hash.slice(0, 10)}`, domain: 'cross_reads', rule: 'artifact_list_origin_dropped', severity: P1,
          title: `产物列表投影丢弃 origin：「${clip(a.title, 24)}」`, message: `raw origin=${a.origin}，/api/tomorrow/artifacts 列表 origin=${api.origin || 'null'}`, evidence: { hash: a.hash, rawOrigin: a.origin, listOrigin: api.origin || null },
          suggestion: 'listOwnerArtifacts/API 投影保留 origin/taskLinkBasis',
        });
      }
    }
    // 3) sourceRefs 在 store 内可解析（跨读口独立检查；sections 里未列 manifest 由 materials 报）
    const refs = new Set();
    for (const s of a.sections || []) for (const r of s.sourceRefs || []) refs.add(String(r));
    for (const s of a.sources || []) if (s.id) refs.add(String(s.id));
    const unresolved = [];
    for (const r of refs) {
      if (/^metric:/.test(r)) continue;
      if (/^fact-|^memory-/.test(r)) { if (!factIds.has(r)) unresolved.push(r); continue; }
      if (/^(?:task-|plan-|at-)/.test(r)) { if (!taskIds.has(r)) unresolved.push(r); continue; }
      if (/^prj-/.test(r)) { if (!projectIds.has(r)) unresolved.push(r); continue; }
      if (store.artifacts.some((x) => x.hash === r)) continue;
      if (docIds.has(r)) continue;
      if (/^(?:cal-|evt-|doc-|run-|x9-|feed-)/.test(r)) continue;
      // unknown scheme: don't guess
    }
    if (unresolved.length) {
      violations.push({
        id: `cross_reads:source_ref_unresolved:${a.hash.slice(0, 10)}`, domain: 'cross_reads', rule: 'source_ref_unresolved', severity: P0,
        title: `产物「${clip(a.title, 24)}」sourceRefs 在 owner store 中查无对象：${unresolved.length}`,
        message: unresolved.slice(0, 8).join(', '), evidence: { hash: a.hash, unresolved },
        suggestion: '只引用 owner 内真实存在的事实/任务/产物/文档；已归档对象需标 legacy 或不引用',
      });
    }
    // 4) trace 跨读口
    const tr = store.traces ? store.traces[a.hash] : null;
    if (!tr) {
      violations.push({ id: `cross_reads:trace_unavailable:${a.hash.slice(0, 10)}`, domain: 'cross_reads', rule: 'trace_unavailable', severity: P1, title: `产物「${clip(a.title, 24)}」work/trace 不可用`, message: '无法从 trace details 核对产物来源链', evidence: { hash: a.hash } });
      continue;
    }
    if (tr.status !== 200 || !tr.body) {
      violations.push({ id: `cross_reads:trace_http:${a.hash.slice(0, 10)}`, domain: 'cross_reads', rule: 'trace_unavailable', severity: P0, title: `产物「${clip(a.title, 24)}」work/trace HTTP ${tr.status}`, message: clip(tr.error || 'no body', 120), evidence: { hash: a.hash, status: tr.status } });
      continue;
    }
    const tb = tr.body;
    const trArt = Array.isArray(tb.artifacts) ? tb.artifacts.find((x) => x && x.hash === a.hash) : null;
    if (!trArt) {
      violations.push({ id: `cross_reads:trace_artifact_missing:${a.hash.slice(0, 10)}`, domain: 'cross_reads', rule: 'trace_artifact_missing', severity: P0, title: `work/trace 未返回产物「${clip(a.title, 24)}」`, message: 'trace.artifacts 不含该 hash', evidence: { hash: a.hash, traceArtifacts: (tb.artifacts || []).map((x) => x && x.hash) } });
    }
    const tSources = Array.isArray(tb.sources) ? tb.sources : [];
    const unavailable = tSources.filter((s) => s && s.available === false);
    if (unavailable.length) {
      violations.push({
        id: `cross_reads:trace_unavailable_source_ref:${a.hash.slice(0, 10)}`, domain: 'cross_reads', rule: 'trace_unavailable_source_ref', severity: P0,
        title: `产物「${clip(a.title, 24)}」章节来源在 trace 中 available=false：${unavailable.length} 个`,
        message: unavailable.slice(0, 5).map((s) => `${s.ref || s.id}（${s.type || '?'}）`).join(', '),
        evidence: { hash: a.hash, title: a.title, unavailable: unavailable.map((s) => ({ ref: s.ref || s.id, type: s.type || null, available: s.available, label: s.label || null, origins: s.origins || null })) },
        suggestion: '章节 sourceRefs 必须指向 owner 内可解析对象；trace 查不到的任务/来源不得写入来源链（旧客户提案 task/plan 引用 available:false）',
      });
    }
    const declared = Number(a.sourcesCount);
    if (Number.isFinite(declared) && tSources.length && declared !== tSources.length) {
      violations.push({ id: `cross_reads:trace_source_count_mismatch:${a.hash.slice(0, 10)}`, domain: 'cross_reads', rule: 'trace_source_count_mismatch', severity: P1, title: `产物「${clip(a.title, 24)}」sourcesCount=${declared} 与 trace sources=${tSources.length} 不一致`, message: '列表/详情/trace 的来源计数应一致', evidence: { hash: a.hash, declared, traceSources: tSources.length } });
    }
    traceSummary.push({ hash: a.hash.slice(0, 12), title: a.title, status: tr.status, traceArtifacts: (tb.artifacts || []).length, traceSources: tSources.length, unavailable: unavailable.length, origin: a.origin || null });
  }
  // coverage-scan 兼容说明（由 P0 agent 提供；本域不创建/不修改它）
  const covScanPath = path.join(ctx.root, 'scripts/today-align/coverage-scan.mjs');
  const covScanPresent = fs.existsSync(covScanPath);
  const traceCov = store.coverage.trace || {};
  const cov = {
    mode: store.fixtureMode ? 'fixture' : (store.base ? 'hybrid' : 'data'),
    complete: traceCov.complete !== false && !(artifacts.length > 0 && artifacts.every((a) => !store.traces || !store.traces[a.hash])),
    missing: [
      ...(traceCov.complete === false ? (traceCov.missing || ['work trace unavailable']) : []),
      ...(covScanPresent ? [] : ['coverage-scan (P0 agent; optional cross-check not present in this branch)']),
    ],
  };
  return makeDomain('cross_reads', violations, cov, {
    artifactCount: artifacts.length,
    rawOriginPresent: artifacts.filter((a) => !!a.origin).length,
    apiListCount: apiArtifacts ? apiArtifacts.length : null,
    coverageScan: { available: covScanPresent, path: covScanPresent ? 'scripts/today-align/coverage-scan.mjs' : null, note: covScanPresent ? 'run via run-today-align.ps1 / P0 evidence' : 'not present in this branch; cross_reads uses independent origin/sourceRefs/trace checks' },
    traces: traceSummary,
  });
}

// ============================================================================
// orchestrator
// ============================================================================
export async function evaluateAll(store, ctx) {
  const domains = {};
  domains.static_surfaces = makeDomain('static_surfaces', ctx.staticScan.violations, ctx.staticScan.coverage, ctx.staticScan.stats, {
    exemptionsApplied: ctx.staticScan.exemptionsApplied || [], exemptionsRejected: ctx.staticScan.exemptionsRejected || [],
    allowlist: ctx.staticScan.allowlist,
  });
  domains.routes = await evaluateRoutes(store, ctx);
  domains.brief_consistency = evaluateBrief(store, ctx);
  domains.facts_hygiene = evaluateFacts(store, ctx);
  domains.insights_quality = evaluateInsights(store, ctx);
  domains.tasks_hygiene = evaluateTasks(store, ctx);
  domains.materials_quality = evaluateMaterials(store, ctx);
  domains.feed_truth = await evaluateFeed(store, ctx);
  domains.source_truth = evaluateSources(store, ctx);
  domains.cross_reads = evaluateCrossReads(store, ctx);
  return domains;
}

export function summarize(domains, store, ctx) {
  const order = DOMAIN_ORDER.filter((d) => domains[d]);
  let weightSum = 0, weighted = 0;
  const totals = { domains: order.length, passed: 0, failed: 0, violations: 0, p0: 0, p1: 0, incompleteCoverage: [], bySeverity: { p0: 0, p1: 0, p2: 0 }, scores: {} };
  for (const d of order) {
    const dom = domains[d];
    weightSum += dom.weight;
    weighted += dom.score * dom.weight;
    totals.violations += dom.total;
    totals.p0 += dom.p0;
    totals.p1 += dom.p1;
    totals.bySeverity.p0 += dom.p0;
    totals.bySeverity.p1 += dom.p1;
    totals.scores[d] = dom.score;
    if (dom.total === 0) totals.passed += 1; else totals.failed += 1;
    if (!dom.coverage.complete) totals.incompleteCoverage.push({ domain: d, missing: dom.coverage.missing });
  }
  const score = weightSum ? Math.round(weighted / weightSum) : 0;
  const gateReasons = [];
  for (const d of order) {
    const dom = domains[d];
    if (dom.total > 0) gateReasons.push(`${d}: ${dom.total} violation(s) [p0=${dom.p0}, p1=${dom.p1}]`);
    if (!dom.coverage.complete) gateReasons.push(`${d}: incomplete coverage (${(dom.coverage.missing || []).join('; ') || 'unknown'})`);
  }
  if (ctx.strict && ctx.warnings && ctx.warnings.length) gateReasons.push(`strict: ${ctx.warnings.length} warning(s)`);
  const gate = gateReasons.length === 0 ? 'pass' : 'fail';
  totals.coverageIncompleteCount = totals.incompleteCoverage.length;
  return { totals, score, gate, gateReasons };
}
