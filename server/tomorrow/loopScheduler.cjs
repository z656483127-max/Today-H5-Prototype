// G1 四时间尺度回路节拍器（2026-12-11）【infrastructure】：部署入口只调用一次，内部只有一个 setInterval。
// 目标：把原先散在 server.js / server-3803.js 的 7 条定时回路收进一张「到期表」，由同一个节拍按各自周期派发；
// 原有回路的行为（开关门控、周期、首轮时机、日志文本、幂等口径）逐条保持不变。
//
// 四个尺度：
//   秒级/分钟级判断 —— push_guardian（推送守护，5 分钟 tick）
//   分钟级打捆     —— bundle_loop（TOMORROW_BUNDLE_LOOP，默认关；只写建议不推送）
//   天级调阈       —— threshold_tune（TOMORROW_THRESHOLD_TUNE，默认关；影子，APPLY 打开才生效）
//   夜间重建       —— nightly_rebuild（3~9 点补跑，台账今天已成功不重复）
// 另含 brief_jobs / tck_pregen / routines / task_reaper / 回路看门 / 管理队列恢复。
//
// 说明：本文件是 CJS（被两个 CJS 部署入口 require）；ESM 业务模块在 init/run 里动态 import，
// 与原来的启动时序一致（routines/task_reaper 仍是「加载完成后再起轮询」）。
const loopWatch = require('./loopWatch.cjs');
const { publishSchedulerState, clearSchedulerState } = require('./loopSchedulerState.cjs');

const TICK_MS = 1000;
const DEFAULT_GUARDIAN_MS = 5 * 60 * 1000;
const LOOP_WATCH_MS = 10 * 60 * 1000;

function envInt(env, key, fallback, min) {
  const raw = Number(env && env[key]);
  return Number.isFinite(raw) && raw >= min ? Math.floor(raw) : fallback;
}

function errorText(error) {
  return String((error && error.message) || error).slice(0, 200);
}

/**
 * 创建节拍器（不自动启动；部署入口用 startLoopScheduler）。
 * options: { env, host, port, now, log, fetchImpl, timers, deps }
 *   deps 可注入 briefJobs/pushGuardian/routinesDriver/taskReaper/tckPregen/tckFeature/tckSources/bundleLoop/thresholdTune，
 *   仅测试用；生产走动态 import。
 */
function createLoopScheduler(options = {}) {
  const env = options.env || process.env;
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const log = options.log || console;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const timers = options.timers || { setInterval, clearInterval };
  const deps = options.deps || {};
  const host = options.host || '127.0.0.1';
  const port = Number(options.port || env.PORT || 3701);
  const target = (pathname) => `http://${host}:${port}${pathname}`;

  const entries = [];
  let started = false;
  let stopped = false;
  let startedAt = null;
  let handle = null;
  let readyPromise = null;
  let nightlyLastRunDay = '';
  const loopAlertAt = new Map();

  const load = (specifier, depKey) => (deps[depKey] ? Promise.resolve(deps[depKey]) : import(specifier));
  let voiceInFlight = false; // 二总融合 M4：到点提醒主控同时只跑一批

  function definitions() {
    const guardianMs = () => envInt(env, 'GUARDIAN_INTERVAL_MS', DEFAULT_GUARDIAN_MS, 1000);
    const guardianConfigured = env.GUARDIAN_TOKEN ? '已配' : '未配（tick 端点不校验，仅本机可达）';
    return [
      {
        name: 'manage_recover',
        gate: () => env.MANAGE_BYPASS === '1' && !!env.GUARDIAN_TOKEN,
        firstDelayMs: 1000,
        everyMs: 60000,
        busy: 'skip',
        enabledLog: () => log.log('[manage] 队列恢复轮询已启用（首轮 1s / 周期 60s）'),
        run: () => fetchImpl(target('/api/tomorrow/manage/recover'), {
          method: 'POST',
          headers: { 'x-guardian-token': env.GUARDIAN_TOKEN },
          signal: AbortSignal.timeout(30_000), // 端点挂起不再叠悬挂 Promise
        }).then((res) => {
          if (!res.ok) log.warn('[manage] recovery poll HTTP', res.status);
        }).catch((error) => log.error('[manage] recovery failed:', error.message)),
      },
      {
        name: 'push_guardian',
        everyMs: guardianMs,
        firstDelayMs: guardianMs,
        busy: 'skip',
        enabledLog: () => log.log(`> 推送守护：每 ${Math.round(guardianMs() / 1000)}s tick（GUARDIAN_TOKEN ${guardianConfigured}）`),
        run: () => fetchImpl(target('/api/tomorrow/push/tick'), {
          method: 'POST',
          headers: { 'x-guardian-token': env.GUARDIAN_TOKEN || '' },
          signal: AbortSignal.timeout(30_000),
        }).catch(() => { /* tick 失败静默，下轮再试 */ }),
      },
      {
        name: 'nightly_rebuild',
        firstDelayMs: 0,
        everyMs: 60000,
        busy: 'skip',
        run: async ({ at }) => {
          if (!loopWatch.nightlyDue({ now: at, lastAttemptDay: nightlyLastRunDay, env })) return;
          const dayKey = loopWatch.dayKeyOf(at);
          try {
            const res = await fetchImpl(target('/api/tomorrow/nightly/run'), {
              method: 'POST',
              headers: { 'x-guardian-token': env.GUARDIAN_TOKEN || '' },
              signal: AbortSignal.timeout(60_000), // 夜间重建可能较慢，给 60s
            });
            // 请求已到达（无论状态码）：今天不再重发，避免 404/403 每分钟刷一次。
            nightlyLastRunDay = dayKey;
            if (res.status === 404) {
              log.log('[guardian] 夜间重建执行跳过：/api/tomorrow/nightly/run 端点不存在');
              return;
            }
            let detail = `HTTP ${res.status}`;
            try {
              const payload = await res.json();
              if (payload && typeof payload.actors === 'number') {
                const wrote = Array.isArray(payload.results)
                  ? payload.results.filter((row) => row && row.ok && row.summary && row.summary.builtCount > 0).length
                  : 0;
                detail += `（actors=${payload.actors}，本轮写产物 actor=${wrote}）`;
              }
            } catch { /* 响应体非 JSON 时仅记录状态码 */ }
            log.log(`[guardian] 夜间重建执行：${detail}`);
          } catch (error) {
            // 与本进程自身端点的连接失败（典型：启动首轮早于 listen）不记「今天已发起」，下一分钟补跑。
            log.log(`[guardian] 夜间重建执行失败：${errorText(error)}`);
          }
        },
      },
      {
        name: 'loop_watch',
        firstDelayMs: LOOP_WATCH_MS,
        everyMs: LOOP_WATCH_MS,
        run: () => {
          try {
            for (const bad of loopWatch.staleLoops({ env })) {
              const last = loopAlertAt.get(bad.name) || 0;
              if (Date.now() - last < 6 * 60 * 60 * 1000) continue;
              loopAlertAt.set(bad.name, Date.now());
              log.error(`[loop-watch] ${loopWatch.alertLine(bad)}`);
              loopWatch.reportLoopAlert(bad, { env }).catch(() => { /* 告警落盘/推送失败不影响看门 */ });
            }
          } catch { /* 看门本身失败不影响服务 */ }
        },
      },
      {
        name: 'brief_jobs',
        gate: () => env.BRIEF_JOBS !== '0' || env.MANAGE_BYPASS === '1',
        firstDelayMs: 0,
        everyMs: 60000,
        enabledLog: () => log.log('[guardian] 早晚简报调度已启用（默认开，BRIEF_JOBS=0 关闭 / MANAGE_BYPASS=1 兼容；窗口 08:00/21:00，store lastRunDay 幂等）'),
        run: async ({ at }) => {
          const [briefJobs, guardian] = await Promise.all([
            load('./application/briefJobs.js', 'briefJobs'),
            load('./pushGuardian.js', 'pushGuardian').catch(() => null),
          ]);
          let actors = [];
          try { actors = guardian && typeof guardian.listActors === 'function' ? guardian.listActors(env) : []; } catch { actors = []; }
          const tick = briefJobs.runBriefJobsTick({ now: at, env, actors });
          if (tick.skipped === 'out_of_window') return;
          log.log(`[guardian] 早晚简报（${tick.kind}）：actors=${actors.length} 新生成=${tick.generated} 幂等=${tick.duplicates} 跳过=${tick.skipped} 失败=${tick.failed}`);
        },
        onError: (error) => log.log(`[guardian] 早晚简报调度失败：${errorText(error)}`),
      },
      {
        name: 'tck_pregen',
        gate: () => env.TCK_CARD === '1' && env.TCK_PREGEN === '1',
        firstDelayMs: 0,
        everyMs: 60000,
        busy: 'skip',
        enabledLog: () => log.log('[guardian] TCK 今日卡预生成已启用（TCK_PREGEN；窗口 07:00/17:00 业务时区，运行留痕幂等）'),
        run: async () => {
          const [pregen, feature, sources] = await Promise.all([
            load('./application/tckPregen.js', 'tckPregen'),
            load('../tck/feature.mjs', 'tckFeature'),
            load('../tck/sources/index.mjs', 'tckSources'),
          ]);
          const tick = await pregen.runTckPregenTick({ store: feature.defaultTckBundleStore(), collectFacts: sources.collectFacts });
          if (tick.results.length) log.log(`[guardian] TCK 预生成（${tick.slot}）：${JSON.stringify(tick.results)}`);
        },
        onError: (error) => log.log(`[guardian] TCK 预生成失败：${errorText(error)}`),
      },
      {
        name: 'routines',
        gate: () => env.MANAGE_BYPASS === '1' || env.ROUTINES_TICK === '1',
        firstDelayMs: 0,
        init: async () => {
          const driver = await load('./routines/driver.js', 'routinesDriver');
          const routinesIntervalMs = driver.routinesTickIntervalMs(env);
          return {
            everyMs: routinesIntervalMs,
            enabledLog: () => log.log(`[guardian] 例程驱动已启用（MANAGE_BYPASS/ROUTINES_TICK；周期 ${Math.round(routinesIntervalMs / 1000)}s；claimDue 锁内幂等 + routineTaskIdOf 确定性 id）`),
            run: ({ at }) => {
              const run = driver.runRoutinesTick({ now: at });
              if (!run.ok) {
                log.log(`[guardian] 例程驱动调度失败：${run.error}`);
                return;
              }
              const totals = run.result && run.result.body && run.result.body.totals;
              if (!totals) return;
              log.log(`[guardian] 例程驱动：owners=${totals.owners} 认领=${totals.claimed} 执行=${totals.executed} 失败=${totals.failed}`);
            },
          };
        },
        loadErrorLog: (error) => log.log(`[guardian] 例程驱动加载失败：${errorText(error)}`),
      },
      {
        // 2026-12-14 第二轮 P0-3：到点投递记录（event.reminders / routine lastRun → work-notifications.json 去重记一次）。
        // 与例程 tick 同门控（MANAGE_BYPASS / ROUTINES_TICK），另可 TOMORROW_WORK_DELIVERY_TICK=1 单独开；默认每 5s 扫一遍（秒级提醒）。
        name: 'work_delivery',
        gate: () => env.MANAGE_BYPASS === '1' || env.ROUTINES_TICK === '1' || env.TOMORROW_WORK_DELIVERY_TICK === '1',
        firstDelayMs: 2000,
        init: async () => {
          const mod = await load('./application/workDelivery.js', 'workDelivery');
          const everyMs = Number(env.TOMORROW_WORK_DELIVERY_INTERVAL_MS) >= 1000 ? Math.floor(Number(env.TOMORROW_WORK_DELIVERY_INTERVAL_MS)) : 5000;
          return {
            everyMs,
            enabledLog: () => log.log(`[guardian] 工作域到点投递已启用（MANAGE_BYPASS/ROUTINES_TICK/TOMORROW_WORK_DELIVERY_TICK；周期 ${Math.round(everyMs / 1000)}s；去重键 owner|kind|refId|fireAt）`),
            run: async ({ at }) => {
              const r = await mod.runWorkDeliveryTick({ now: at, env });
              if (r.added > 0 || r.errors > 0) log.log(`[guardian] 工作域到点投递：owners=${r.owners} 新增=${r.added} 已存在=${r.skipped} 失败=${r.errors}`);
              // 二总融合 M4（TOMORROW_REMINDER_VOICE=1，默认关）：刚到点的提醒交主控看一眼、补一句。
              // 不阻塞投递 tick（后台跑，同时只跑一批）；推送对还没问完的最多等 VOICE_HOLD_MS，之后照模板发。
              if (env.TOMORROW_REMINDER_VOICE === '1' && !voiceInFlight) {
                voiceInFlight = true;
                load('./application/reminderVoice.js', 'reminderVoice')
                  .then((voice) => voice.voiceDueNotifications({ now: Date.now(), env }))
                  .then((v) => { if (v && v.asked > 0) log.log(`[guardian] 到点提醒主控：问=${v.asked} 补一句=${v.say} 不补=${v.pass} 模板兜底=${v.fallback} 失败=${v.errors}`); })
                  .catch((error) => log.log(`[guardian] 到点提醒主控失败：${errorText(error)}`))
                  .finally(() => { voiceInFlight = false; });
              }
              // 2026-12-15（R8.8）：到点提醒补发系统推送（同一 30s tick；consent/订阅/去重由 pushService 负责）。
              try {
                if (typeof mod.pushDueReminders === 'function') {
                  const pr = await mod.pushDueReminders({ now: at, env });
                  if (pr && pr.sent > 0) log.log(`[guardian] 到点提醒推送：尝试=${pr.attempted} 发出=${pr.sent} 跳过=${pr.skipped} 失败=${pr.errors}`);
                  if (pr && pr.sent > 0) r.reminderPushes = pr.sent;
                }
              } catch { /* 推送失败不阻断到点投递记录 */ }
              return r;
            },
          };
        },
        loadErrorLog: (error) => log.log(`[guardian] 工作域到点投递加载失败：${errorText(error)}`),
      },
      {
        name: 'task_reaper',
        gate: () => env.MANAGE_BYPASS === '1' || env.TASK_REAPER_TICK === '1',
        firstDelayMs: 0,
        init: async () => {
          const driver = await load('./taskReaper.js', 'taskReaper');
          const reaperIntervalMs = driver.reaperTickIntervalMs(env);
          return {
            everyMs: reaperIntervalMs,
            enabledLog: () => log.log(`[guardian] 任务租约回收已启用（MANAGE_BYPASS/TASK_REAPER_TICK；周期 ${Math.round(reaperIntervalMs / 1000)}s；无 actor 全表扫描）`),
            run: async ({ at }) => {
              const run = await driver.runReaperTick({ now: at }).catch((error) => ({ ok: false, error: errorText(error) }));
              if (!run.ok) {
                log.log(`[guardian] 任务租约回收调度失败：${run.error}`);
                return;
              }
              const reaped = run.result && run.result.reaped;
              if (typeof reaped === 'number' && reaped > 0) {
                log.log(`[guardian] 任务租约回收：reaped=${reaped} taskIds=${Array.isArray(run.result.taskIds) ? run.result.taskIds.length : 0}`);
              }
            },
          };
        },
        loadErrorLog: (error) => log.log(`[guardian] 任务租约回收加载失败：${errorText(error)}`),
      },
      {
        name: 'bundle_loop',
        gate: () => env.TOMORROW_BUNDLE_LOOP === '1',
        firstDelayMs: 0,
        init: async () => {
          const mod = await load('./bundleLoop.js', 'bundleLoop');
          const everyMs = mod.bundleLoopIntervalMs(env);
          return {
            everyMs,
            enabledLog: () => log.log(`[guardian] 分钟级打捆已启用（TOMORROW_BUNDLE_LOOP；周期 ${Math.round(everyMs / 1000)}s；只写建议不推送）`),
            run: ({ at }) => mod.runBundleLoop({ now: at, env }).then((result) => {
              if (!result.ok) log.log(`[guardian] 分钟级打捆失败：${result.code}`);
            }),
          };
        },
        loadErrorLog: (error) => log.log(`[guardian] 分钟级打捆加载失败：${errorText(error)}`),
      },
      {
        name: 'threshold_tune',
        gate: () => env.TOMORROW_THRESHOLD_TUNE === '1',
        firstDelayMs: 0,
        init: async () => {
          const mod = await load('./thresholdTune.js', 'thresholdTune');
          return {
            everyMs: 60000,
            enabledLog: () => log.log(`[guardian] 天级调阈已启用（TOMORROW_THRESHOLD_TUNE；影子=只算不生效，TOMORROW_THRESHOLD_APPLY=1 才生效）`),
            run: ({ at }) => mod.runThresholdTune({ now: at, env }).then((result) => {
              if (!result.ok) log.log(`[guardian] 天级调阈失败：${result.code}`);
            }),
          };
        },
        loadErrorLog: (error) => log.log(`[guardian] 天级调阈加载失败：${errorText(error)}`),
      },
      {
        // 自动记忆（2026-12-14 用户拍板，对齐 Today：自动记、可改删、不点确认）。
        // 抽取候选由后台直接走「确认入库」同一写入原语落库；禁忌(type=taboo)仍留待确认（安全闸）。
        name: 'auto_memory_sweep',
        gate: () => env.TOMORROW_EXTRACT_AUTO_APPLY === '1',
        firstDelayMs: 8000,
        init: async () => {
          const mod = await load('./application/extractAutoApply.js', 'extractAutoApply');
          return {
            everyMs: 30000,
            enabledLog: () => log.log('[auto-memory] 自动记忆清扫已启用（候选不等确认，后台直接落库；禁忌留待确认）'),
            run: () => {
              const r = mod.sweepPendingExtractions({ env });
              if (r && (r.applied || r.failed)) log.log('[auto-memory]', JSON.stringify(r));
              return r;
            },
          };
        },
        loadErrorLog: (error) => log.log(`[auto-memory] 加载失败：${errorText(error)}`),
      },
    ];
  }

  function stateSnapshot() {
    return {
      started,
      stopped,
      tickMs: TICK_MS,
      startedAt: startedAt == null ? null : new Date(startedAt).toISOString(),
      updatedAt: new Date(now()).toISOString(),
      loops: entries.map((entry) => ({
        name: entry.name,
        everyMs: entry.everyMs,
        nextDueAt: new Date(entry.nextAt).toISOString(),
        lastRunAt: entry.lastRunAt,
        runs: entry.runs,
        errors: entry.errors,
        running: !!entry.running,
        busy: entry.busy,
      })),
    };
  }

  function publish() {
    publishSchedulerState(stateSnapshot());
  }

  const enrolled = new Set();
  const activating = new Map();

  function enroll(def, impl) {
    if (enrolled.has(def.name)) return false;
    enrolled.add(def.name);
    const everyMs = Math.max(1, Number(typeof impl.everyMs === 'function' ? impl.everyMs() : impl.everyMs) || 60000);
    const firstRaw = typeof impl.firstDelayMs === 'function' ? impl.firstDelayMs() : (impl.firstDelayMs == null ? everyMs : impl.firstDelayMs);
    const firstDelayMs = Math.max(0, Number(firstRaw) || 0);
    entries.push({
      name: def.name,
      everyMs,
      busy: impl.busy === 'skip' ? 'skip' : 'allow',
      run: impl.run,
      onError: impl.onError || null,
      nextAt: now() + firstDelayMs,
      lastRunAt: null,
      runs: 0,
      errors: 0,
      running: false,
    });
    if (typeof impl.enabledLog === 'function') impl.enabledLog();
    return true;
  }

  function activate(def) {
    if (enrolled.has(def.name)) return Promise.resolve(false);
    if (activating.has(def.name)) return activating.get(def.name);
    const pending = (async () => {
      if (!def.init) return enroll(def, def);
      try {
        return enroll(def, { ...def, ...(await def.init()) });
      } catch (error) {
        if (def.loadErrorLog) def.loadErrorLog(error);
        else log.log(`[guardian] ${def.name} 加载失败：${errorText(error)}`);
        return false;
      }
    })().finally(() => activating.delete(def.name));
    activating.set(def.name, pending);
    return pending;
  }

  async function ready() {
    if (readyPromise) return readyPromise;
    readyPromise = (async () => {
      for (const def of definitions()) {
        if (typeof def.gate === 'function' && !def.gate()) continue;
        await activate(def);
      }
      publish();
    })();
    return readyPromise;
  }

  function runEntry(entry, at) {
    if (entry.busy === 'skip' && entry.running) return;
    entry.running = true;
    entry.runs += 1;
    entry.lastRunAt = new Date(at).toISOString();
    let result;
    try {
      result = entry.run({ at, env, now, fetchImpl, target, log });
    } catch (error) {
      entry.running = false;
      entry.errors += 1;
      if (entry.onError) entry.onError(error);
      else log.log(`[guardian] ${entry.name} 执行失败：${errorText(error)}`);
      return;
    }
    if (result && typeof result.then === 'function') {
      result.then(() => {}, (error) => {
        entry.errors += 1;
        if (entry.onError) entry.onError(error);
        else log.log(`[guardian] ${entry.name} 执行失败：${errorText(error)}`);
      }).finally(() => {
        entry.running = false;
        publish();
      });
    } else {
      entry.running = false;
    }
  }

  /** 按到期表派发一次（测试可直接调用；生产由唯一 setInterval 驱动）。 */
  function tickOnce(at = now()) {
    if (stopped) return;
    for (const entry of entries) {
      if (at < entry.nextAt) continue;
      entry.nextAt = at + entry.everyMs;
      runEntry(entry, at);
    }
    publish();
  }

  function start() {
    if (started) return api;
    started = true;
    startedAt = now();
    const defs = definitions();
    // 先同步登记所有「无需加载」的回路并起唯一节拍：某条 ESM 加载慢/挂住，不得拖住推送守护与夜间补跑。
    for (const def of defs) {
      if (typeof def.gate === 'function' && !def.gate()) continue;
      if (!def.init) activate(def);
    }
    tickOnce(now()); // 与原实现一致：注册后立即跑首轮（有 firstDelay 的回路不在此列）
    handle = timers.setInterval(() => tickOnce(now()), TICK_MS);
    if (handle && typeof handle.unref === 'function') handle.unref();
    publish();
    // 需要动态 import 的回路各自加载；加载完成立刻补首轮（原 routines/reaper 的启动时序）。
    for (const def of defs) {
      if (typeof def.gate === 'function' && !def.gate()) continue;
      if (!def.init) continue;
      activate(def).then((added) => { if (added && !stopped) tickOnce(now()); });
    }
    return api;
  }

  function stop() {
    stopped = true;
    if (handle) timers.clearInterval(handle);
    handle = null;
    clearSchedulerState();
  }

  const api = { start, stop, ready, tickOnce, stateSnapshot, entries: () => entries.slice() };
  return api;
}

function startLoopScheduler(options = {}) {
  const scheduler = createLoopScheduler(options);
  scheduler.start();
  return scheduler;
}

module.exports = { TICK_MS, createLoopScheduler, startLoopScheduler, envInt };
