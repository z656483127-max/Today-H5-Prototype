// EVIDENCE: A(枚举) + B(路由) —— 只实现实测枚举，不做路由权重。
export const TASK_DOMAINS = ['general','health','work','life','information','money','family','learning','people','interests','travel']; // A: 实测 11 类
export const CARD_KINDS = ['morning_brief','evening_brief']; // A: 实测批次 kind
export const ACTION_TYPES = ['chat.composer.fill','web.open']; // A: 实测动作类型

export const ClassifyPort = {
  isKnownDomain: (d) => TASK_DOMAINS.includes(d),
  isKnownAction: (a) => ACTION_TYPES.includes(a),
};
