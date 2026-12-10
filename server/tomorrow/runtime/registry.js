// Agent 底座第一期：能力注册表 + 统一入口（cc 2026-12-10，docs/plan/AGENT-RUNTIME-第一期设计-20261210.md）【L4 应用层】
// 所有能力（聊天工具、技能、后台执行者工具、全家桶）在这里登记一次：参数、风险、确认、计费、超时、开关。
// invoke() 是唯一执行入口：查登记 → 开关 → 参数 → 权限/确认 → 预算 → 带超时执行 → 记账 → 留痕。
// 第一期第 1 步：只建表与入口、把现有能力登记进来（开关 TOMORROW_RUNTIME_V1 默认关，聊天主链仍走旧路径，行为不变）。
// 执行器一律由调用方注入（ctx.runners / cap.run），本层不 import 具体实现，避免跨层依赖。

export const RISKS = Object.freeze(['read', 'self_write', 'external']);
export const CONFIRMS = Object.freeze(['never', 'external_only', 'always']);
export const KINDS = Object.freeze(['tool', 'skill', 'suite', 'internal', 'connector']);
export const SURFACES = Object.freeze(['chat', 'agent', 'card']);
export const COST_UNITS = Object.freeze(['call', 'page', 'token', 'second']);

export function runtimeV1Enabled(env = process.env) { return env.TOMORROW_RUNTIME_V1 === '1'; }

const fail = (code, message, extra = {}) => ({ ok: false, code, message, ...extra });

/** 一条能力登记是否完整（缺任何一项都不收：风险/计费/超时/开关必须写清楚） */
export function validateCapability(cap) {
  const errs = [];
  if (!cap || typeof cap !== 'object') return ['not an object'];
  if (typeof cap.name !== 'string' || !/^[a-z][a-z0-9_]{1,63}$/.test(cap.name)) errs.push('name');
  if (!KINDS.includes(cap.kind)) errs.push('kind');
  if (!Array.isArray(cap.surfaces) || !cap.surfaces.length || cap.surfaces.some((s) => !SURFACES.includes(s))) errs.push('surfaces');
  if (!cap.schema || cap.schema.type !== 'object') errs.push('schema');
  if (typeof cap.description !== 'string' || !cap.description.trim()) errs.push('description');
  if (!RISKS.includes(cap.risk)) errs.push('risk');
  if (!CONFIRMS.includes(cap.confirm)) errs.push('confirm');
  if (!cap.cost || !COST_UNITS.includes(cap.cost.unit) || !(Number(cap.cost.price) >= 0)) errs.push('cost');
  if (cap.cost && cap.cost.dailyCap !== null && cap.cost.dailyCap !== undefined && !(Number.isInteger(cap.cost.dailyCap) && cap.cost.dailyCap > 0)) errs.push('cost.dailyCap');
  if (!(Number.isInteger(cap.timeoutMs) && cap.timeoutMs > 0)) errs.push('timeoutMs');
  if (cap.flag !== null && (typeof cap.flag !== 'string' || !/^[A-Z][A-Z0-9_]+$/.test(cap.flag))) errs.push('flag');
  if (cap.idempotent !== undefined && typeof cap.idempotent !== 'boolean') errs.push('idempotent');
  if (cap.flag && typeof cap.enabled !== 'function') errs.push('enabled'); // 有开关就必须给读开关的函数
  return errs;
}

/** 开关语义：登记里的 enabled(env) 说了算（开关名写在 flag 里供登记/文档核对；按字面量读 env，过 env 登记门的动态键扫描） */
export function capabilityOn(cap, env = process.env) { return typeof cap.enabled === 'function' ? cap.enabled(env) !== false : true; }

export function createRegistry() {
  const caps = new Map();
  return {
    register(cap) {
      const errs = validateCapability(cap);
      if (errs.length) throw new Error('capability ' + (cap && cap.name) + ' 登记不完整：' + errs.join(','));
      if (caps.has(cap.name)) throw new Error('capability 重名：' + cap.name);
      caps.set(cap.name, Object.freeze({ ...cap, cost: Object.freeze({ dailyCap: null, ...cap.cost }) }));
      return this;
    },
    get(name) { return caps.get(name) || null; },
    names() { return [...caps.keys()]; },
    list() { return [...caps.values()]; },
    /** 给模型看的工具列表（OpenAI function 格式）：按主体 + 开关过滤 */
    toolsFor(surface, { env = process.env } = {}) {
      return [...caps.values()]
        .filter((c) => c.kind !== 'internal' && c.kind !== 'suite' && c.surfaces.includes(surface) && capabilityOn(c, env))
        .map((c) => ({ type: 'function', function: { name: c.name, description: c.description, parameters: c.schema } }));
    },
  };
}

// —— 参数校验（够用的 JSON Schema 子集：type / required / properties.type / enum / additionalProperties:false）——
function typeOk(v, t) {
  if (t === 'string') return typeof v === 'string';
  if (t === 'number') return typeof v === 'number' && Number.isFinite(v);
  if (t === 'integer') return Number.isInteger(v);
  if (t === 'boolean') return typeof v === 'boolean';
  if (t === 'array') return Array.isArray(v);
  if (t === 'object') return !!v && typeof v === 'object' && !Array.isArray(v);
  return true;
}
export function checkArgs(schema, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return '参数必须是对象';
  const props = schema.properties || {};
  for (const k of schema.required || []) if (args[k] === undefined || args[k] === null || args[k] === '') return '缺少参数 ' + k;
  for (const [k, v] of Object.entries(args)) {
    const p = props[k];
    if (!p) { if (schema.additionalProperties === false) return '多余参数 ' + k; continue; }
    if (p.type && v !== undefined && v !== null && !typeOk(v, p.type)) return '参数 ' + k + ' 类型应为 ' + p.type;
    if (Array.isArray(p.enum) && v !== undefined && !p.enum.includes(v)) return '参数 ' + k + ' 取值不在 ' + p.enum.join('/');
  }
  return null;
}

/**
 * 唯一执行入口。
 * ctx：{ actor, surface, env, signal, runId, step, confirmed,
 *        runners:{[name]:fn}（执行器注入，优先于 cap.run）, usage:{ count(actor,name,day)->n, record({...}) }, emit(event,data) }
 */
export async function invoke(registry, name, args = {}, ctx = {}) {
  const t0 = Date.now();
  const env = ctx.env || process.env;
  const emit = typeof ctx.emit === 'function' ? ctx.emit : () => {};
  const done = (result, extra = {}) => {
    try { emit('capability.invoked', { name, ok: !!result.ok, code: result.ok ? null : result.code, ms: Date.now() - t0, runId: ctx.runId || null, step: ctx.step ?? null, surface: ctx.surface || null, ...extra }); } catch { /* 留痕失败不影响结果 */ }
    return result;
  };
  const cap = registry.get(name);
  if (!cap) return done(fail('capability.unknown', '没有这个能力：' + name));
  if (!capabilityOn(cap, env)) return done(fail('capability.disabled', '这个能力现在关着'));
  if (ctx.surface && !cap.surfaces.includes(ctx.surface)) return done(fail('capability.surface', '这里不能用这个能力'));
  if (typeof ctx.actor !== 'string' || !ctx.actor) return done(fail('capability.no_actor', '缺少归属账号'));
  const bad = checkArgs(cap.schema, args);
  if (bad) return done(fail('capability.invalid_args', bad));
  const needConfirm = cap.confirm === 'always' || (cap.confirm === 'external_only' && cap.risk === 'external');
  if (needConfirm && ctx.confirmed !== true) return done({ ok: false, code: 'capability.needs_confirm', message: '这一步要先经你确认', proposal: { name, args, risk: cap.risk } });
  const day = new Date().toISOString().slice(0, 10);
  if (cap.cost.dailyCap && ctx.usage && typeof ctx.usage.count === 'function') {
    let used = 0;
    try { used = Number(ctx.usage.count(ctx.actor, name, day)) || 0; } catch { used = 0; }
    if (used >= cap.cost.dailyCap) return done(fail('capability.budget_exceeded', '今天这项已经用到上限了（' + cap.cost.dailyCap + ' 次）'));
  }
  const run = (ctx.runners && ctx.runners[name]) || cap.run;
  if (typeof run !== 'function') return done(fail('capability.no_runner', '这个能力在当前环境没接执行器'));
  const timeout = AbortSignal.timeout(cap.timeoutMs);
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout;
  let result;
  try {
    result = await Promise.race([
      Promise.resolve().then(() => run(args, { ...ctx, signal, capability: cap })),
      new Promise((_, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('timeout'), { code: timeout.aborted ? 'capability.timeout' : 'capability.cancelled' })), { once: true })),
    ]);
  } catch (e) {
    return done(fail(e && e.code && String(e.code).startsWith('capability.') ? e.code : 'capability.failed', e && e.code === 'capability.timeout' ? '这一步超时了' : '这一步没做成'));
  }
  const out = result && typeof result === 'object' ? result : { ok: false, code: 'capability.bad_result', message: '执行器没有返回结果' };
  const units = cap.cost.unit === 'call' ? 1 : Number(out.units) || 0;
  const costYuan = units * Number(cap.cost.price || 0);
  if (ctx.usage && typeof ctx.usage.record === 'function') {
    try { ctx.usage.record({ actor: ctx.actor, name, day, units, costYuan, ok: out.ok !== false }); } catch { /* 记账失败不影响结果，事件里仍有 cost */ }
  }
  // 执行器失败却没给 code（如天气源连不上）→ 补统一的 capability.failed，留痕与管理平台才能按原因归类
  return done(out.ok === false ? { ...out, code: out.code || 'capability.failed' } : { ok: true, ...out }, { units, costYuan });
}
