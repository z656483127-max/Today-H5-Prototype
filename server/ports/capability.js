// 应用级能力门禁（OWN 设计）：三开关独立于 P5 模块开关，不冒充全应用门禁
export const CAP = { REAL_MODEL: 'REAL_MODEL', REAL_OBSERVATION: 'REAL_OBSERVATION', EXTERNAL_ACTION: 'EXTERNAL_ACTION' };

export function providerConfigured(env = process.env) {
  const k = env.DEEPSEEK_API_KEY || '';
  return k.startsWith('sk-');
}

export function capabilityConfig(env = process.env) {
  return {
    [CAP.REAL_MODEL]: { enabled: env.REAL_MODEL_ENABLED === '1', configured: providerConfigured(env) },
    [CAP.REAL_OBSERVATION]: { enabled: env.REAL_OBSERVATION_ENABLED === '1' },
    [CAP.EXTERNAL_ACTION]: { enabled: env.EXTERNAL_ACTION_ENABLED === '1' },
  };
}

// 门禁判定：enabled 且（模型类还需 configured）才放行；配置 key 只表示凭据已提供，不自动授权调用
export function gate(name, env = process.env) {
  const c = capabilityConfig(env)[name];
  if (!c) return { ok: false, code: 'unknown_capability', reason: name + ' unknown' };
  if (!c.enabled) return { ok: false, code: 'capability_disabled', reason: name + ' disabled' };
  if (name === CAP.REAL_MODEL && !c.configured) return { ok: false, code: 'provider_not_configured', reason: name + ' enabled but provider key missing' };
  return { ok: true };
}