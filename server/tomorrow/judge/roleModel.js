// P0 角色登记表 + 按角色选模型（cc 2026-12-08，docs/plan/AGENT-ROLES-V1-20261208.md）【L2，经 modelAccess 调 L1】
// 对齐 Today：前台快模型、后台推理模型、异步任务 agent 各管一摊；每个角色有自己的模型、思考档、超时、计量类别和开关。
// 覆盖方式：TOMORROW_ROLE_MODELS（JSON，按角色覆盖 provider/model/thinking/effort/timeoutMs），例：
//   {"memory_steward":{"model":"deepseek-flash","thinking":true,"effort":"high"}}
// 选型依据（evals/agents/run-steward-eval.mjs，2026-12-08，k=2）：记忆管家 flash+思考 复核 24/24、危险错误 0、p50 1.9s；
// v4-pro+思考 敏感度 59/60 但复核 22/24、p90 17s；deepseek-chat / deepseek-reasoner 两个旧名实际都路由到 deepseek-flash。
// 默认一律 flash+思考（目前唯一有实测依据的配置）；某个角色只有在自己的测评里证明 v4-pro 更好才换（用户 2026-12-08：效果为主、多不一定精）。
// 规划中的角色（stage=planned）未测评、未上线，任何代码不得调用；角色收敛与主控设计见 docs/plan/AGENT-ROLES-V1-20261208.md §6。
// 供应商接口（用户决定 2026-12-08：先留接口不接）：只有 deepseek 可用；其它 provider 明确返回 provider_not_configured，不静默回落。
import { complete } from './modelAccess.js';

export const ROLES = Object.freeze({
  chat:            { label: '前台对话',   provider: 'deepseek', model: null,              thinking: null,  effort: null,   timeoutMs: null,   usage: 'tasks',          stage: 'live' },
  memory_steward:  { label: '记忆管家',   provider: 'deepseek', model: 'deepseek-flash', thinking: true,  effort: 'high', timeoutMs: 90000,  usage: 'memory_updates', stage: 'live' },
  memory_extract:  { label: '候选抽取',   provider: 'deepseek', model: null,              thinking: false, effort: null,   timeoutMs: 20000,  usage: 'memory_updates', stage: 'live' },
  profile_writer:  { label: '画像撰写',   provider: 'deepseek', model: 'deepseek-flash', thinking: true,  effort: 'high', timeoutMs: 120000, usage: 'memory_updates', stage: 'live' },
  task_agent:      { label: '任务 Agent', provider: 'deepseek', model: 'deepseek-flash', thinking: true,  effort: 'high', timeoutMs: 600000, usage: 'tasks',          stage: 'planned' },
  proactive_judge: { label: '主动判断',   provider: 'deepseek', model: 'deepseek-flash', thinking: true,  effort: 'high', timeoutMs: 60000,  usage: 'system_reminder', stage: 'planned' },
  verifier:        { label: '检查员',     provider: 'deepseek', model: 'deepseek-flash', thinking: true,  effort: 'high', timeoutMs: 60000,  usage: 'tasks',          stage: 'planned', mode: 'log' },
});

// 供应商接口：新增一家 = 在这里登记一个 complete 实现（同 lib/llm.complete 的入参/返回契约）
const PROVIDERS = Object.freeze({
  deepseek: { available: () => true, complete: (opts) => complete(opts) },
  openai_compatible: { available: () => false }, // 预留：GLM / MiniMax / Qwen 等 OpenAI 兼容接口（用户决定：暂不接）
});
export const PROVIDER_IDS = Object.freeze(Object.keys(PROVIDERS));

function overrides(env) {
  const raw = env.TOMORROW_ROLE_MODELS;
  if (!raw) return {};
  try { const v = JSON.parse(raw); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; }
}

export function roleConfig(role, env = process.env) {
  const base = ROLES[role];
  if (!base) throw new Error('unknown model role: ' + role);
  const o = overrides(env)[role] || {};
  const pick = (k, ok) => (o[k] !== undefined && ok(o[k]) ? o[k] : base[k]);
  return {
    role, label: base.label, usage: base.usage, stage: base.stage, ...(base.mode ? { mode: base.mode } : {}),
    provider: pick('provider', (v) => typeof v === 'string'),
    model: pick('model', (v) => typeof v === 'string' && /^[\w.\-:/]{1,64}$/.test(v)),
    thinking: pick('thinking', (v) => typeof v === 'boolean'),
    effort: pick('effort', (v) => ['low', 'high', 'max'].includes(v)),
    timeoutMs: pick('timeoutMs', (v) => Number.isInteger(v) && v >= 1000 && v <= 3600000),
  };
}

// 角色的调用入口：返回与 lib/llm.complete 同契约的 transport；角色没指定的项（null）沿用调用方/全局默认
export function roleComplete(role, env = process.env) {
  const cfg = roleConfig(role, env);
  const provider = PROVIDERS[cfg.provider];
  return async (opts = {}) => {
    if (!provider || !provider.available()) return { ok: false, code: 'provider_not_configured', message: '角色「' + cfg.label + '」配置的模型供应商 ' + cfg.provider + ' 未接入' };
    const call = { ...opts };
    if (cfg.model) call.model = cfg.model;
    if (cfg.thinking !== null && cfg.thinking !== undefined) call.thinking = cfg.thinking;
    if (cfg.effort) call.thinkingEffort = cfg.effort;
    if (cfg.timeoutMs && !call.signal) call.signal = AbortSignal.timeout(cfg.timeoutMs);
    return provider.complete(call);
  };
}

// 运维/页面用：当前每个角色实际用的模型（不含密钥）
export function roleTable(env = process.env) {
  return Object.keys(ROLES).map((r) => roleConfig(r, env));
}
