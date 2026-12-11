// valueOrder.js —— 价值排序四层（我们的设计决定 · 设计团队 2026-11-30；非 Today 原文）。纯函数。
// 术语：judge4 四参数（时机/容量/情境/关系）= 计算层；价值排序四层（禁忌/时机窗口/当前状态/长期偏好）= 裁决顺序。
//   「时机」两边都出现：时机窗口（本模块，由到期日算出）是 judge4 时机参数的一个来源——同一指标，两层用法。
// 规则：
//   1 禁忌：一票否决（decide ①⑧，不在本模块）
//   2 时机窗口：紧(今天/逾期) > 近(明天/本周) > 远 > 无期限；不可逆关键词只「提一档」不锁死，且你的反馈可撤销提档
//   3 当前状态：定形态不定给不给（judge4 + A5）；紧 × 容量满 → 一句话（组合作用，不是单层决定）
//   4 长期偏好：同档内微调（倾向），压不过 2、3
// 只出档位，不出分数（红线）。
import { dueOfTask, isOverdue } from '../dueTime.js';
import { calendarRelationOf } from '../calendarRelationTime.js';
import { FAIR_WAIT_MS } from '../pipelineFlags.js';

export const WINDOWS = ['urgent', 'near', 'far', 'none'];
export const WINDOW_LABEL = { urgent: '今天到期', near: '近几天', far: '更远', none: '无期限' };
const RANK = { urgent: 0, near: 1, far: 2, none: 3 };
export const IRREVERSIBLE_RE = /截止|生日|面试|航班|考试|签约|复查|体检|约好|预约|交付|上线|ddl/i;
export const FAMILY_HEALTH_RE = /妈妈|爸爸|父母|孩子|家人|老婆|老公|医院|复查|体检|吃药|健康/;

// task → { window, due, bumped, why }
export function windowOf(task, nowMs = Date.now(), { suppressBump = false } = {}) {
  const due = dueOfTask(task);
  const anchor = calendarRelationOf(due.dueAt, nowMs);
  const offset = anchor.dayOffset;
  let w = !anchor.ok ? 'none' : offset <= 0 ? 'urgent' : offset < 7 ? 'near' : 'far';
  const text = [task && task.name, task && task.description, ...(((task && task.result && task.result.items) || []).map((i) => i && i.what))].filter(Boolean).join(' ');
  const hit = IRREVERSIBLE_RE.exec(text);
  let bumped = false;
  if (hit && !suppressBump && w !== 'urgent' && w !== 'none') { w = WINDOWS[RANK[w] - 1]; bumped = true; }
  return { window: w, due, anchor, overdue: isOverdue(due, nowMs), bumped, keyword: hit ? hit[0] : null };
}

// judge4 时机参数来源（同一指标的计算层用法）：只产出 合适/可延后，从不产出「不行」（Q2 教训：不一刀切）
export function timingFromWindow(win, { quietActive = false } = {}) {
  if (win === 'urgent') return { timing: 'yes', why: '已进入优先查看窗口' };
  if (quietActive) return { timing: 'later', why: '安静时段：不急的先给一句' };
  if (win === 'none') return null; // 无期限：不改默认
  return null;
}

// 第 3 层「当前状态定形态不定给不给」：窗口紧/近时，容量或情境造成的延后 → 改为给一句话（不压存在）
const STATE_CODES = new Set(['CAP_OVER', 'CTX_MISMATCH']);
export function stateFormOnly(verdict, code, win) {
  if (verdict === 'defer' && STATE_CODES.has(code) && (win === 'urgent' || win === 'near')) return { verdict: 'reform', why: (win === 'urgent' ? '优先查看窗口' : '近几天到期') + '：此刻状态只决定形态，先给一句' };
  return null;
}
// 组合作用：紧 × 容量满 → 只要给就压成一句话（完整卡→一句话）
export function combineForm(verdict, win, capacity) {
  if (verdict === 'keep' && win === 'urgent' && capacity === 'full') return { verdict: 'reform', why: '优先查看窗口内，容量已满，先给一句话' };
  return null;
}

// 偏好倾向（同档内）：0 = 无倾向，1 = 有倾向（不出分数，只用于同档排序先后）
export function leaningOf(task, prefs = []) {
  const text = [task && task.name, task && task.description].filter(Boolean).join(' ');
  const familyPref = (prefs || []).some((p) => /家人|家庭|健康/.test(String(p.text || '')));
  return familyPref && FAMILY_HEALTH_RE.test(text) ? 1 : 0;
}

// 主 feed 排序键：窗口档 → 形态（完整在前）→ 偏好倾向 → 到期时间 → 原顺序
// G3 ②（开关 TOMORROW_FAIR_FEED）：aged_fairness 最小实现——挂起超过 24h 的项在排序里提一档
// （排在 give_now/give_brief 之后、其它 later/skip 之前），避免「一直被延后 → 永远排不上」。
const DEC_RANK = { give_now: 0, give_brief: 1, later: 2, skip: 3 };
const FAIR_RANK = 1.5;
export function sortFeed(items, { fairness = false, now = Date.now() } = {}) {
  const waiting = new Map();
  if (fairness) {
    for (const it of items) {
      const since = Date.parse(String(it?.judgment?.importancePendingSince || ''));
      waiting.set(it, Number.isFinite(since) && Number.isFinite(Number(now)) && Number(now) - since >= FAIR_WAIT_MS);
    }
  }
  const rankOf = (it) => {
    const base = DEC_RANK[it.decision] ?? 3;
    return base > 1 && waiting.get(it) ? FAIR_RANK : base;
  };
  return items.map((it, i) => ({ it, i })).sort((a, b) => {
    const A = a.it.judgment.order || {}, B = b.it.judgment.order || {};
    const ra = rankOf(a.it), rb = rankOf(b.it);
    return (ra > 1) - (rb > 1)
      || RANK[A.window || 'none'] - RANK[B.window || 'none']
      || ra - rb
      || (B.leaning || 0) - (A.leaning || 0)
      || (A.dueAt ?? Infinity) - (B.dueAt ?? Infinity)
      || a.i - b.i;
  }).map((x) => x.it);
}

// 可解释：「为什么排在这」一句话
export function orderWhy({ window, bumped, keyword, leaning, combined, anchor, overdue }) {
  const label = bumped ? '优先查看' : overdue ? '已过到期时间' : WINDOW_LABEL[window];
  const parts = [label + (window === 'none' ? '，排在有期限的后面' : '，所以排在前面')];
  if (bumped && anchor?.ok) parts.push('实际日期：' + anchor.daysLabel);
  if (bumped) parts.push('含「' + keyword + '」（错过难补），提前一档——如果不对，点「不感兴趣」或延后，这条就不再提档');
  if (leaning) parts.push('你在意家人/健康，同档里靠前');
  if (combined) parts.push(combined);
  return parts.join('；');
}
