// 角色登记表 + 按角色选模型（cc 2026-12-08，docs/plan/AGENT-ROLES-V1-20261208.md §6/§8）【L2，经 modelAccess 调 L1】
// 收敛为 4 个角色（用户 2026-12-08：要有总的主控、不能乱、多不一定精）：
//   chat 主控（对用户唯一的决策者：对话回复 / 主动开口 / 卡片与洞察产出）、memory_steward 记忆管家（抽取 / 维护 / 画像 / 夜间）、
//   task_agent 任务执行者（只由主控派）、verifier 检查员（只记录）。
// 每个角色一套默认（模型、思考档、超时、计量类别）；角色下的「任务」(tasks) 只覆盖确有差别的项（如画像超时更长、抽取要快）。
// 旧角色名（memory_extract / profile_writer / proactive_judge）作别名保留 = 对应角色的对应任务，旧配置照样生效。
// 覆盖方式：TOMORROW_ROLE_MODELS（JSON）：按角色 {"memory_steward":{...}}，或按任务 {"memory_steward.extract":{...}}（旧别名同任务级）。
// 选型（evals/agents/）：记忆管家 flash+思考 复核 24/24、危险错误 0；抽取见 run-extract-eval.mjs 与 §8。
// 默认一律 flash+思考；某个角色/任务只有在自己的测评里证明别的配置更好才换。
// stage 语义：live=已测评+常态可用；observing=已测评+正在观察期（只记录不动作，如 A2 影子/A4 检查员）；planned=未测评、任何代码不得调用。
// 供应商接口（用户决定：先留接口不接）：只有 deepseek 可用；其它 provider 明确返回 provider_not_configured，不静默回落。
import { complete } from './modelAccess.js';

const FLASH_THINK = { provider: 'deepseek', model: 'deepseek-flash', thinking: true, effort: 'high' };

export const ROLES = Object.freeze({
  chat: { label: '主控', provider: 'deepseek', model: 'deepseek-flash', thinking: null, effort: null, timeoutMs: null, usage: 'tasks', stage: 'live',
    tasks: {
      reply: { label: '对话回复' },
      proactive: { label: '主动开口', usage: 'system_reminder', stage: 'observing', timeoutMs: 60000 },
      content: { label: '卡片与洞察', usage: 'chat_runs' },
      // 语义判断（任务卡 20261217-02 · P1 影子期）：每轮最多 1 次结构化判断，flash 不思考。
      // 影子期超时放宽到 3 秒以看清真实延迟分布（生效期的等待预算 1.2 秒由报告按 judgeMs 统计「超预算比例」，P2 再收紧）；
      // observing = 只记录不生效（TOMORROW_SEMANTIC_JUDGE=shadow 才调用，默认不调）
      judge: { label: '语义判断', model: 'deepseek-flash', thinking: false, timeoutMs: 3000, stage: 'observing' },
    } },
  memory_steward: { label: '记忆管家', ...FLASH_THINK, timeoutMs: 90000, usage: 'memory_updates', stage: 'live',
    tasks: {
      // 抽取（12-08 run-extract-eval，54 句 k=2）：flash 不思考 72/72、p50 0.9s；flash+思考 71/72 且多 30% token、出现超 5 秒；v4-pro+思考 被注入、近半超时 → 不开思考
      extract: { label: '候选抽取', model: 'deepseek-flash', thinking: false, effort: null, timeoutMs: 20000 },
      maintain: { label: '维护（过时/检索注/敏感度/槽位复核）' },
      profile: { label: '画像撰写', timeoutMs: 120000 },
      nightly: { label: '夜间整理' },
    } },
  // 任务执行者（12-08 run-task-agent-eval，6 题 k=2 两轮 + k=1）：flash+思考 与 flash 不思考 都 12/12，差别在误差内 → 按规则留默认 flash+思考
  task_agent: { label: '任务执行者', ...FLASH_THINK, timeoutMs: 600000, usage: 'tasks', stage: 'live', tasks: { run: { label: '执行' } } },
  verifier: { label: '检查员', ...FLASH_THINK, timeoutMs: 60000, usage: 'tasks', stage: 'observing', mode: 'log', tasks: { check: { label: '抽查' } } },
});

// 旧角色名 → [角色, 任务]
export const ROLE_ALIASES = Object.freeze({
  memory_extract: ['memory_steward', 'extract'],
  profile_writer: ['memory_steward', 'profile'],
  proactive_judge: ['chat', 'proactive'],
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

/** 'memory_steward' / 'memory_steward.extract' / 旧名 'profile_writer'，或 (role, {task}) → [role, task|null] */
export function resolveRole(role, task = null) {
  if (ROLE_ALIASES[role]) return ROLE_ALIASES[role];
  const [r, t] = String(role).split('.');
  if (!ROLES[r]) throw new Error('unknown model role: ' + role);
  const tk = t || task || null;
  if (tk && !ROLES[r].tasks[tk]) throw new Error('unknown task ' + tk + ' for role ' + r);
  return [r, tk];
}

const VALID = {
  provider: (v) => typeof v === 'string',
  model: (v) => v === null || (typeof v === 'string' && /^[\w.\-:/]{1,64}$/.test(v)),
  thinking: (v) => v === null || typeof v === 'boolean',
  effort: (v) => v === null || ['low', 'high', 'max'].includes(v),
  timeoutMs: (v) => Number.isInteger(v) && v >= 1000 && v <= 3600000,
};

export function roleConfig(role, env = process.env, { task = null } = {}) {
  const [r, t] = resolveRole(role, task);
  const base = ROLES[r];
  const tdef = t ? base.tasks[t] : {};
  const o = overrides(env);
  const aliasKey = Object.keys(ROLE_ALIASES).find((a) => ROLE_ALIASES[a][0] === r && ROLE_ALIASES[a][1] === t);
  // 优先级：任务级覆盖（role.task 或旧别名）> 角色级覆盖 > 任务默认 > 角色默认
  const layers = [o[r] || {}, ...(t ? [o[aliasKey] || {}, o[r + '.' + t] || {}] : [])];
  const pick = (k) => {
    let v = tdef[k] !== undefined ? tdef[k] : base[k];
    // 角色级覆盖只在任务没有专门默认时生效（如抽取默认不思考，不被「整个管家开思考」连带改掉）；任务级覆盖总生效
    if (layers[0][k] !== undefined && VALID[k](layers[0][k]) && tdef[k] === undefined) v = layers[0][k];
    for (const l of layers.slice(1)) if (l[k] !== undefined && VALID[k](l[k])) v = l[k];
    return v;
  };
  return {
    role: r, task: t, label: t ? base.label + '·' + tdef.label : base.label,
    usage: tdef.usage || base.usage, stage: tdef.stage || base.stage, ...(base.mode ? { mode: base.mode } : {}),
    provider: pick('provider'), model: pick('model'), thinking: pick('thinking'), effort: pick('effort'), timeoutMs: pick('timeoutMs'),
  };
}

// 角色的调用入口：返回与 lib/llm.complete 同契约的 transport；角色没指定的项（null）沿用调用方/全局默认
export function roleComplete(role, env = process.env, { task = null } = {}) {
  const cfg = roleConfig(role, env, { task });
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

// 运维/页面用：每个角色、每个任务当前实际用的模型（不含密钥）
export function roleTable(env = process.env) {
  return Object.keys(ROLES).flatMap((r) => [roleConfig(r, env), ...Object.keys(ROLES[r].tasks).map((t) => roleConfig(r, env, { task: t }))]);
}
