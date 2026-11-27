// M0 单 owner 边界占位（回流自验证仓 D2，commit ac662f0）。
// 注意：仅适用于受控单 owner 沙箱；正式 owner 判定由 G03 契约定后替换本模块。
export const DEFAULT_ACTOR = 'demo-operator';

export function expectedActor(env = process.env) {
  return env.TOMORROW_DEMO_ACTOR || DEFAULT_ACTOR;
}

// 会话失败→401；签名有效但 actor 非预期→403；通过→ok
export function guardOwner(v) {
  if (!v || !v.ok) return { ok: false, status: 401, error: (v && v.error) || '需会话' };
  if (v.actor !== expectedActor()) return { ok: false, status: 403, error: '非预期操作者（单 owner 边界）' };
  return { ok: true };
}
