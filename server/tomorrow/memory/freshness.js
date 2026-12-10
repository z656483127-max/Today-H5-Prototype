// 记忆时效（cc 2026-12-10）【纯函数，零依赖】：「计划/打算/正在…」这类进行中的事，说过太久就可能已经变了。
// 判定：正文像进行中的事（计划/打算/准备/正在/考虑/想去/对比…），且（说过超过 21 天，或里面写的日子已经过了）。
// 用途：① 注入给聊天模型时标「（N 周前说的，可能已经变了）」——提到相关的事时先确认一句，别当现状；
//       ② 卡片素材标同样的提示（可选主题「这事还在吗」）。不改记忆本身，他确认/更新后自然变新。
export const STALE_PLAN_DAYS = 21;
export const ONGOING = /计划|打算|准备|正在|考虑|想去|想要去|想带|在对比|在比较|在看|在找|筹备|安排了?要|下个?月要|年底要/;
const DATE_RE = /(20\d\d)\s*年\s*(\d{1,2})\s*月(?:\s*(\d{1,2})\s*[日号])?/;

export function staleness(fact, now = Date.now()) {
  const text = String(fact && fact.text || '');
  if (!ONGOING.test(text) || (fact && fact.type && fact.type !== 'fact' && fact.type !== 'goal')) return null;
  const said = Date.parse(fact.evidenceAt || fact.updatedAt || fact.createdAt);
  if (!Number.isFinite(said)) return null;
  const m = DATE_RE.exec(text);
  if (m) {
    const y = +m[1], mo = +m[2] - 1, d = m[3] ? +m[3] : null;
    const end = d ? Date.UTC(y, mo, d, 16) : Date.UTC(y, mo + 1, 1, 16) - 1; // 当天/当月结束（北京时间）
    if (now > end) return { reason: 'date_passed', weeks: Math.max(1, Math.round((now - said) / (7 * 86400e3))), mark: '（说的日子已经过了，不知道办了没有）' };
    return null; // 有具体日子且还没到：不算过时
  }
  const days = (now - said) / 86400e3;
  if (days < STALE_PLAN_DAYS) return null;
  const weeks = Math.round(days / 7);
  return { reason: 'old_plan', weeks, mark: '（' + weeks + ' 周前说的，可能已经变了）' };
}
export function freshnessMark(fact, now = Date.now()) { const s = staleness(fact, now); return s ? s.mark : ''; }
