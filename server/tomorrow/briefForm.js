// B1a #63 形态选择（规则版，非 user_state）：五形态 = 一句话 / 结论+依据 / 完整四层 / 卡片 / 语音（B1 概念 645 行）。
// 与九态正交：九态决定「投不投/什么时候投」，形态决定「以什么样子投」。
// 规则（任务规格 B1a）：
//   state ∈ {suppressed, no_delivery} → 不投（deliver:false, form:null）
//   preference 含「简洁」（字符串或 [{text}]）→ 'one'（一句话）
//   scene === 'commute' → 'conclusion'（结论+依据）
//   默认 → 'full'（完整四层）
//   卡片（card）/ 语音（voice）由渲染通道决定，不在本函数选择（通道在渲染层覆盖 form）。
// 诚实标注：capacity 参数保留但未接入——「容量→形态」的阈值未闭合（B1 未闭合清单②，需实测）；
//   规则版不推断容量，不冒充 user_state 判断。每次选择必须带 reason（B1 formReason 口径：事后可查「为什么给一句话版」）。

export const FORMS = ['one', 'conclusion', 'full', 'card', 'voice'];
export const FORM_LABEL = { one: '一句话', conclusion: '结论+依据', full: '完整四层', card: '卡片', voice: '语音' };
export const NO_DELIVERY_STATES = new Set(['suppressed', 'no_delivery']);

function hasConcise(preference) {
  if (typeof preference === 'string') return preference.includes('简洁');
  if (Array.isArray(preference)) {
    return preference.some((p) => String((p && typeof p === 'object' ? p.text : p) || '').includes('简洁'));
  }
  return false;
}

export function selectForm({ state = 'push', preference = '', scene = 'work', capacity = null } = {}) {
  if (NO_DELIVERY_STATES.has(state)) {
    return { deliver: false, form: null, reason: '状态为「' + state + '」：规则版不投（九态与形态正交，不投就不选形态）', basis: 'state' };
  }
  let out;
  if (hasConcise(preference)) {
    out = { deliver: true, form: 'one', reason: '偏好含「简洁」：只给一句话', basis: 'preference' };
  } else if (scene === 'commute') {
    out = { deliver: true, form: 'conclusion', reason: '情境：通勤 → 结论+依据（不展开全文）', basis: 'scene' };
  } else {
    out = { deliver: true, form: 'full', reason: '默认：完整四层（结论/依据/不确定/出处）', basis: 'default' };
  }
  if (capacity != null) {
    // capacity 已传入但规则版未接入：容量→形态阈值未闭合（B1 未闭合清单②），保留参数位不生效。
    out.capacityNote = 'capacity 传入但未接入（阈值未闭合，UNKNOWN）：当前按 state/preference/scene 规则选择';
  }
  return out;
}
