// C 线 · 底座第三期：计划用到的内部能力（DSH 2026-12-10）【L3 运行时登记】
// 「列任务清单」没有对应的模型工具（任务清单平时是提示词上下文），但计划里可以成为一步——
// 登记为 kind=internal：不进模型工具列表（runtime/catalog.js toolsFor 会滤掉 internal），只走 invoke 统一入口，
// 于是同样有开关/超时/留痕/运行账，执行器由调用方（application/planRuns.js）注入。
import { planV1Enabled } from './detect.js';

export const PLAN_TASK_LIST_CAPABILITY = Object.freeze({
  name: 'plan_task_list',
  kind: 'internal',
  surfaces: ['chat'],
  description: '列他本人的未完成任务（只读，按截止时间排）。计划里的「列清单」一步用它。',
  schema: { type: 'object', properties: {}, additionalProperties: false },
  risk: 'read',
  confirm: 'never',
  idempotent: true,
  cost: { unit: 'call', price: 0, dailyCap: null },
  timeoutMs: 8000,
  flag: 'TOMORROW_PLAN_V1',
  enabled: (env) => planV1Enabled(env),
});

/** 把计划内部能力登记进给定注册表（已登记则不动；幂等）。 */
export function registerPlanCapabilities(registry) {
  if (!registry || typeof registry.get !== 'function' || typeof registry.register !== 'function') return registry;
  if (!registry.get(PLAN_TASK_LIST_CAPABILITY.name)) registry.register({ ...PLAN_TASK_LIST_CAPABILITY });
  return registry;
}
