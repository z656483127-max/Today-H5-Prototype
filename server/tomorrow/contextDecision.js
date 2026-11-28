// 情境面板（规则版，演示专用）：把「演示情境」显式参数映射到 L3 呈现 decision 的纯函数。
// 口径（非 user_state）：本模块不伪造、不推断 容量/情境/关系/时机 四参数——情境由调用方显式传入
// （演示侧经 HTTP 头 x-tomorrow-context 提供 work/commute/rest），这里只做可解释的纯规则变换。
// 优先级口径：本变换位于现有决策链（muted > feedback > disposition > preference > context > 默认）之后，
// 只作用于 give_now；链上更早的高优先级结果（skip/later/give_brief）不被情境覆盖。
// 演示现场切情境时，reason 由调用方如实标注「演示情境（规则版）」，不冒充真实 user_state 判断。

export const CONTEXTS = ['work', 'commute', 'rest'];
export const CONTEXT_LABEL = { work: '工作', commute: '通勤', rest: '休息' };

// 纯函数：{context, decision, reason} → 新的 {decision, reason}（不改输入对象，无副作用，不读写任何状态）。
// 规则：
//   - context 非法/缺省 → 原样返回（不改变）
//   - context = work   → 原样返回（工作情境不做变换）
//   - context = commute 且 decision = give_now → give_brief，reason 追加「情境：通勤，改为简洁形态」
//   - context = rest 且 decision = give_now → later，reason 追加「情境：休息，稍后再给」
//   - 其它 decision（give_brief/later/skip）→ 原样返回（高优先级链上结果不被覆盖）
export function applyContext({ context, decision, reason } = {}) {
  const base = typeof reason === 'string' ? reason : '';
  if (!CONTEXTS.includes(context)) return { decision, reason: base };
  if (context === 'work') return { decision, reason: base };
  if (decision !== 'give_now') return { decision, reason: base };
  if (context === 'commute') return { decision: 'give_brief', reason: base + '；情境：通勤，改为简洁形态' };
  return { decision: 'later', reason: base + '；情境：休息，稍后再给' }; // rest
}
