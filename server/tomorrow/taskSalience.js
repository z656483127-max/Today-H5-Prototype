// 任务「还该不该提、该多重要」的唯一口径（cc 2026-12-06）【shared-contract，纯函数】。
// 原则：像人一样分轻重，不删除。任务不会因为时间过去被删掉——只按事情的性质调权重，决定今天卡上不上、
// 对话里怎么说、任务页放哪组（对齐 Today freshUntil：「过了期不是删掉，是不再被当成决策依据」）。
// 借鉴成熟做法（只学思路，不引依赖）：
//   org-mode 议程：约会类时间戳只在当天出现；DEADLINE 逾期后每天带着，直到做完；
//   Taskwarrior urgency：截止项逾期越久越急、7 天封顶；年龄项让没截止的事不会永远轮不到；
//   Generative Agents：重要度 × 时近度给检索权重，记忆从不删，只是排不到前面。
// 四类事（规则判，认不出按「截止类」——宁可多问一句，不把还能补救的事悄悄扔掉）：
//   point    到点就过去的事（面试/开会/航班/约饭/看病/吃药/叫我起床）：过了当天不再催，次日最多回顾一句，然后收起
//   deadline 有截止、过了还能补的事（交/还/缴/订/买/办…）：逾期反而更该提，但「过期 N 天」只说几天（按重要度），
//            再久没动静 = 多半办完了或不需要了 → 改问「办了吗/还要吗」；超过 14 天收起
//   vague    时间说得含糊（周末/月底/这周/有空）：那段时间过去后问一次，然后收起
//   routine  重复的事（每天/每周）：每次独立，错过不累计「过期 N 天」
// 用户信号：任务页「延后」= 承诺的「晚点」之前不主动提；今天卡「不想看」= 冷却 2 天、阶段升级就回来、划掉 3 次改问「还要吗」，
//   在「还要吗」时再划掉 = 收起。「已处理」由卡片反馈直接把任务标完成（见 tck/feedback 路由），不在这里。
import { businessDayKey, localTimeText } from './businessDay.js';
import { isOpenTask } from './taskOpen.js';

export const SALIENCE = Object.freeze({
  OVERDUE_DAYS: Object.freeze({ high: 7, normal: 3, low: 1 }), // 逾期后还按「过期 N 天」提几天（Taskwarrior 逾期 7 天封顶）
  CONFIRM_UNTIL_DAYS: 14,     // 逾期到第几天还「问一句」，再久收起（任务页仍在）
  VAGUE_CONFIRM_DAYS: 3,      // 含糊时间段过去后问几天
  UNDATED_CONFIRM_DAYS: 7,    // 没说时间的事：建了几天没动静开始问
  UNDATED_DORMANT_DAYS: 21,   // 没说时间的事：多久收起
  POINT_GRACE_MS: 2 * 3600e3, // 到点类过点 2 小时内仍算「今天这件」
  SNOOZE_MS: 3600e3,          // 任务页「延后」= 1 小时后再给（与任务页文案一致）
  DISMISS_COOLDOWN_MS: 2 * 86400e3,
  DISMISS_TO_CONFIRM: 3,
});

export const PHASES = Object.freeze(['upcoming', 'today', 'due', 'overdue', 'review', 'confirm', 'routine', 'open', 'snoozed', 'dormant']);

const ROUTINE_RE = /每(?:天|日|晚|早|周|星期|礼拜|月|年|隔|个工作日)|天天|工作日/;
// 动作在前 = 要去办的事（「准备面试」「订机票」「取消会员」）；到点名词在前 = 那件事本身（「面试」「周会请假」「开会前发 PPT」）
const ACTION_RE = /预约|预订|订|买|准备|报名|申请|请假|改签|退票|取消|确认|提交|交(?!流|通|友)|还(?!有|是|没|要|在)|缴|付|续费|报销|发给|发送|寄|通知|联系|打电话|回复|安排|办(?!公)/;
const POINT_RE = /面试|开会|会议|例会|周会|晨会|评审|答辩|航班|飞机|登机|值机|高铁|火车|动车|吃饭|聚餐|饭局|约会|见面|碰头|拜访|看牙|牙医|看病|就诊|门诊|复查|复诊|体检|讲座|上课|考试|面签|婚礼|演出|演唱会|看电影|比赛|接机|送机|接人|接孩子|接娃|送孩子|家长会|吃药|服药|喝药|起床|叫我|直播|手术|理发|看房|出发|去[一-龥]{1,5}(?=$|[（(，,。])/;
const VAGUE_RE = /周末|月底|月初|年底|年前|最近|这几天|过几天|有空|改天|回头|找时间|抽空|这周|本周|下周(?![一二三四五六日天])/;
const HIGH_RE = /房租|房贷|贷款|信用卡|还款|缴费|欠费|水电|燃气|物业费|罚款|罚单|交税|个税|社保|公积金|签证|护照|身份证|驾照|年检|合同|发票|报销|工资|医院|看病|就诊|复查|手术|吃药|服药|体检|考试|面试|面签|航班|机票|高铁|火车|车票|登机|截止|ddl|deadline|老板|客户|汇报|述职|答辩|上线|家长会/i;
const LOW_RE = /零食|奶茶|咖啡|下午茶|追剧|游戏|逛街|看电影|整理照片|收拾|洗衣服|浇花|取快递|拿快递|买菜|买水果|买牛奶|买纸巾/;

const DAY = 86400e3;
const msOf = (v) => {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : (/^\d+$/.test(String(v)) ? Number(v) : Date.parse(String(v)));
  return Number.isFinite(n) && n > 0 ? n : null;
};
const dayIndex = (ms) => Math.round(Date.parse(businessDayKey(ms) + 'T00:00:00Z') / DAY);
const firstIndex = (re, s) => { const m = re.exec(s); return m ? m.index : -1; };

function textOf(task) {
  const items = Array.isArray(task?.result?.items) ? task.result.items : [];
  return [task?.name, task?.title, task?.description, ...items.map((i) => [i?.what, i?.when].filter(Boolean).join(' '))]
    .filter((x) => typeof x === 'string' && x.trim()).join(' ');
}

/** 事情的时间性质：'routine' | 'point' | 'vague' | 'deadline'（认不出 = deadline）。 */
export function timeClassOf(task) {
  const s = textOf(task);
  if (ROUTINE_RE.test(s)) return 'routine';
  const a = firstIndex(ACTION_RE, s); const p = firstIndex(POINT_RE, s);
  if (p >= 0 && (a < 0 || p < a)) return 'point';
  if (VAGUE_RE.test(s)) return 'vague';
  return 'deadline';
}

/** 重要度（对齐 Today importance 轴的规则版）：钱/健康/证件/出行/工作要件 = high；零碎采购/消遣 = low。 */
export function importanceOf(task) {
  const s = textOf(task);
  if (HIGH_RE.test(s)) return 'high';
  if (LOW_RE.test(s)) return 'low';
  return 'normal';
}

const RANK = { upcoming: 1, open: 1, routine: 1, today: 2, due: 2, review: 2, overdue: 3, confirm: 4 };

function basePhase(task, nowMs, cls, importance) {
  const due = msOf(task.dueAt);
  const today = dayIndex(nowMs);
  if (cls === 'routine') return { phase: 'routine', overdueDays: 0, daysLeft: null, ageDays: null };
  if (due == null) {
    // 没说时间的事：按「多久没动静」算（任何动作都会刷新 updatedAt）
    const touched = Math.max(msOf(task.createdAt) ?? nowMs, msOf(task.updatedAt) ?? 0);
    const ageDays = Math.max(0, today - dayIndex(touched));
    const phase = ageDays >= SALIENCE.UNDATED_DORMANT_DAYS ? 'dormant' : ageDays >= SALIENCE.UNDATED_CONFIRM_DAYS ? 'confirm' : 'open';
    return { phase, overdueDays: 0, daysLeft: null, ageDays };
  }
  const d = today - dayIndex(due); // 过了几个业务日（负数 = 还有几天）
  if (d < 0) return { phase: 'upcoming', overdueDays: 0, daysLeft: -d, ageDays: null };
  if (d === 0) {
    if (cls === 'point') return { phase: nowMs > due + SALIENCE.POINT_GRACE_MS ? 'review' : 'today', overdueDays: 0, daysLeft: 0, ageDays: null };
    return { phase: nowMs > due ? 'due' : 'today', overdueDays: 0, daysLeft: 0, ageDays: null };
  }
  if (cls === 'point') return { phase: d <= 1 ? 'review' : 'dormant', overdueDays: d, daysLeft: null, ageDays: null };
  if (cls === 'vague') return { phase: d <= SALIENCE.VAGUE_CONFIRM_DAYS ? 'confirm' : 'dormant', overdueDays: d, daysLeft: null, ageDays: null };
  const nag = SALIENCE.OVERDUE_DAYS[importance] ?? SALIENCE.OVERDUE_DAYS.normal;
  const phase = d <= nag ? 'overdue' : d <= SALIENCE.CONFIRM_UNTIL_DAYS ? 'confirm' : 'dormant';
  return { phase, overdueDays: d, daysLeft: null, ageDays: null };
}

function weightOf(phase, importance, daysLeft, ageDays) {
  const imp = importance === 'high' ? 1 : importance === 'low' ? 0.75 : 0.9;
  switch (phase) {
    case 'today': case 'due': return 1;
    case 'overdue': return importance === 'high' ? 0.95 : importance === 'low' ? 0.7 : 0.85;
    // Taskwarrior 式：越近越急。轻重只在同一天里分先后（加成 < 一天的步长 0.043）——
    // 此前按比例乘，后天的体检排在明天的会前面（cc 2026-12-06 真机：「整理今天的任务」答出来先说后天）
    case 'upcoming': return 0.2 + 0.6 * Math.max(0, 14 - Math.min(14, daysLeft)) / 14 + (imp - 0.75) * 0.08;
    case 'routine': return 0.5;
    case 'open': return 0.3 + 0.2 * Math.min(1, (ageDays || 0) / SALIENCE.UNDATED_CONFIRM_DAYS); // 年龄项：没截止的事不会永远轮不到
    case 'confirm': return 0.35;
    case 'review': return 0.3;
    case 'snoozed': return 0.1;
    default: return 0.05; // dormant
  }
}

function urgencyOf(phase, due, nowMs, daysLeft) {
  if (phase === 'overdue') return 'now';
  if (phase === 'today' || phase === 'due') return due != null && due - nowMs <= 2 * 3600e3 ? 'now' : 'today';
  if (phase === 'upcoming') return daysLeft <= 7 ? 'week' : 'later'; // 与 ruleLabels 同口径：today 只给当天到期
  if (phase === 'routine' || phase === 'open') return null; // 规则说不准，留给模型标签
  return 'later'; // review / confirm / snoozed / dormant：不该被当成急事
}

function labelOf(s, due) {
  const at = due != null ? localTimeText(due) : '';
  const hm = at && !at.endsWith('23:59') ? at.slice(6) : ''; // 只到「哪天」的（23:59）不报钟点
  switch (s.phase) {
    case 'due': return '今天到期，已过点';
    case 'overdue': return '已过期 ' + s.overdueDays + ' 天';
    case 'review': return (s.overdueDays ? '昨天' : '今天') + (hm ? ' ' + hm + ' ' : '') + '的，已过去';
    case 'confirm':
      if (s.dismissals >= SALIENCE.DISMISS_TO_CONFIRM && s.basePhase !== 'confirm') return '划掉过 ' + s.dismissals + ' 次';
      if (s.cls === 'vague' && s.overdueDays) return '说的时间段已过去';
      if (s.ageDays != null) return '建了 ' + s.ageDays + ' 天没动静';
      return '已过期 ' + s.overdueDays + ' 天一直没动静';
    case 'routine': return '重复事项';
    case 'snoozed': return '已延后';
    case 'dormant':
      if (s.cls === 'point') return '已过去';
      if (s.ageDays != null) return '很久没动';
      return '已过期 ' + s.overdueDays + ' 天，可能已办完';
    default: return '';
  }
}

// 给写卡/对话的模型看的分寸（不是给用户看的字）
const HINT = {
  overdue: '逾期了、还能补：平实提醒一句，别吓人',
  review: '这件已经过去了：最多问一句结果或要不要记一笔，别催',
  confirm: '多半办完了或不需要了：问一句「办了吗/还要吗」，别催',
  routine: '重复的事：只说这一次，别说过期',
};

/**
 * 单个任务的显著度。task 形状：{ name|title, description?, result?, dueAt(ms|ISO)?, createdAt?, updatedAt?, disposition?, status?, taskType?, completedAt? }。
 * opts：now；dismissals = 今天卡上被「不想看」的次数（近 14 天）；lastDismissedAt = 最近一次的时间。
 * 返回 { open, cls, importance, phase, overdueDays, daysLeft, ageDays, weight, card, urgency, label, hint, cooldown, deferred, dismissals }。
 */
export function taskSalience(task, { now = Date.now(), dismissals = 0, lastDismissedAt = null } = {}) {
  const nowMs = msOf(now) ?? Date.now();
  if (!isOpenTask(task)) return { open: false, phase: 'closed', weight: 0, card: false, urgency: null, label: '', hint: '' };
  const cls = timeClassOf(task); const importance = importanceOf(task);
  const due = msOf(task.dueAt);
  const deferred = task.disposition === 'deferred';
  const deferredAt = deferred ? (msOf(task.updatedAt) ?? msOf(task.createdAt)) : null; // 不知道何时延后的：不压，只标「已延后」
  const base = basePhase(task, nowMs, cls, importance);
  const n = Math.max(0, Number(dismissals) || 0) + (deferred ? 1 : 0); // 延后也算一次「先别提」
  let phase = base.phase; let cooldown = false;
  if (deferredAt != null && nowMs < deferredAt + SALIENCE.SNOOZE_MS && phase !== 'dormant') phase = 'snoozed';
  else if (phase !== 'dormant') {
    const lastAt = msOf(lastDismissedAt);
    const before = lastAt != null && lastAt <= nowMs ? basePhase(task, lastAt, cls, importance).phase : null;
    if (before === 'confirm' && phase === 'confirm') phase = 'dormant'; // 问「还要吗」时又划掉 = 不要了，收起
    else if (n >= SALIENCE.DISMISS_TO_CONFIRM && ['overdue', 'open', 'routine', 'due'].includes(phase)) phase = 'confirm';
    else if (before && nowMs - lastAt < SALIENCE.DISMISS_COOLDOWN_MS && (RANK[phase] || 0) <= (RANK[before] || 0)) cooldown = true;
  }
  const s = { open: true, cls, importance, basePhase: base.phase, phase, overdueDays: base.overdueDays, daysLeft: base.daysLeft, ageDays: base.ageDays,
    dismissals: n, deferred, cooldown };
  s.weight = Math.round(weightOf(phase, importance, base.daysLeft ?? 0, base.ageDays) * 1000) / 1000;
  s.card = !cooldown && phase !== 'snoozed' && phase !== 'dormant';
  s.urgency = urgencyOf(phase, due, nowMs, base.daysLeft ?? 0);
  s.label = [labelOf(s, due), deferred && phase !== 'snoozed' ? '已延后' : ''].filter(Boolean).join('，');
  s.hint = HINT[phase] || '';
  return s;
}

/** 按显著度排：重的在前；同权重有截止的按截止先后，再按新近。 */
export function rankBySalience(rows) {
  const due = (t) => msOf(t?.dueAt) ?? Infinity;
  const born = (t) => msOf(t?.createdAt) ?? 0;
  return [...rows].sort((a, b) => b.s.weight - a.s.weight || due(a.t) - due(b.t) || born(b.t) - born(a.t));
}

// ---- 记忆里的「日子」（生日/纪念日/考试…）：时间临近才重新变重要（Generative Agents 的 relevance 思路） ----
const ANCHOR_RE = /(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/;
const YEARLY_RE = /生日|纪念日|忌日|结婚|周年/;
/** 文本里写了具体日子且在今天起 within 天内 → { days, yearly }；农历/阴历不算（算不准就不说）。 */
export function dateAnchorAhead(text, { now = Date.now(), within = 7 } = {}) {
  const s = String(text || '');
  if (/农历|阴历|腊月|正月/.test(s)) return null;
  const m = ANCHOR_RE.exec(s);
  if (!m) return null;
  const month = Number(m[2]); const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const todayKey = businessDayKey(msOf(now) ?? Date.now());
  const today = Date.parse(todayKey + 'T00:00:00Z') / DAY;
  const year = Number(todayKey.slice(0, 4));
  const yearly = YEARLY_RE.test(s);
  const at = (y) => { const t = Date.UTC(y, month - 1, day); return new Date(t).getUTCDate() === day ? t / DAY : NaN; };
  let target = m[1] && !yearly ? at(Number(m[1])) : at(year);
  if (Number.isFinite(target) && target < today && yearly) target = at(year + 1);
  if (!Number.isFinite(target)) return null;
  const days = Math.round(target - today);
  return days >= 0 && days <= within ? { days, yearly } : null;
}
