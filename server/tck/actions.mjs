// TCK 动作契约（固化，不执行）。
// 证据：OBS-static —— 动作联合类型字节字面量（web.open / chat.composer.fill）；
//       朋友包 38 widget 源码分布：chat.composer.fill 47 / connector.navigate 1 / web.open 4（仅静态字面量计数）
export const TCK_ACTIONS = {
  WEB_OPEN: 'web.open',
  COMPOSER_FILL: 'chat.composer.fill',
  CONNECTOR_NAVIGATE: 'connector.navigate',
};

// 白名单：可执行动作 + 处理器归属；exec 一律 null = 未实现（fail-closed，不执行）
export const ACTION_DISPATCH = {
  'web.open': { handler: 'browser', exec: null, note: '打开 URL（执行器未实现）' },
  'chat.composer.fill': { handler: 'composer', exec: null, note: '回填聊天输入框（执行器未实现）' },
  'connector.navigate': { handler: 'connector', exec: null, note: '连接器跳转（候选，执行器未实现）' },
};

// 分布（OBS-static，来自朋友包 widget 源码静态计数）
export const ACTION_DISTRIBUTION = { 'chat.composer.fill': 47, 'connector.navigate': 1, 'web.open': 4 };

export function validateAction(action) {
  if (!action || typeof action !== 'object') return { ok: false, errors: ['action must be object'] };
  if (!Object.values(TCK_ACTIONS).includes(action.type)) {
    return { ok: false, errors: ['action.type must be one of ' + Object.values(TCK_ACTIONS).join('|')] };
  }
  if (action.type === TCK_ACTIONS.WEB_OPEN) {
    if (typeof action.url !== 'string' || !action.url) return { ok: false, errors: ['web.open requires url:string'] };
  }
  if (action.type === TCK_ACTIONS.COMPOSER_FILL) {
    if (typeof action.text !== 'string') return { ok: false, errors: ['composer.fill requires text:string'] };
    if (action.text.length > 4000) return { ok: false, errors: ['composer.fill text max 4000'] };
  }
  return { ok: true };
}

// fail-closed：任何动作当前都不可派发（执行器未实现）
export function isDispatchable(action) {
  const v = validateAction(action);
  if (!v.ok) return { ok: false, reason: 'invalid', errors: v.errors };
  const entry = ACTION_DISPATCH[action.type];
  if (!entry || !entry.exec) return { ok: false, reason: 'executor not implemented', handler: entry && entry.handler };
  return { ok: true, handler: entry.handler };
}