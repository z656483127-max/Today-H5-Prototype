// 例程驱动接线（DSH 2026-12-05 第5轮 · P0「建了例程到点不跑 → 真执行」；2026-12-06 任务卡⑥
// 追加晨间预生成附跑）：
// 部署入口 server-3803.js 的轮询块调这里（仅 MANAGE_BYPASS=1 或 ROUTINES_TICK=1 时启动），
// 只做四件事、不复制业务规则（与 application/briefJobs.js 同一范式）：
//   1) 开关判定（纯函数）：routinesTickEnabled —— MANAGE_BYPASS=1 或 ROUTINES_TICK=1，默认关闭；
//   2) 周期解析（纯函数）：routinesTickIntervalMs —— ROUTINES_TICK_INTERVAL_MS 可配（默认 60s，<1s 回退默认）；
//   3) 执行一轮全量 tick：runRoutinesTick —— 直连 tickRoutines({all:true})，不经 HTTP；
//   4) 同一轮内附跑晨间预生成（任务卡⑥）：runTckPregenerateTick —— TCK_CARD+TCK_PREGEN 双门控、
//      07:30 窗口、dayKey 幂等、失败不阻塞，全部在 server/tck/pregenerate.mjs 内实现，这里只接线
//      （预生成结果挂 run.pregen Promise，部署入口同步读 run.result 不受影响）。
// 幂等不在这里实现、由服务/存储层保证：claimDue 在文件锁内二次校验到点并一次性推进
// lastRunAt/nextRunAt（同一到点只认领一次；进程重启后重跑命中已推进的状态）；任务动作的 id 由
// routineTaskIdOf 确定性派生（同例程同天同参数 → 同 id，INSERT OR IGNORE 合并，不重复建任务）。
import { tickRoutines } from './service.js';
import { listActors } from '../pushGuardian.js';
import { runTckPregenerateTick } from '../../tck/pregenerate.mjs';
import { beatLoop } from '../loopHeartbeat.js';
import { runJobSync } from '../kernel/scheduler.js'; // 调度内核：例程 tick 是 ops.routines 作业（只管开关/审计）

// 调度开关（部署入口据此决定是否起轮询）：MANAGE_BYPASS 或 ROUTINES_TICK=1。
// 默认关闭——定时写盘是显式启用的运营能力，不在默认部署里静默运行（同 briefJobs 口径）。
export function routinesTickEnabled(env = process.env) {
  return env.MANAGE_BYPASS === '1' || env.ROUTINES_TICK === '1';
}

export const DEFAULT_ROUTINES_TICK_INTERVAL_MS = 60 * 1000;

// 轮询周期（毫秒）：ROUTINES_TICK_INTERVAL_MS 可配；非法或 <1s 回退默认 60s（防误配成忙循环）。
export function routinesTickIntervalMs(env = process.env) {
  const raw = Number(env && env.ROUTINES_TICK_INTERVAL_MS);
  return Number.isFinite(raw) && raw >= 1000 ? raw : DEFAULT_ROUTINES_TICK_INTERVAL_MS;
}

// 执行一轮全量 tick：tick 可注入（测试用假实现），缺省直连真实 tickRoutines。
// 异常一律收敛为 {ok:false,error} 不抛出——一次失败不能打死整条轮询（同 briefTick 口径）。
// 任务卡⑥：同一轮内附跑晨间预生成（pregenerate 可注入），结果挂 run.pregen（Promise）。
// 预生成失败只记在 pregen 上、不反向影响例程 tick 结果；actor 清单与 briefTick 同源（pushGuardian.listActors）。
function runRoutinesTickCore({ now = Date.now(), tick = tickRoutines, pregenerate = runTckPregenerateTick, env = process.env } = {}) {
  let run;
  try {
    run = { ok: true, result: tick({ all: true, now }) };
  } catch (error) {
    run = { ok: false, error: (error && error.message) || String(error) };
  }
  let pregen;
  try {
    pregen = Promise.resolve(pregenerate({ now, env, actors: listActors(env) }));
  } catch (error) {
    pregen = Promise.resolve({ ok: false, skipped: 'error', error: (error && error.message) || String(error) });
  }
  pregen = pregen.catch((error) => ({ ok: false, skipped: 'error', error: (error && error.message) || String(error) }));
  return { ...run, pregen };
}

// L1 回路心跳（cc 2026-12-06）：定时器每轮都打点（含窗口外跳过），连败可见。
export function runRoutinesTick(...args) {
  let out;
  try { out = runJobSync('ops.routines', { trigger: 'timer' }, () => runRoutinesTickCore(...args)); }
  catch (error) { beatLoop('routines', { ok: false, note: String(error && error.message || error) }); throw error; }
  beatLoop('routines', { ok: !out || out.ok !== false, note: out && (out.skipped || out.error || out.kind || out.slot) ? String(out.skipped || out.error || out.kind || out.slot) : '' });
  return out;
}

