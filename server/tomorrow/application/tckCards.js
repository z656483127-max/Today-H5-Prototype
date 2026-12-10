// TCK 今日卡生成主流程（应用服务 L4，任务 ⑩）。七刀对位：
//   采集 server/tck/sources（三源 collectFacts）→ 分类 classifyFacts（本文件：角色标注/去旧/去已完成/按时间排序）
//   → 判断 judge/cardTopics（规则硬闸：判断层屏蔽/压制项 + 用户禁忌 + 卡片反馈回避；再 AI 选题，经读取模型 readModels/tckGeneration L3 转交）
//   → 生成 generate/tckCard（AI 写卡 → 事实核对 → 闸门 → 打包；不过重写 1 次 → 规则模板卡）
//   → 存储 server/tck/store（指纹去重、归属人、每日上限、批次）→ 呈现（/api/tomorrow/tck/* + public/tck/today-tck.js）。
// 同步执行（单次约 5–15 秒）；同一 actor 同时只跑一个（进程内互斥），并发请求返回 409。
import { randomUUID } from 'node:crypto';
import { modelNowText, businessDayKey, businessTimeZone, localTimeText } from '../businessDay.js';
import { createProviderDispatch } from '../billing/providerDispatch.js';
import { tckModelPorts } from '../readModels/tckGeneration.js';
import { interruptBudgetFor } from '../readModels/pushInputs.js';
import { generateTckCards, starterCard, tabooHitsIn } from '../generate/tckCard.js';
import { readTodayFeed } from './feed.js';
import { mergedTabooEntries } from './taboos.js';
import { isOpenTask } from '../taskOpen.js';
import { storeForOwner } from '../authn/ownerStore.js';
import { taskSalience, dateAnchorAhead } from '../taskSalience.js';
import { normalizeLabels, ruleLabels } from '../../tck/sources/contract.mjs';

export const MAX_FACT_AGE_DAYS = 14;
export const ASSISTANT_TEXT_MAX = 160;
export const EVENING_FROM_HOUR = 17;
export const FACTS_CAP = 60;            // 判断层一次只看 60 条（与 cardTopics.MAX_FACTS_IN_PROMPT 一致）
export const RESERVED_PER_SOURCE = 10;  // 非对话源（任务/记忆/提问…）每源保底名额，防止被大量新对话挤出窗口
export const FATIGUE_DAYS = 2;          // 同一素材连续 ≥2 天进过卡、用户都没回应 → 视为"提醒疲劳"，无新进展不再提
export const GENERATE_DEADLINE_MS = 60_000; // 软截止：过点后不再发起新的模型调用（在途调用照常收尾，计费派发正常结算），未写成的卡落规则模板
// 同一 actor 同时只跑一个。挂在 globalThis：路由（打包进 Next 产物）与部署入口的预生成（原生 import）是两份模块实例，必须共用一把锁。
const running = (globalThis.__tckGenerating ??= new Set());

const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) + '…' : t; };

/**
 * 分类刀（纯函数）：把三源原始 Fact 整理成判断层能直接用的素材。
 * - 对话：按角色加前缀（"用户："原话 / "助手："短摘——选题与写卡 prompt 据此区分"建议"与"决定"）；
 * - 去掉 14 天前的对话与记忆（记忆里写了日子、7 天内就到的例外：生日/纪念日临近要能提）；去掉已完成/取消的任务；
 * - 任务按显著度（taskSalience：到点类过了就收、截止类逾期标「已过期 N 天」、久无动静改问「还要吗」、延后/划掉先不提）
 *   决定进不进、怎么标；「还要吗」一次最多 CONFIRM_PER_RUN 件，免得一屏全是追问；
 * - QA 卡答复（qa_answer）标注"用户回答了提问"，与助手建议区分；
 * - exclude：调用方给出的回避素材编号（反馈回避/提醒疲劳）在截断前剔除，不白占名额；
 * - 按时间新→旧排序；限 60 条且按来源保底（非对话源各保 min(10, 60/来源数) 条），避免旧但未完成的任务/长期记忆被新对话挤出判断窗口。
 */
// 与 server/tck/sources/contract.mjs KIND_LABEL 同表（应用层不反向依赖采集刀，故抄一份；契约测试保证一致）
export const CONNECTOR_KIND_LABEL = Object.freeze({ event: '日程', email: '邮件', document: '文档', contact: '联系人', reminder: '提醒事项', message: '消息' });

export const CONFIRM_PER_RUN = 2;      // 「这件还要吗」类任务一次最多进 2 件
const taskOfFact = (f) => ({ name: f.text, dueAt: f.meta?.dueAt ?? null, createdAt: f.meta?.createdAt ?? f.occurredAt, updatedAt: f.meta?.updatedAt ?? null,
  disposition: f.meta?.disposition ?? null, status: f.meta?.status, taskType: f.meta?.taskType, completedAt: f.meta?.completedAt });
const INTENT_OF_PHASE = { confirm: 'decide', review: 'record' };

export function classifyFacts(facts = [], { now = Date.now(), exclude = null, taskSignals = null } = {}) {
  const cutoff = now - MAX_FACT_AGE_DAYS * 86400e3;
  const skip = exclude instanceof Set ? exclude : new Set(Array.isArray(exclude) ? exclude : []);
  const out = [];
  for (const f of Array.isArray(facts) ? facts : []) {
    if (!f || typeof f.id !== 'string' || typeof f.text !== 'string' || !f.text.trim() || skip.has(f.id)) continue;
    const at = Date.parse(f.occurredAt);
    if (f.kind === 'task') {
      // 未完成口径与对话出口共用（taskOpen.js）：后台作业跑完=办完；plan 类 succeeded=已建成的待办，仍要办
      if (!isOpenTask(f.meta)) continue;
      // 显著度与对话出口共用（taskSalience.js）：不删任务，只决定今天提不提、怎么提
      const sig = taskSignals && typeof taskSignals.get === 'function' ? taskSignals.get(f.id) : null;
      const s = taskSalience(taskOfFact(f), { now, dismissals: sig?.dismissals || 0, lastDismissedAt: sig?.lastAt || null });
      if (!s.card) continue;
      const due = f.meta?.dueAt ? localTimeText(f.meta.dueAt) : '';
      const tags = [due ? '截止 ' + due : '', s.label, s.hint].filter(Boolean).join('；');
      out.push({ ...f, text: '任务：' + clip(f.text, 400) + (tags ? '（' + tags + '）' : ''),
        salience: { phase: s.phase, weight: s.weight, cls: s.cls, importance: s.importance },
        labels: { kind: 'task', intent: INTENT_OF_PHASE[s.phase] || 'act', ...(s.urgency ? { urgency: s.urgency } : {}), by: 'rule' } });
      continue;
    }
    if (f.kind === 'memory') {
      // 记忆里写了具体日子（生日/纪念日/考试…）、7 天内就到 → 不论记了多久都重新变重要（像人一样「快到了才想起来提」）
      const anchor = dateAnchorAhead(f.text, { now });
      if (anchor) {
        out.push({ ...f, text: clip(f.text, 400) + '（' + (anchor.days ? '还有 ' + anchor.days + ' 天' : '就是今天') + '）', salience: { phase: 'anchor', weight: 0.8 } });
        continue;
      }
    }
    if (Number.isFinite(at) && at < cutoff) continue;
    if (f.kind === 'qa') {
      const assistant = f.meta?.role === 'assistant';
      // 12-10：后台任务交付的结果（消息 id = agent-task-…）是用户自己派去查的资料，不是助手的建议——单独标「后台查到：」
      if (assistant && /:agent-task-/.test(f.id)) { out.push({ ...f, kind: 'research', text: '后台查到：' + clip(f.text, 600) }); continue; }
      out.push({ ...f, kind: assistant ? 'qa_reply' : 'qa', text: (assistant ? '助手：' : '用户：') + clip(f.text, assistant ? ASSISTANT_TEXT_MAX : 400) });
      continue;
    }
    if (f.kind === 'qa_answer') { out.push({ ...f, text: '用户回答了提问：' + clip(f.text, 400) }); continue; }
    // 连接器素材（预留）：过了新鲜度截止的不进；按来源性质加前缀（日程：/邮件：…），模型据此分清不是用户亲口说的
    if (f.freshUntil && Date.parse(f.freshUntil) < now) continue;
    if (CONNECTOR_KIND_LABEL[f.kind]) { out.push({ ...f, text: CONNECTOR_KIND_LABEL[f.kind] + '：' + clip(f.text, 400) }); continue; }
    out.push({ ...f, text: clip(f.text, 400) });
  }
  // 分类刀：每条素材挂四轴标签——源自带的（连接器/模型）优先，否则规则标签（零模型调用，只打有确定依据的轴）
  for (let i = 0; i < out.length; i++) {
    const labels = normalizeLabels(out[i].labels, out[i].labels?.by) || ruleLabels(out[i], { now });
    if (labels) out[i] = { ...out[i], labels }; else if ('labels' in out[i]) { const { labels: _drop, ...rest } = out[i]; out[i] = rest; }
  }
  const byTime = (a, b) => (Date.parse(b.occurredAt) || 0) - (Date.parse(a.occurredAt) || 0);
  // 「还要吗」一次最多 CONFIRM_PER_RUN 件：重要的、逾期近的先问；其余这次不进（下次轮到，任务本身不动）
  const confirms = out.filter((f) => f.salience?.phase === 'confirm')
    .sort((a, b) => (a.salience.importance === 'high' ? 0 : 1) - (b.salience.importance === 'high' ? 0 : 1) || byTime(a, b));
  if (confirms.length > CONFIRM_PER_RUN) { const drop = new Set(confirms.slice(CONFIRM_PER_RUN)); for (let i = out.length - 1; i >= 0; i--) if (drop.has(out[i])) out.splice(i, 1); }
  out.sort(byTime);
  if (out.length <= FACTS_CAP) return out;
  const sourceOf = (f) => f.source || (/^qa/.test(String(f.kind)) ? 'conversation' : f.kind) || 'other';
  const others = new Set(out.map(sourceOf).filter((x) => x !== 'conversation'));
  const reserve = Math.min(RESERVED_PER_SOURCE, Math.floor(FACTS_CAP / (others.size + 1))); // 保底总量不超上限，对话至少留一份
  const picked = new Set(); const used = new Map();
  // 保底名额按显著度挑（今天到期/逾期的任务、快到日子的记忆先进），同权重再按新近——不是谁新谁占
  const pickOrder = [...out].sort((a, b) => (b.salience?.weight ?? -1) - (a.salience?.weight ?? -1) || byTime(a, b));
  for (const f of pickOrder) {
    const src = sourceOf(f);
    if (src === 'conversation' || (used.get(src) || 0) >= reserve) continue;
    picked.add(f); used.set(src, (used.get(src) || 0) + 1);
  }
  for (const f of out) { if (picked.size >= FACTS_CAP) break; picked.add(f); }
  return out.filter((f) => picked.has(f));
}

/** 这次不该提的任务编号（已过去/很久没动/延后中/刚被划掉）：旧判断层 feed 里的同一件也一并不交给选题——两条路同一口径。 */
export function quietTaskIds(facts = [], { now = Date.now(), taskSignals = null } = {}) {
  const out = new Set();
  for (const f of Array.isArray(facts) ? facts : []) {
    if (!f || f.kind !== 'task' || typeof f.id !== 'string' || !isOpenTask(f.meta)) continue;
    const sig = taskSignals && typeof taskSignals.get === 'function' ? taskSignals.get(f.id) : null;
    if (!taskSalience(taskOfFact(f), { now, dismissals: sig?.dismissals || 0, lastDismissedAt: sig?.lastAt || null }).card) {
      out.add(String(f.ref?.taskId ?? f.id.replace(/^task:/, '')));
    }
  }
  return out;
}

/**
 * 提醒疲劳（主动克制，对齐 Today Proactive Restraint / 降频双信号）：近 3 天里，同一素材在 ≥FATIGUE_DAYS 个不同日子的卡里出现过、
 * 这些卡用户既没点按钮也没标有用 → 返回这些素材编号，判断层当"已提醒过"回避；有新消息 = 新素材编号，自然重新可选。
 * 豁免：任务素材（有真实截止时间，由判断层投递规则管）、常驻主题用到的素材（pin 时快照 + 之后被标为常驻主题的卡所用素材）。
 */
export function fatiguedFactIds(shown = [], { pinnedFactIds = [] } = {}) {
  const exempt = new Set([...pinnedFactIds, ...shown.filter((c) => c.pinned).flatMap((c) => c.factIds || [])]);
  const positive = new Set(); const days = new Map();
  for (const c of shown) {
    for (const id of c.factIds || []) {
      if (c.positive) positive.add(id);
      if (!days.has(id)) days.set(id, new Set());
      days.get(id).add(c.dayKey);
    }
  }
  return [...days].filter(([id, d]) => d.size >= FATIGUE_DAYS && !positive.has(id) && !exempt.has(id) && !id.startsWith('task:')).map(([id]) => id);
}

/** 早/晚两批（对齐 Today 早安/晚间两份简报）：业务时区 17 点起为 evening。 */
// 今天卡跟着任务走（cc 2026-12-06 全链审计·更新刀→呈现刀）：卡一天只生成一两批，任务却随时在变——
// 在任务页点了完成、聊天里说了「交了」，早上那张「交房租 已过期 2 天」还挂一整天。
// 读今天卡时：关于某件任务（meta.taskId）的卡，任务已经办完/不在了 → 从 items 移到 resolved（不删记录，前端可显示「已办」）。
// 读任务失败 = 照旧显示（不因为读不到就藏卡）。
export function settleResolvedCards(items, getTask) {
  const keep = []; const resolved = [];
  for (const it of Array.isArray(items) ? items : []) {
    const taskId = it?.meta?.taskId;
    let closed = false;
    if (typeof taskId === 'string' && taskId) {
      try { const t = getTask(taskId); closed = t === null || (t !== undefined && !isOpenTask(t)); } catch { closed = false; }
    }
    if (closed) resolved.push({ hash: it.hash, title: it.title, taskId });
    else keep.push(it);
  }
  return { items: keep, resolved };
}

/** 今天卡读路径用：按本人任务存储结算（读不到任务存储 = 原样返回）。 */
export function settleTodayCards(actor, items, store = storeForOwner) {
  try { const tasks = store(actor).tasks; return settleResolvedCards(items, (id) => tasks.get(id)); } catch { return { items, resolved: [] }; }
}

export function slotOf(ms = Date.now(), zone = businessTimeZone()) {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' }).format(new Date(ms)));
  return hour >= EVENING_FROM_HOUR ? 'evening' : 'morning';
}

async function judgeContext(actor, deps, store, { day = null, todayKey = null, slot = null } = {}) {
  let feedItems = [], taboos = [], avoid = [], pins = [];
  try { const f = deps.feed ? await deps.feed(actor) : readTodayFeed(actor, null); feedItems = f?.status === 200 ? (f.body.items || []) : []; } catch {}
  try { taboos = (deps.taboos ? await deps.taboos(actor) : mergedTabooEntries(actor)).map((t) => t.text).filter(Boolean); } catch {}
  const taskSignals = new Map();
  try {
    const fb = store.recentFeedback?.({ ownerId: actor });
    const items = fb?.ok ? fb.items : [];
    // 任务素材的「不想看」不再一刀切回避 14 天（逾期的房租也跟着消失 = 人工智障）：记成次数交给 taskSalience
    // （冷却 2 天、到期/逾期等阶段升级就回来、划掉 3 次改问「还要吗」、问的时候再划掉才收起）。「已处理」照旧硬回避。
    for (const x of items) {
      if (x.action !== 'dismiss') continue;
      for (const id of x.factIds || []) {
        if (!String(id).startsWith('task:')) continue;
        const cur = taskSignals.get(id) || { dismissals: 0, lastAt: null };
        cur.dismissals += 1;
        if (!cur.lastAt || Date.parse(x.at) > Date.parse(cur.lastAt)) cur.lastAt = x.at;
        taskSignals.set(id, cur);
      }
    }
    avoid = items.filter((x) => x.action !== 'useful')
      .map((x) => (x.action === 'dismiss' ? { ...x, factIds: (x.factIds || []).filter((id) => !String(id).startsWith('task:')) } : x));
  } catch {}
  let pinnedFactIds = [];
  try { const p = store.pins?.({ ownerId: actor }); const items = p?.ok ? p.items : []; pins = items.map(({ title, why }) => ({ title, why })); pinnedFactIds = items.flatMap((x) => x.factIds || []); } catch {}
  // 已提醒过：今天更早批次 + 前两天展示过的卡（标题进 prompt 软约束"无新进展不重复"；疲劳素材进硬闸）
  let recent = [], fatigued = [];
  try {
    const r = store.recentShown?.({ ownerId: actor, days: 3 });
    // 同日同批（手动刷新）是重新排序，不算"已提醒过"，也不计入疲劳；同日别的批（早批之于晚批）照算已提醒。
    // "今天"用存储自己的日口径（usage.dayKey，DSH 修：避免业务时区与存储本地日错位），缺失回退业务日 day。
    const today = typeof todayKey === 'string' && todayKey ? todayKey : day;
    const resorted = (c) => !!today && c.dayKey === today && c.slot === slot;
    const shown = (r?.ok ? r.items : []).filter((c) => !resorted(c));
    recent = [...new Map(shown.map((c) => [c.title, c])).values()].filter((c) => c.title).slice(0, 12)
      .map(({ title, dayKey, factIds, pinned, theme }) => ({ title, dayKey, factIds: factIds || [], ...(pinned ? { pinned: true } : {}), ...(theme ? { theme } : {}) }));
    fatigued = fatiguedFactIds(shown, { pinnedFactIds });
  } catch {}
  if (fatigued.length) avoid = [...avoid, { title: '（连续多天提醒未回应的素材）', action: 'fatigue', factIds: fatigued }];
  const avoidIds = new Set(avoid.flatMap((a) => (Array.isArray(a?.factIds) ? a.factIds.map(String) : [])));
  let trail = [];
  try { const t = store.themeTrail?.({ ownerId: actor, days: 14 }); trail = t?.ok ? t.items : []; } catch {}
  // 反馈学习层第一步：他对哪类卡/哪种版式反应好、哪类不看（近 30 天，样本够才算）→ 选题参考
  let tastes = null;
  try { const t = store.tasteProfile?.({ ownerId: actor }); tastes = t?.ok ? { kinds: t.kinds, shapes: t.shapes } : null; } catch {}
  return { feedItems, taboos, avoid, avoidIds, taskSignals, pins, recent, trail, tastes, stats: { feedItems: feedItems.length, taboos: taboos.length, avoid: avoid.length, pins: pins.length, recent: recent.length, fatigued: fatigued.length, taskSignals: taskSignals.size } };
}

/** 运维留痕：写入卡片存储的运行记录 + 一行结构化日志（不含素材原文）。失败不影响生成。 */
function trace(store, actor, run) {
  try { store.logRun?.({ ownerId: actor, run }); } catch {}
  try { console.info('[tck.run] ' + JSON.stringify({ actor: String(actor).slice(0, 8) + '…', ...run, sourceRuns: undefined })); } catch {}
}

/**
 * 生成今日卡并入库。deps：{ collectFacts, store, generateCards, ports, now, env, auto, trigger, buildStarter, deadlineMs }（测试注入）。
 * auto=true（页面自动触发/定时预生成）时尊重"简报暂停"：长期不看 → 423 tck.paused，不消耗次数；用户手动生成即恢复。
 * trigger：'manual' | 'auto'（页面）| 'pregen'（定时预生成）——写进运行留痕与卡片 meta，用于活跃判断与"是否真被看到"。
 * @returns {{status:number, body:object}}
 */
/**
 * 模型标签口（预留，默认关）：LABEL_PRODUCER_ENABLED=1 且注入 deps.labelFacts 才调用。
 * labelFacts(facts, { signal, deadlineAt, actor }) → { [factId]: {domain,kind,intent,urgency} }（实现 = labelProducer，
 * 40 例评估达标后由路由注入）。actor 透传给胶水用于 usageLedger 成本记账（2026-12-09 ccmeth，成本可观测）。
 * 只补规则标签是 unknown 的轴（规则有确定依据的轴不被模型覆盖）；补过的标 by:'model'。失败/超时一律不影响生成。
 */
export const LABEL_MODEL_MAX_FACTS = 20;
export const LABEL_DEADLINE_MS = 8_000; // 第 6 项：打标是生成前的旁路，最多占 8 秒；过点中止在途、已拿到的照用
async function withModelLabels(facts, deps, env, taboos = [], actor = null) {
  if (env?.LABEL_PRODUCER_ENABLED !== '1' || typeof deps.labelFacts !== 'function') return facts;
  const AXES4 = ['domain', 'kind', 'intent', 'urgency'];
  // 命中禁忌的素材不送模型打标（反正过不了选题硬闸）
  const need = facts.filter((f) => !tabooHitsIn(f.text, taboos).length && (!f.labels || AXES4.some((a) => f.labels[a] === 'unknown'))).slice(0, LABEL_MODEL_MAX_FACTS);
  if (!need.length) return facts;
  let got = null;
  const ac = new AbortController();
  const ms = deps.labelDeadlineMs ?? LABEL_DEADLINE_MS;
  // 注入实现若不理截止（卡死），这里到点也不等：中止 + 以 null 收尾，素材按规则标签继续
  let timer;
  const stop = new Promise((resolve) => { timer = setTimeout(() => { ac.abort(); resolve(null); }, ms); });
  try { got = await Promise.race([deps.labelFacts(need, { signal: ac.signal, deadlineAt: Date.now() + ms, actor }), stop]); } catch { return facts; } finally { clearTimeout(timer); }
  if (!got || typeof got !== 'object') return facts;
  return facts.map((f) => {
    const m = normalizeLabels(got[f.id], 'model');
    if (!m) return f;
    const merged = { ...m };
    for (const a of AXES4) if (f.labels && f.labels[a] && f.labels[a] !== 'unknown') merged[a] = f.labels[a];
    merged.by = 'model';
    return { ...f, labels: merged };
  });
}

// 统一打扰预算（cc 2026-12-10）：他嫌打扰 → 每批 2 张或 1 张；没信号 = 3 张（原口径）。TOMORROW_INTERRUPT_BUDGET=0 关
function budgetCards(actor, env = process.env) {
  if (env.TOMORROW_INTERRUPT_BUDGET === '0') return null;
  try { const b = interruptBudgetFor(actor); return b.cardsPerBatch < 3 ? b.cardsPerBatch : null; } catch { return null; }
}

export async function generateTodayTckCards(actor, deps = {}) {
  const env = deps.env || process.env;
  const now = deps.now ?? Date.now();
  const trigger = ['manual', 'auto', 'pregen'].includes(deps.trigger) ? deps.trigger : (deps.auto ? 'auto' : 'manual');
  if (running.has(actor)) return { status: 409, body: { object: 'error', code: 'tck.generating', message: '正在生成，请稍候' } };
  const store = deps.store;
  const usage = store.usage({ ownerId: actor });
  if (!usage.ok) return { status: usage.status ?? 503, body: { object: 'error', code: usage.code ?? 'tck.store_error' } };
  if (usage.limit !== null && usage.used >= usage.limit) {
    return { status: 429, body: { object: 'error', code: 'tck.daily_limit', message: '今日卡片生成次数已达上限', quota: usage } };
  }
  if (deps.auto) {
    let eng = null;
    try { eng = store.engagement?.({ ownerId: actor }); } catch {}
    if (eng?.ok && eng.paused) return { status: 423, body: { object: 'error', code: 'tck.paused', message: '好几天没看今天页了，卡片已暂停；想看时点一下恢复', idleDays: eng.idleDays } };
  }
  running.add(actor);
  try {
    let collected; let threw = false;
    try { collected = await deps.collectFacts({ actor, now: new Date(now), env }); } catch { collected = { facts: [], sourceRuns: [] }; threw = true; }
    const jobId = randomUUID().replace(/-/g, '').slice(0, 16);
    const day = businessDayKey(now);
    const slot = slotOf(now);
    const t0 = Date.now();
    const realRuns = (collected.sourceRuns || []).filter((x) => !x.skipped);
    if (threw || (realRuns.length && realRuns.every((x) => x.ok === false))) {
      // 信息源全挂 ≠ 没素材：不出卡、不入库、不顶掉今天已有的卡
      trace(store, actor, { jobId, ms: Date.now() - t0, trigger, slot, topicBasis: null, code: 'tck.sources_failed', topics: 0, cards: [], facts: 0,
        sourceRuns: realRuns.map(({ name, ok, error }) => ({ name, ok, ...(error ? { error: String(error).slice(0, 120) } : {}) })) });
      return { status: 503, body: { object: 'error', code: 'tck.sources_failed', message: '素材暂时读不到，稍后再试', sourceRuns: collected.sourceRuns } };
    }
    // 公共日历（节气/节日）不是「这个人的素材」：只有它时仍按冷启动走「先认识一下」
    if (!classifyFacts(collected.facts.filter((f) => f && f.source !== 'season'), { now }).length) {
      // 冷启动（对齐 Today 新用户今天页"我还在学习什么对你重要"）：只给从没有过卡的人出一张固定"认识一下"卡，不调模型。
      // 老用户只是近期没素材 → 422，不新开批次、不顶掉今天已有的卡。
      let fresh = false;
      try { fresh = store.hasRecords?.({ ownerId: actor }) === false; } catch {}
      if (!fresh) return { status: 422, body: { object: 'error', code: 'tck.no_facts', message: '没有可用于生成卡片的素材（先聊两句再生成）', sourceRuns: collected.sourceRuns } };
      const s = await (deps.buildStarter || starterCard)({ id: 'card.tck.' + day + '.starter' });
      trace(store, actor, { jobId, ms: Date.now() - t0, trigger, topicBasis: 'starter', slot, topics: 0, cards: [{ ok: !!s?.ok, basis: 'starter' }], facts: 0, sourceRuns: [] });
      if (!s?.ok) return { status: 422, body: { object: 'error', code: 'tck.no_facts', message: '没有可用于生成卡片的素材（先聊两句再生成）', sourceRuns: collected.sourceRuns } };
      const meta = { why: '刚认识，先聊聊你最近在忙什么', kind: 'starter', basis: 'starter', factIds: [], slot, trigger };
      let saved;
      try { saved = store.save({ hash: s.hash, zip: s.zip, ownerId: actor, cardId: s.manifest?.id ?? null, title: '先认识一下', batchId: jobId, meta }); }
      catch { saved = { ok: false, status: 503, code: 'tck.store_error' }; }
      if (!saved.ok) return { status: saved.status ?? 503, body: { object: 'error', code: saved.code, message: saved.message, quota: saved.quota } };
      return { status: 200, body: { object: 'tckCards', dayKey: day, batchId: jobId, slot, items: [{ hash: s.hash, cardId: saved.record.cardId, title: saved.record.title, createdAt: saved.record.createdAt, meta }], topicBasis: 'starter', quota: saved.quota, sourceRuns: collected.sourceRuns } };
    }
    // 判断层硬闸输入：今日 feed 判定（屏蔽/压制/跳过）、用户禁忌、近 14 天卡片反馈（不想看/已处理）、提醒疲劳
    const ctx = await judgeContext(actor, deps, store, { day, todayKey: usage?.dayKey, slot });
    let facts = classifyFacts(collected.facts, { now, exclude: ctx.avoidIds, taskSignals: ctx.taskSignals }); // 回避素材先剔除再截断，不白占 60 条名额
    facts = await withModelLabels(facts, deps, env, ctx.taboos, actor);
    const quiet = quietTaskIds(collected.facts, { now, taskSignals: ctx.taskSignals });
    const feedItems = quiet.size ? ctx.feedItems.filter((i) => !quiet.has(String(i?.id))) : ctx.feedItems;
    const generate = deps.generateCards || generateTckCards;
    const r = await generate({ ...(deps.ports || tckModelPorts()), facts, feedItems, taboos: ctx.taboos, avoid: ctx.avoid, pins: ctx.pins, recent: ctx.recent, trail: ctx.trail || [], tastes: ctx.tastes || null, maxCards: budgetCards(actor, env), today: day, slot, nowText: modelNowText(now),
      deadlineAt: Date.now() + (deps.deadlineMs ?? GENERATE_DEADLINE_MS),
      dispatchFor: (phase) => createProviderDispatch({ actor, requestId: 'tck:' + jobId + ':' + phase, dimension: 'chat_runs', units: 1, env }),
      idFor: (t, i) => 'card.tck.' + day + '.' + i });
    const built = (r.cards || []).filter((c) => c.ok);
    trace(store, actor, { jobId, ms: Date.now() - t0, trigger, topicBasis: r.topicBasis || null, slot, model: r.model?.code || (r.model?.ok ? 'ok' : null),
      topics: (r.topics || []).length, cards: (r.cards || []).map((c) => ({ ok: !!c.ok, basis: c.basis || null, errors: (c.errors || []).map((e) => String(e).slice(0, 160)).slice(0, 3) })),
      facts: facts.length, gate: ctx.stats, sourceRuns: (collected.sourceRuns || []).map(({ name, ok, count, error }) => ({ name, ok, count, ...(error ? { error: String(error).slice(0, 120) } : {}) })) });
    if (!built.length) {
      const code = (r.topics || []).length ? 'tck.bundle_failed' : 'tck.no_topic';
      return { status: 422, body: { object: 'error', code, message: code === 'tck.no_topic' ? '今天没有值得提醒的事' : '卡片未通过检查', topicBasis: r.topicBasis, sourceRuns: collected.sourceRuns } };
    }
    const items = []; let quota = usage;
    for (const c of built) {
      // why 会随清单返回给前端：命中禁忌（含同义词）就不存，宁可空着
      const why = tabooHitsIn(c.topic?.why || '', ctx.taboos).length ? '' : clip(c.topic?.why, 160);
      const meta = { why, kind: c.topic?.kind || null, ...(c.topic?.shape ? { shape: c.topic.shape } : {}), basis: c.basis, factIds: (c.topic?.factIds || []).slice(0, 10), slot, trigger, ...(c.topic?.pinned ? { pinned: true } : {}), ...(c.topic?.theme && !tabooHitsIn(c.topic.theme, ctx.taboos).length ? { theme: clip(c.topic.theme, 12) } : {}), ...(c.topic?.taskId ? { taskId: String(c.topic.taskId) } : {}), ...(c.topic?.series ? { series: { since: c.topic.series.since, day: c.topic.series.day } } : {}) };
      let saved;
      try { saved = store.save({ hash: c.hash, zip: c.zip, ownerId: actor, cardId: c.manifest?.id ?? null, title: clip(c.manifest?.name || c.topic?.title, 200), batchId: jobId, meta }); }
      catch { saved = { ok: false, status: 503, code: 'tck.store_error' }; }
      if (!saved.ok) { if (!items.length) return { status: saved.status ?? 503, body: { object: 'error', code: saved.code, message: saved.message, quota: saved.quota } }; break; }
      quota = saved.quota;
      items.push({ hash: c.hash, cardId: saved.record.cardId, title: saved.record.title, createdAt: saved.record.createdAt, meta });
    }
    return { status: 200, body: { object: 'tckCards', dayKey: day, batchId: jobId, slot, items, topicBasis: r.topicBasis, quota, sourceRuns: collected.sourceRuns } };
  } finally {
    running.delete(actor);
  }
}
