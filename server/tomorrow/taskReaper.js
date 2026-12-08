// 任务租约 reaper 接线（DSH 2026-12-05 第6轮 · 任务四件套收尾）：
// 部署入口 server-3803.js 的轮询块调这里（仅 MANAGE_BYPASS=1 或 TASK_REAPER_TICK=1 时启动），
// 只做两件事、不复制业务规则（与 routines/driver.js 同一范式）：
//   1) 开关判定（纯函数）：reaperTickEnabled —— MANAGE_BYPASS=1 或 TASK_REAPER_TICK=1，默认关闭；
//   2) 周期解析（纯函数）：reaperTickIntervalMs —— TASK_REAPER_TICK_INTERVAL_MS 可配（默认 60s，<1s 回退默认）；
//   3) 执行一轮全量 tick：runReaperTick —— 直连全局 store（无 actor 全表版，同 ownerStore
//      内部引用 store/index.js 全局 store 的口径），调 tasks.reapExpiredLeases({now})，不经 HTTP。
// 回收语义由 store 层实现（sqlite：全表扫描过期 running → queued + 台账留痕；json 后端同构同口径）；
// 这里只做「60s 一轮」的接线，不实现回收规则。异常一律收敛为 {ok:false,error} 不抛出。
// 惰性加载 store（不在模块顶层 import——避免"仅加载模块就初始化 sqlite"破坏
// p1-health 的 fresh-directories 惰性初始化契约）。
import { beatLoop } from './loopHeartbeat.js';

// 调度开关（部署入口据此决定是否起轮询）：MANAGE_BYPASS 或 TASK_REAPER_TICK=1。
// 默认关闭——定时写盘是显式启用的运营能力，不在默认部署里静默运行（同 briefJobs/routines 口径）。
export function reaperTickEnabled(env = process.env) {
  return env.MANAGE_BYPASS === '1' || env.TASK_REAPER_TICK === '1';
}

export const DEFAULT_REAPER_TICK_INTERVAL_MS = 60 * 1000;

// 轮询周期（毫秒）：TASK_REAPER_TICK_INTERVAL_MS 可配；非法或 <1s 回退默认 60s（防误配成忙循环）。
export function reaperTickIntervalMs(env = process.env) {
  const raw = Number(env && env.TASK_REAPER_TICK_INTERVAL_MS);
  return Number.isFinite(raw) && raw >= 1000 ? raw : DEFAULT_REAPER_TICK_INTERVAL_MS;
}

// 执行一轮全量回收：store 可注入（测试用假实现），缺省用全局 store（无 actor 全表扫描，
// 不依赖 authn/ownerStore 的 actor 分区——reapExpiredLeases 本就是无 actor 全表方法）。
// 异常一律收敛为 {ok:false,error} 不抛出——一次失败不能打死整条轮询（同 runRoutinesTick 口径）。
async function runReaperTickCore({ now = Date.now(), store: injected } = {}) {
  try {
    const s = injected || (await import('../store/index.js')).store;
    const result = s.tasks.reapExpiredLeases({ now });
    return { ok: true, result };
  } catch (error) {
    return { ok: false, error: (error && error.message) || String(error) };
  }
}

// L1 回路心跳（cc 2026-12-06）：定时器每轮都打点，连败可见。
export async function runReaperTick(...args) {
  let out;
  try { out = await runReaperTickCore(...args); }
  catch (error) { beatLoop('task_reaper', { ok: false, note: String(error && error.message || error) }); throw error; }
  beatLoop('task_reaper', { ok: !out || out.ok !== false, note: out && out.error ? String(out.error) : '' });
  return out;
}

