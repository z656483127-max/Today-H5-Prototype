import {objectReportFor} from '../readModels/reportPolicy.js';
// decide.js —— 判断单一入口（J1）。feed 路由只取数并调用 buildDecideContext + decideFeed。
// 优先级链（任务书 §3.3）：
//   ① 禁提 muted ………… 不进 feed（禁忌区可恢复）
//   ② 执行未成功 ……… skip（EXEC_FAILED）
//   ③ 显式反馈 ………… dismiss / not_interested → skip（可撤回）
//   ④ 显式信号 ………… 唤醒 wake → keep（当日跳过 ⑤–⑦）；稍后 → later（到期恢复）；完成 done → 一句话
//   ⑤ 四参数 judge4 v1 … 关系太远→延后（不再不给：只有禁忌一票否决）；状态来源 default / inferred 且样本 <10：延后只降为 reform（A5，红线 4）
//   ⑥ 偏好「简洁」 …… keep → reform
//   ⑦ 影子（同主题不感兴趣）→ keep → reform（可撤回）
//   ⑧ 屏蔽链（task>theme>global）命中 → skip（K3 拦截优先级不变：最后拦截、可撤回）
// 红线：零模型调用（静态审计锁定）；GET 零写入（本模块只读）；无评分/百分比/置信度字段。
import { withStoreProfile } from './storeContext.js';
import { readTaskSignals } from '../readModels/notificationHold.js';
import { taskSuppression } from './notificationPolicy.js';
export { notificationHoldForTask } from '../readModels/notificationHold.js';
import { judge4, importanceOf, formOf, ENGINE, PARAMS, LABEL, VERDICT_TO_DECISION } from './judge4.js';
import { tagsOfTask } from './itemTags.js';
import { tagBehavior } from './behaviorTag.js';
import { reasonOf, groupOf, SILENT_GROUPS } from './reasons/catalog.js';
import { createWakeStore } from '../../store/wakeStore.js';
import { shadowFor } from '../feedbackShadow.js';
import { applyFeedbackDecision } from '../feedbackDecision.js';
import { inferCapacity } from '../capacityInfer.js';
import { SCENES } from '../sceneContext.js';
import { buildDayState } from './dayState.js';
import { windowOf, timingFromWindow, combineForm, stateFormOnly, leaningOf, sortFeed, orderWhy, WINDOW_LABEL } from './valueOrder.js';
import { selectionOf, selectionLists } from '../contracts/pipelineStates.js';
import { fairFeedEnabled, importanceLedgerEnabled, importanceDeferralMax } from '../pipelineFlags.js';

export const MIN_SAMPLES = 10; // 红线 4：推断样本 <10 只改形态，不筛掉信息
const DECISION_TO_VERDICT = { give_now: 'keep', give_brief: 'reform', later: 'defer', skip: 'drop' };

// D2：显式状态头 `x-tomorrow-state: capacity=ok;context=home;relation=core;timing=yes`（演示期无状态、不落库；非法值忽略）
export function parseStateHeader(raw) {
  const out = {};
  for (const part of String(raw || '').split(';')) {
    const [k, v] = part.split('=').map((x) => String(x || '').trim());
    if (PARAMS[k] && PARAMS[k].includes(v)) out[k] = v;
  }
  return out;
}

// 此刻状态：每个参数带 source ∈ explicit / inferred / default（+ samples）。
//   context：显式头 > 场景状态（你在面板/接口选的 = explicit）> 未设（null，不按情境判断）
//   capacity：显式头 > 任务计数规则推断（inferred，samples=计入的计划任务数）
//   relation：显式头 > 未设（null，不按关系筛）——你自己的任务恒为核心层，本参数只对外部信息生效
//   timing：显式头 > 默认「合适」（default）
export function resolveUserState({ header = {}, stateHints = {}, scene = null, tasks = [], now = Date.now() } = {}) {
  const P = {};
  const source = {};
  const samples = {};
  if (header.context) { P.context = header.context; source.context = 'explicit'; }
  else if (SCENES.includes(scene)) { P.context = scene; source.context = 'explicit'; }
  else { P.context = null; source.context = 'default'; }
  if (header.capacity) { P.capacity = header.capacity; source.capacity = 'explicit'; }
  else if (stateHints.capacity) { P.capacity = stateHints.capacity; source.capacity = 'inferred'; }
  else {
    const plan = tasks.filter((t) => t && t.taskType === 'plan');
    const today = new Date(now).toDateString();
    const pendingCount = plan.filter((t) => (t.disposition || 'pending') === 'pending' && t.status === 'succeeded').length;
    const todayDoneCount = plan.filter((t) => t.disposition === 'done' && new Date(t.createdAt || 0).toDateString() === today).length;
    const inf = inferCapacity({ pendingCount, todayDoneCount, scene: P.context || 'work', hour: new Date(now).getHours() });
    P.capacity = inf.ok ? ({ enough: 'ok', tight: 'tight', full: 'full' }[inf.capacity] || 'ok') : 'ok';
    source.capacity = inf.ok ? 'inferred' : 'default';
    samples.capacity = plan.length;
  }
  if (header.relation) { P.relation = header.relation; source.relation = 'explicit'; }
  else { P.relation = null; source.relation = 'default'; }
  if (header.timing) { P.timing = header.timing; source.timing = 'explicit'; }
  else if (stateHints.timing) { P.timing = stateHints.timing; source.timing = 'inferred'; }
  else { P.timing = 'yes'; source.timing = 'default'; }
  return { params: P, source, samples, timingWhy: source.timing === 'inferred' ? stateHints.timingWhy : undefined };
}

// 状态来源是否足以「筛掉」信息（A5）：只有 explicit，或 inferred 且样本 ≥10。
export function canFilter(param, state) {
  const s = state.source[param];
  if (s === 'explicit') return true;
  return s === 'inferred' && (state.samples[param] || 0) >= MIN_SAMPLES;
}

// ⑤ 带 A5 约束的四参数判断。未设参数（null）按「不限制」处理：context→条目自身情境、relation→外围层（都放行）。
export function judgeWithState(tags, state, importanceOptions = {}) {
  const P = {
    capacity: state.params.capacity,
    context: state.params.context || ({ 工作: 'work', 通勤: 'commute', 居家: 'home', 休息: 'rest' }[(tags.ctx || [])[0]] || 'work'),
    relation: state.params.relation || 'low',
    timing: state.params.timing,
  };
  const j = judge4(tags, P, importanceOptions);
  if (state.params.context === null) j.steps = j.steps.map((s) => (s.key === 'context' && s.status !== 'skip' ? { ...s, text: '情境未设，不按情境判断' } : s));
  if (state.params.relation === null) j.steps = j.steps.map((s) => (s.key === 'relation' && s.status !== 'skip' ? { ...s, text: '此刻关系范围未设，不按关系筛' } : s));
  let verdict = j.verdict;
  const modifiers = [];
  // 价值排序裁决（设计团队 2026-11-30；Q1=a）：只有禁忌一票否决。关系太远不再「不给」，改为延后进「今天压下的」
  // （REL_TOO_FAR 分组，可「现在就看」）。judge4 引擎本身保持 B2 规格（黄金 6/6 作为规格一致性），重映射只在产品层。
  if (verdict === 'drop' && j.code === 'REL_TOO_FAR') verdict = 'defer';
  if (verdict === 'defer' && j.decidedBy && !canFilter(j.decidedBy, state)) {
    verdict = 'reform';
    modifiers.push(reasonOf('STATE_UNCONFIRMED', { param: LABEL_PARAM[j.decidedBy], source: state.source[j.decidedBy] }, 'modifier'));
  }
  return { ...j, verdict, rawVerdict: j.verdict, modifiers, P };
}
const LABEL_PARAM = { capacity: '容量', context: '情境', relation: '关系', timing: '时机' };

// 一次请求只建一次上下文（K5：反馈快照、规则表、唤醒表都只读一次，GET 零写入）。
export function buildDecideContext({ actor, tasks, prefs, fbSnapshot, suppressionRules, scene, header, stateHints, calendarEntries = [], brakeReviews = new Map(), now = Date.now(), wakeStore = createWakeStore(), profileStore, env = process.env }) {
  const profileInput = withStoreProfile({}, {actor,nowMs:now,store:profileStore,env});
  let wakes = new Map();
  try { wakes = wakeStore.activeFor(actor, now); } catch { wakes = new Map(); }
  return {
    ...profileInput, importanceMode:env.JUDGE_IMPORTANCE_V2==='1'?'tristate':'legacy', actor, now, fbS: fbSnapshot, suppressionRules: suppressionRules || [], brakeReviews,
    concise: (prefs || []).some((p) => String(p.text || '').includes('简洁')),
    state: resolveUserState({ header, stateHints, scene, tasks, now }), wakes, prefs: prefs || [],
    day: buildDayState({ calendarEntries, prefs, nowMs: now }),
    // G3 ②（开关默认关）：重要度延迟账（读侧叠加）与公平排期；关时不改变任何输出形状。
    importanceLedgerOn: importanceLedgerEnabled(env),
    maxDeferral: importanceDeferralMax(env),
    fairFeed: fairFeedEnabled(env),
  };
}

// G3 ②：把账本（挂起次数/放弃）叠加到判断条目上；feed 只读，不写账（GET 零写入）。
// 旧条目/无账本 → selection 按当前 decision 现算、count=0（不编造历史）。
export function applyImportanceRead(item, ctx) {
  if (!ctx?.importanceLedgerOn || !item || !item.judgment) return item;
  const row = ctx.importanceLedger?.get(item.id) || null;
  const importance = item.judgment.importance;
  const selection = row?.selection || selectionOf({ importance, decision: item.decision });
  const deferralCount = Number.isSafeInteger(row?.deferralCount) ? row.deferralCount : 0;
  const pendingSince = typeof row?.pendingSince === 'string' ? row.pendingSince : null;
  let decision = item.decision;
  let reason = item.reason;
  let judgment = { ...item.judgment, selection, importanceDeferralCount: deferralCount, importancePendingSince: pendingSince };
  if (selection === 'abandoned' && (decision === 'later' || decision === 'skip')) {
    decision = 'skip';
    const text = '这条被延后 ' + deferralCount + ' 次仍不够重要，已放弃（历史保留，可撤回）';
    judgment = { ...judgment, decision: 'skip', verdict: 'drop', code: 'IMPORTANCE_DEFERRAL_EXCEEDED',
      reasons: [...(judgment.reasons || []), { code: 'IMPORTANCE_DEFERRAL_EXCEEDED', role: 'modifier', text, revocable: false }] };
    reason = (reason ? reason + '；' : '') + text;
  }
  return { ...item, decision, reason, judgment,
    deliveryAction: decision === 'skip' ? 'withhold' : item.deliveryAction };
}

// 单条任务 → feed 条目（null = 不进 feed：禁提）。
export function decideTask(t, ctx) {
  const { fbS, actor, now } = ctx;
  const { tsRec, taskState, kinds, dis, deferred, drop } = readTaskSignals(t, ctx);
  const brake = ctx.brakeReviews?.get(t.id);
  const manualOverride = brake?.overridden === true && brake.hold === false && t.status === 'succeeded';
  if (taskState === 'muted' && !manualOverride) return null; // ①
  const tags = tagsOfTask(t);
  const importanceOptions={importanceMode:ctx.importanceMode,text:[t.name,t.description,t.result?.title,...(Array.isArray(t.result?.items)?t.result.items.map(x=>x?.what):[])].filter(Boolean).join(' ')};
  const steps = [];
  const reasons = [];
  let verdict;
  let code;
  let judged = null;
  let effective = ctx.state;
  const woken = ctx.wakes.has(t.id);
  // 价值排序第 2 层：时机窗口。你对这条有反馈/标稍后 → 撤销关键词提档（误伤纠错闭环）
  const win = windowOf(t, now, { suppressBump: kinds.length > 0 || deferred });
  let combined = null;
  // A correction waives the reviewed task-local gates, not the current judgment.
  // New explicit timing/context constraints still run through judgeWithState below.
  if (drop && !manualOverride) { verdict = 'drop'; code = drop.code; steps.push({ key: 'explicit', status: 'decide', text: drop.text }); }
  else if (woken) { verdict = 'keep'; code = 'USER_WAKE'; steps.push({ key: 'explicit', status: 'decide', text: '你今天点了「现在就看」，跳过参数判断' }); }
  else if (deferred && !manualOverride) { verdict = 'defer'; code = 'USER_DEFERRED'; steps.push({ key: 'explicit', status: 'decide', text: '你标记了稍后' }); }
  else if (dis === 'done') { verdict = 'reform'; code = 'DONE'; steps.push({ key: 'explicit', status: 'decide', text: '已完成，只留一句' }); }
  else {
    // 价值排序第 2 层 → judge4 时机参数（同一指标两层用）：只在时机未显式指定时，由窗口/安静时段补来源
    let st = ctx.state;
    if (st.source.timing === 'default') {
      const tw = timingFromWindow(win.window, { quietActive: !!(ctx.day && ctx.day.quiet.active) });
      if (tw) st = { ...st, params: { ...st.params, timing: tw.timing }, source: { ...st.source, timing: 'derived' }, timingWhy: tw.why };
    }
    effective = st;
    judged = judgeWithState(tags, st, importanceOptions); // ⑤
    if (st.timingWhy) judged.steps = judged.steps.map((x) => (x.key === 'timing' && x.status !== 'skip' ? { ...x, text: x.text + '（' + st.timingWhy + '）' } : x));
    const sf = stateFormOnly(judged.verdict, judged.code, win.window);
    if (sf) { judged.verdict = 'reform'; combined = sf.why; }
    const cf = combineForm(judged.verdict, win.window, st.params.capacity); // 组合作用：紧 × 容量满 → 一句话
    if (cf) { judged.verdict = 'reform'; combined = cf.why; }
    verdict = judged.verdict; code = judged.code;
    steps.push(...judged.steps);
    reasons.push(...judged.modifiers);
  }
  reasons.unshift(reasonOf(code, { ...(judged ? judged.ctx : {}), status: t.status, alsoNotInterested: kinds.includes('not_interested') }, 'main'));
  if (manualOverride) reasons.push({ code:'USER_BRAKE_OVERRIDE', role:'modifier', text:'你明确纠正了这条当前的软约束（可撤回）；本次仍按当前情境与时机判断', revocable:true });
  // ⑥ 偏好简洁 / ⑦ 影子：只把 keep 降为 reform（唤醒当日不受影响）
  const shadow = shadowFor({ store: fbS, actor, task: t });
  if (verdict === 'keep' && !woken && ctx.concise) { verdict = 'reform'; reasons.push(reasonOf('PREF_CONCISE', {}, 'modifier')); }
  const fbIn = verdict === 'keep' && !woken ? 'give_now' : VERDICT_TO_DECISION[verdict];
  const feedbackPolicy = applyFeedbackDecision(fbIn, shadow).policy; // 只在 keep 上生效（与既有口径一致）
  if (feedbackPolicy.applied) { verdict = 'reform'; reasons.push(reasonOf('SHADOW_TOPIC', {}, 'modifier')); }
  const report=objectReportFor({actor,task:t,feedback:fbS});
  if(report.active&&verdict==='keep'){verdict='reform';reasons.push({code:'OBJECT_REPORT',role:'modifier',text:'你举报过此版本，先简要呈现，待核对（可撤回）'});}
  // ⑧ 屏蔽链拦截（最后、可撤回）
  const hit = taskSuppression(t, ctx);
  if (hit.blocked && !manualOverride) { verdict = 'drop'; reasons.unshift(reasonOf('SUPPRESSED', {}, 'main')); }
  // Only narrow visible cards after all explicit gates.
  const relation = ctx.relationAdvice?.get(t.id);
  if (relation && (verdict === 'keep' || verdict === 'reform')) {
    if (relation.narrow && !woken && verdict === 'keep') verdict = 'reform';
    reasons.push({ code: 'RELATION_EVIDENCE', role: 'modifier', text: relation.reason,
      basis: relation.basis, revocable: true });
  }
  const mainCode = reasons[0].code;
  const decision = VERDICT_TO_DECISION[verdict];
  const conclusion = typeof t.result?.title === 'string' ? t.result.title : t.name || '未提供结论';
  // The content label is independent of the delivery decision.
  const behavior = tagBehavior({ text: [t.name, conclusion].filter(Boolean).join(' ') });
  const p = effective;
  return {
    id: t.id,
    behavior: behavior.behavior || '',
    behaviorLabel: behavior.label || '',
    behaviorBasis: behavior.basis || '',
    behaviorSource: behavior.behavior ? 'rule' : null,
    deliveryAction: verdict === 'defer' ? 'wait' : verdict === 'drop' ? 'withhold' : 'present',
    calendarRelation: win.anchor.relation,
    calendarDayOffset: win.anchor.dayOffset,
    calendarLabel: win.anchor.daysLabel,
    decision,
    reason: reasons.map((r) => r.text).join('；'),
    executionStatus: t.status,
    disposition: dis,
    taskState,
    deferredUntil: taskState === 'deferred' ? (tsRec.deferredUntil || null) : null,
    feedbackKinds: kinds,
    shadow,
    feedbackPolicy,
    ...(brake ? { brake } : {}),
    judgment: {
      importance: judged?.importance ?? importanceOf(tags, importanceOptions),
      order: (() => { const leaning = leaningOf(t, ctx.prefs || []); return { window: win.window, windowLabel: win.bumped ? '优先查看' : win.overdue ? '已过到期时间' : WINDOW_LABEL[win.window], dueAt: win.due.dueAt, duePrecision: win.due.precision, dueWhen: win.due.when, bumped: win.bumped, leaning, why: orderWhy({ ...win, leaning, combined }) }; })(),
      engine: ENGINE.name, version: ctx.importanceMode==='tristate'?'v2-tristate':ENGINE.version, verdict, decision, form: formOf(verdict), code: mainCode,
      group: verdict === 'keep' || verdict === 'reform' ? null : groupOf(mainCode),
      woken, reasons, steps,
      params: { capacity: p.params.capacity, context: p.params.context, relation: p.params.relation, timing: p.params.timing, source: { ...p.source }, samples: { ...p.samples } },
      tags: { imp: tags.imp, cap: tags.cap, ctx: tags.ctx, rel: tags.rel, origin: tags.origin, tagSource: tags.tagSource, tagWhy: tags.tagWhy },
    },
    ...(hit.blocked && !manualOverride ? { suppressed: true, suppressionId: hit.ruleId, suppression: { ruleId: hit.ruleId, scope: hit.scope, reason: hit.reason, expiresAt: hit.expiresAt, revocable: hit.revocable } } : {}),
  };
}

// 整批：条目 + 四态计数（只计数，不出百分比）+「今天没说的」分组（按理由，可唤醒/撤回）。
export function decideFeed(tasks, ctx) {
  const items = tasks.map(task => decideTask(task, ctx)).filter(Boolean).map(item => applyImportanceRead(item, ctx));
  return rankFeed(items, ctx);
}

export function rankFeed(items, ctx) {
  const sorted = sortFeed(items, { fairness: ctx?.fairFeed === true, now: ctx?.now });
  return { items: sorted, ...summarizeFeed(sorted),
    ...(ctx?.importanceLedgerOn ? { selection: selectionLists(sorted) } : {}),
    state: { engine: ENGINE.name, version: ENGINE.version, params: ctx.state.params, source: ctx.state.source, samples: ctx.state.samples, labels: LABEL, day: ctx.day || null } };
}

export function summarizeFeed(items) {
  const counts = { keep: 0, reform: 0, defer: 0, drop: 0 };
  for (const it of items) counts[DECISION_TO_VERDICT[it.decision]] += 1;
  const silent = SILENT_GROUPS.map((g) => ({ ...g, ids: items.filter((it) => it.judgment.group === g.group && (it.decision === 'later' || it.decision === 'skip')).map((it) => it.id) })).filter((g) => g.ids.length);
  return { counts, silent };
}
