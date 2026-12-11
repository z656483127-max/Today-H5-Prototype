// G4 治理层 · 功能开关统一读取口（按账号灰度：全关 / 白名单账号 / 全开）。
//
// 为什么要有这一层：77 个功能开关此前散落在各处自己读 env（`env.X === '1'`、`env.X !== '0'`…），
// 灰度只能整机开或整机关，且每个新开关都要再发明一次读法。从 2026-12-11 起：
//   · 单开关事实源仍是 docs/env-registry.json（stage/owner/since/reviewBy 也在那里），运行时仍读 env；
//   · 但「按账号灰度」只经本模块，调用方不再自己拼 env 判断；
//   · 三态由 TOMORROW_FLAG_ROLLOUT 一个环境变量描述（不新建 JSON 文件、不落库，纯部署配置）。
//
// TOMORROW_FLAG_ROLLOUT 形状（JSON，字符串值为 mode 的简写也接受）：
//   {"TOMORROW_MEMORY_TOPICS":{"mode":"whitelist","accounts":["demo-operator"]},
//    "TOMORROW_PLAN_V1":"on"}
//   mode=off       谁都不开（盖过 env）
//   mode=on        对所有人开（盖过 env；上线前先用 whitelist，别用它做永久开）
//   mode=whitelist 只有 accounts 里的账号开（每项是登录后的 ownerId；老 demo 模式是 demo-operator）
//
// 语义与失败口径：
//   · 不配 TOMORROW_FLAG_ROLLOUT（或配了但没提这个开关）→ 完全沿用该开关原来的 env 语义，行为逐字不变；
//   · 配错（不是 JSON、mode 不认识、开关名没接入本模块）→ 该条忽略并在 describeRolloutConfig().invalid 报出，
//     不改变原行为（fail-safe：灰度配置坏了不会把线上悄悄全开/全关）；
//   · whitelist 的 accounts 支持数组或逗号分隔字符串；空名单 = 谁都不开；
//   · 没传 actor 时 whitelist 一律不开（调用方没身份信息的路径请继续用原 env 读法或补 actor）。
//
// 接入口径：只收「已接入统一读取」的开关（READERS 白名单）。未接入的名字调用会抛错，避免拼错名字
// 静默永远关；新增开关时在这里加一行 reader，并在 docs/env-registry.json 登记 stage/owner/since/reviewBy。
export const FLAG_ROLLOUT_ENV = 'TOMORROW_FLAG_ROLLOUT';

export const GRAY_MODES = Object.freeze(['off', 'whitelist', 'on']);

// 已接入统一读取的开关：每个 reader 保留该开关原来的「开」判定（这里 6 个新开关都是 === '1'）。
// 注意：这里用字面量属性访问，env-registry 的登记门能静态扫到；不要改成 env[name]。
const READERS = Object.freeze({
  TOMORROW_PLAN_V1: (env) => env.TOMORROW_PLAN_V1,
  TOMORROW_CALC_TOOLS: (env) => env.TOMORROW_CALC_TOOLS,
  TOMORROW_MEMORY_CHANGES: (env) => env.TOMORROW_MEMORY_CHANGES,
  TOMORROW_MEMORY_TASK_LINK: (env) => env.TOMORROW_MEMORY_TASK_LINK,
  TOMORROW_MEMORY_TOPICS: (env) => env.TOMORROW_MEMORY_TOPICS,
  TOMORROW_AGENT_TASKS: (env) => env.TOMORROW_AGENT_TASKS,
});

export const GOVERNED_FLAGS = Object.freeze(Object.keys(READERS));

// 解析结果按原始字符串缓存（env 在进程内不变；单测可 resetRolloutCache 清）。
const CACHE_LIMIT = 4;
const cache = new Map();

function splitAccounts(value) {
  const list = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(',')
      : [];
  return new Set(list.map((item) => String(item == null ? '' : item).trim()).filter(Boolean));
}

/**
 * 解析 TOMORROW_FLAG_ROLLOUT（纯函数，可注入 env/原文测试）。
 * @returns {{flags: Map<string, {mode: string, accounts: Set<string>}>, invalid: Array<{flag: string|null, reason: string}>}}
 */
export function parseRolloutConfig(raw) {
  const out = { flags: new Map(), invalid: [] };
  if (raw == null || String(raw).trim() === '') return out;
  let parsed;
  try {
    parsed = JSON.parse(String(raw));
  } catch {
    out.invalid.push({ flag: null, reason: 'bad_json' });
    return out;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    out.invalid.push({ flag: null, reason: 'bad_shape' });
    return out;
  }
  for (const [flag, spec] of Object.entries(parsed)) {
    const mode = typeof spec === 'string' ? spec : spec && typeof spec === 'object' ? spec.mode : null;
    if (!READERS[flag]) {
      out.invalid.push({ flag, reason: 'unknown_flag' });
      continue;
    }
    if (!GRAY_MODES.includes(mode)) {
      out.invalid.push({ flag, reason: 'bad_mode' });
      continue;
    }
    const accounts = mode === 'whitelist'
      ? splitAccounts(spec && typeof spec === 'object' ? spec.accounts : null)
      : new Set();
    out.flags.set(flag, Object.freeze({ mode, accounts }));
  }
  return out;
}

function configOf(env) {
  const raw = env ? env.TOMORROW_FLAG_ROLLOUT : undefined;
  const key = raw == null ? '' : String(raw);
  if (cache.has(key)) return cache.get(key);
  const parsed = parseRolloutConfig(key);
  if (cache.size >= CACHE_LIMIT) cache.clear();
  cache.set(key, parsed);
  return parsed;
}

export function resetRolloutCache() {
  cache.clear();
}

/**
 * 读一个开关的三态判定。
 * @param {string} name 开关名（必须在 READERS 里）
 * @param {{actor?: string|null, env?: Record<string, string|undefined>}} [options]
 * @returns {{name: string, enabled: boolean, mode: string, source: 'env'|'rollout', base: boolean, matched: boolean}}
 */
export function flagState(name, { actor = null, env = process.env } = {}) {
  const reader = READERS[name];
  if (typeof reader !== 'function') {
    throw new Error('flagRollout: 开关 ' + String(name) + ' 没有接入统一读取（先在 contracts/flagRollout.js 的 READERS 登记）');
  }
  const base = reader(env) === '1';
  const rule = configOf(env).flags.get(name);
  if (!rule) {
    return { name, enabled: base, mode: base ? 'env-on' : 'env-off', source: 'env', base, matched: base };
  }
  if (rule.mode === 'off') return { name, enabled: false, mode: 'off', source: 'rollout', base, matched: false };
  if (rule.mode === 'on') return { name, enabled: true, mode: 'on', source: 'rollout', base, matched: true };
  const matched = actor != null && actor !== '' && rule.accounts.has(String(actor));
  return { name, enabled: matched, mode: 'whitelist', source: 'rollout', base, matched };
}

/** 布尔快捷读法：调用方只需要「开没开」时用它。 */
export function flagEnabled(name, options = {}) {
  return flagState(name, options).enabled;
}

/** 诊断用：当前灰度配置解析结果（CLI / 排障看，不参与业务判断）。 */
export function describeRolloutConfig(env = process.env) {
  const raw = env ? env.TOMORROW_FLAG_ROLLOUT : undefined;
  const parsed = configOf(env);
  return {
    env: FLAG_ROLLOUT_ENV,
    configured: raw != null && String(raw).trim() !== '',
    flags: [...parsed.flags.entries()].map(([flag, rule]) => ({
      flag,
      mode: rule.mode,
      accounts: [...rule.accounts],
    })),
    invalid: parsed.invalid.map((item) => ({ ...item })),
    governed: [...GOVERNED_FLAGS],
  };
}
