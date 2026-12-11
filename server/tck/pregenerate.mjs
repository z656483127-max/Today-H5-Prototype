// 晨间预生成（任务卡⑥，DSH 2026-12-06）：每天早晨 07:30（服务器本地时区；生产 custom server
// 已固定 TZ=Asia/Shanghai，即北京时间）自动跑一次 TCK 卡片生成，结果入卡片包存储——
// 用户打开今天页时直接读已生成的卡（GET /api/tomorrow/tck/today 的当日清单），不用等 7–15 秒。
// 调度：骑在既有例程调度器上（server/tomorrow/routines/driver.js 的 60s tick，仅 ROUTINES_TICK=1
// 或 MANAGE_BYPASS=1 时启动）——本模块不新起任何定时器、不改部署入口。
// 本模块只做四件事、不复制业务规则（与 application/briefJobs.js 同一范式）：
//   1) 双门控（纯函数）：tckPregenerateEnabled —— TCK_CARD=1 且 TCK_PREGEN=1，默认全关；
//   2) 窗口判定（纯函数）：shouldRunPregenerate —— 今天 07:30（本地）已到点即放行（due 语义：
//      进程错过窗口后仍可补跑；dayKey 幂等键保证同一天至多尝试一次）；
//   3) 复用生成主流程（同一路径，零旁路）：collectFacts（信息源采集，与 HTTP generate 路由同一采集）
//      → generateTckCards（已完成主流程：AI 选题 cardTopics → 写卡 tckCard → 闸门 → 打包 →
//      带错重写 → 模板降级路径；事实核对/闸门/审批全部走该主流程）→ 卡片包存储 save（与接口同一存储，
//      today 清单直接可见，配额 TCK_DAILY_LIMIT 同口径计次）；
//   4) 幂等与失败记录：调度状态落 tck-pregenerate.json（文件锁内认领 dayKey），同一天同 actor
//      只认领一次（成功/失败都占用当天——失败不重试，避免全天每 60s 重复打模型；用户可手动生成作为降级），
//      每次尝试都记 runs（含 sourceRuns）；失败不阻塞其它 actor 与整条 tick（不抛、计 failed）。
import fs from 'node:fs';
import path from 'node:path';
import { withFileLock } from '../tomorrow/fileLock.js';
import { persistStateAtomic } from '../../lib/atomicJson.js';
import { collectFacts } from './sources/index.mjs';
import { generateTckCards } from '../tomorrow/generate/tckCard.js';
import { runJob } from '../tomorrow/kernel/scheduler.js';
import { defaultTckBundleStore } from './feature.mjs';
import { dayKeyOf } from './store/index.mjs';
import { createProviderDispatch } from '../tomorrow/billing/providerDispatch.js';
import { runTckPregenTick } from '../tomorrow/application/tckPregen.js';
import { createLabelFacts } from './labelFacts.mjs';

export const PREGEN_SCHEDULE_VERSION = 1;
export const DEFAULT_PREGEN_HOUR = 7;
export const DEFAULT_PREGEN_MINUTE = 30;
// 模型标签口（任务卡十四）：生产委托路径默认注入应用层的 labelFacts 工厂
// （LABEL_PRODUCER_ENABLED 默认关 → 零模型调用，规则标签路径不变）。导出供测试断言同一接线。
export const defaultPregenerateLabelFacts = (env = process.env) => createLabelFacts({ env });
// runs 日志滚动上限（每 actor 每天一条；超限丢最旧，防多年运行后 JSON 膨胀）。
export const MAX_PREGEN_RUNS = 300;

const fail = (code, message) => ({ ok: false, code, message });
const validActor = (value) =>
  typeof value === 'string' && !!value.trim() && value.length <= 200 && !value.includes('\u0000');
const iso = (ms) => new Date(ms).toISOString();

// 双门控：TCK_CARD（总开关，与三接口共用）+ TCK_PREGEN（晨间预生成），默认全关。
export function tckPregenerateEnabled(env = process.env) {
  return env.TCK_CARD === '1' && env.TCK_PREGEN === '1';
}

// 调度状态文件：默认与其它 owner store 同目录（STORE_DATA_DIR）；测试用 env 隔离。
export function tckPregenerateSchedulePath(env = process.env) {
  return path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'tck-pregenerate.json');
}

// 今天（本地日）预生成时刻的 epoch ms（默认 07:30）；now 非法 → NaN。
export function pregenerateDueAtOf(now, { hour = DEFAULT_PREGEN_HOUR, minute = DEFAULT_PREGEN_MINUTE } = {}) {
  const date = new Date(now);
  if (!Number.isFinite(date.getTime())) return NaN;
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour, minute, 0, 0).getTime();
}

// 窗口判定（due 语义）：今天 07:30（本地）已到点 → true。60s tick 反复调用，由 dayKey 幂等键去重。
export function shouldRunPregenerate(now = Date.now(), { hour = DEFAULT_PREGEN_HOUR, minute = DEFAULT_PREGEN_MINUTE } = {}) {
  const nowMs = Number(now);
  const due = pregenerateDueAtOf(now, { hour, minute });
  return Number.isFinite(nowMs) && Number.isFinite(due) && nowMs >= due;
}

function readSchedule(filePath) {
  try {
    const state = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (state?.version !== PREGEN_SCHEDULE_VERSION) throw new Error('version');
    if (!state.lastRunDay || typeof state.lastRunDay !== 'object' || Array.isArray(state.lastRunDay)) throw new Error('lastRunDay');
    if (!Array.isArray(state.runs)) throw new Error('runs');
    return { ok: true, state };
  } catch (error) {
    if (error.code === 'ENOENT') {
      return { ok: true, state: { version: PREGEN_SCHEDULE_VERSION, lastRunDay: {}, runs: [] } };
    }
    return fail('tck_pregenerate.storage_error', '预生成调度状态不可读或已损坏');
  }
}

// 默认生成器 = 已完成主流程（导出供测试/审计断言"复用同一路径"）。
export const defaultGenerate = generateTckCards;

/**
 * 为一名 actor 跑一次晨间预生成：
 *   {ok:false, code, message}                           —— actor/now 非法、调度状态不可用（基础设施失败）
 *   {ok:true, duplicate:true, dayKey, previous}          —— 今天已跑过（幂等命中，不再采集/生成）
 *   {ok:true, duplicate:false, dayKey, outcome:'ok'}     —— ≥1 张卡已入卡片包存储（hashes 留痕）
 *   {ok:true, duplicate:false, dayKey, outcome:'no_card'}—— 生成成功但本轮无卡（无素材/选题为空，不算失败）
 *   {ok:true, duplicate:false, dayKey, outcome:'failed'} —— 生成或保存失败（error + sourceRuns 已记 runs）
 * deps 可注入（测试用假实现，不发真实模型请求）：collect / generate / store（工厂）/ dispatchFor / idFor / schedulePath。
 */
export async function pregenerateForActor(actor, { now = Date.now(), env = process.env, deps = {} } = {}) {
  if (!validActor(actor)) return fail('tck_pregenerate.invalid_actor', '需要有效账号');
  const nowMs = Number(now);
  if (!Number.isFinite(nowMs) || !Number.isFinite(new Date(nowMs).getTime())) {
    return fail('tck_pregenerate.invalid_input', 'now 必须是有效毫秒时间戳');
  }
  const dayKey = dayKeyOf(nowMs);
  const filePath = typeof deps.schedulePath === 'function' ? deps.schedulePath(env) : tckPregenerateSchedulePath(env);

  // ① 认领：文件锁内二次校验当天是否已跑（同一天同 actor 至多尝试一次——成功/失败都占用当天）。
  let claimed;
  try {
    claimed = withFileLock(filePath, () => {
      const current = readSchedule(filePath);
      if (!current.ok) return current;
      const state = current.state;
      if (state.lastRunDay[actor] === dayKey) {
        const previous = state.runs.find((run) => run.actor === actor && run.dayKey === dayKey) || null;
        return { ok: true, duplicate: true, dayKey, previous };
      }
      const pending = { actor, dayKey, at: iso(nowMs), ok: null, pending: true, outcome: 'pending', sourceRuns: [] };
      const written = persistStateAtomic(filePath, {
        version: PREGEN_SCHEDULE_VERSION,
        lastRunDay: { ...state.lastRunDay, [actor]: dayKey },
        runs: [...state.runs, pending].slice(-MAX_PREGEN_RUNS),
      });
      return written.ok
        ? { ok: true, duplicate: false, dayKey }
        : fail('tck_pregenerate.storage_error', '预生成调度状态写入失败');
    }, { waitMs: 2000 });
  } catch (error) {
    claimed = fail(
      error && error.code === 'EEXIST' ? 'tck_pregenerate.busy' : 'tck_pregenerate.storage_error',
      error && error.code === 'EEXIST'
        ? '预生成调度状态正忙，请稍后重试'
        : '预生成调度状态不可用：' + String((error && error.message) || error).slice(0, 200),
    );
  }
  if (!claimed.ok) return claimed;
  if (claimed.duplicate) return { ok: true, duplicate: true, dayKey, previous: claimed.previous };

  // ② 采集 + 生成 + 入卡片包存储（复用 HTTP generate 路由同一路径；模型调用可能 20–60s，不在锁内）。
  const collect = deps.collect || collectFacts;
  const generate = deps.generate || defaultGenerate;
  let collected;
  try {
    collected = await collect({ actor, now: new Date(nowMs), env });
  } catch (error) {
    collected = {
      facts: [],
      sourceRuns: [{ name: 'collect', ok: false, count: 0, error: String((error && error.message) || error).slice(0, 500), ms: 0 }],
    };
  }
  const facts = Array.isArray(collected && collected.facts) ? collected.facts : [];
  const sourceRuns = Array.isArray(collected && collected.sourceRuns) ? collected.sourceRuns : [];
  const dispatchFor = deps.dispatchFor || ((phase) => createProviderDispatch({
    actor,
    requestId: 'tck-pregenerate:' + dayKey + ':' + actor + ':' + phase,
    dimension: 'chat_runs',
    units: 1,
    env,
  }));
  const idFor = deps.idFor || ((topic, index) => 'card.' + dayKey + '.' + index);
  let generated;
  try {
    // 调度内核（AGENT-ROLES §6.3）：例程里的晨间预生成同样是 content.cards 作业（与 application/tckPregen 同车道：同人不并发生成）
    generated = await runJob('content.cards', { actor, key: 'routine:' + dayKey, trigger: 'pregen.routine', env, timeoutMs: 5 * 60e3 },
      () => generate({ facts, feedItems: [], nowText: iso(nowMs), dispatchFor, idFor }));
  } catch (error) {
    generated = { ok: false, stage: 'generate', errors: [String((error && error.message) || error).slice(0, 300)] };
  }

  // ③ 归类结果：生成失败 / 无卡 / 逐卡入存储。
  const errors = [];
  const goodCards = [];
  if (!generated || generated.ok === false) {
    errors.push(String((generated && Array.isArray(generated.errors) && generated.errors.join('；')) || (generated && (generated.message || generated.code)) || '生成主流程失败'));
  } else {
    for (const card of Array.isArray(generated.cards) ? generated.cards : []) {
      if (card && card.ok === true) goodCards.push(card);
      else errors.push('card:' + String((card && Array.isArray(card.errors) && card.errors.join('；')) || (card && card.topic && card.topic.title) || 'failed'));
    }
  }
  let outcome;
  let errorText = null;
  const hashes = [];
  const saveErrors = [];
  if (!generated || generated.ok === false) {
    outcome = 'failed';
    errorText = errors.join('；') || '生成主流程失败';
  } else if (goodCards.length === 0) {
    outcome = errors.length ? 'failed' : 'no_card';
    errorText = errors.length ? errors.join('；') : null;
  } else {
    const store = typeof deps.store === 'function' ? deps.store() : defaultTckBundleStore(env);
    let savedCount = 0;
    for (const card of goodCards) {
      try {
        const saved = store.save({
          hash: card.hash,
          zip: card.zip,
          ownerId: actor,
          cardId: (card.manifest && card.manifest.id) || null,
          title: (card.manifest && card.manifest.name) || null,
        });
        if (saved && saved.ok) {
          savedCount += 1;
          hashes.push(card.hash);
        } else {
          saveErrors.push(String((saved && (saved.message || saved.code)) || '卡片包存储不可用'));
        }
      } catch (error) {
        saveErrors.push(String((error && error.message) || error).slice(0, 200));
      }
    }
    if (savedCount > 0) {
      outcome = 'ok';
      errorText = saveErrors.length ? saveErrors.join('；') : null;
    } else {
      outcome = 'failed';
      errorText = saveErrors.join('；') || '卡片包全部保存失败';
    }
  }

  // ④ 记录本次尝试结果（含 sourceRuns；替换认领时落盘的 pending 占位）。
  let recorded = true;
  try {
    withFileLock(filePath, () => {
      const current = readSchedule(filePath);
      if (!current.ok) {
        recorded = false;
        return;
      }
      const state = current.state;
      const index = state.runs.findIndex((run) => run.actor === actor && run.dayKey === dayKey && run.pending === true);
      const entry = {
        actor,
        dayKey,
        at: iso(nowMs),
        ok: outcome === 'ok' || outcome === 'no_card',
        outcome,
        hashes,
        sourceRuns,
        ...(errorText ? { error: errorText } : {}),
      };
      const runs = index === -1 ? [...state.runs, entry] : state.runs.map((run, at) => (at === index ? entry : run));
      const written = persistStateAtomic(filePath, {
        version: PREGEN_SCHEDULE_VERSION,
        lastRunDay: state.lastRunDay,
        runs: runs.slice(-MAX_PREGEN_RUNS),
      });
      recorded = !!(written && written.ok);
    }, { waitMs: 2000 });
  } catch {
    recorded = false;
  }

  return {
    ok: true,
    duplicate: false,
    dayKey,
    outcome,
    hashes,
    sourceRuns,
    recorded,
    ...(errorText ? { error: errorText } : {}),
    ...(saveErrors.length && outcome === 'ok' ? { saveErrors } : {}),
  };
}

/**
 * 轮询入口：双门控 → 窗口 → 逐 actor 生成（actor 列表由调用方提供，与 briefJobs 同口径）。
 * 任何单 actor 失败都不抛、不阻塞其它 actor；返回聚合计数供部署入口日志。
 * 门控/窗口关时直接 skipped（不读不写）。
 */
export async function runTckPregenerateTick({ now = Date.now(), env = process.env, actors = [], deps = {} } = {}) {
  if (!tckPregenerateEnabled(env)) return { ok: true, skipped: 'disabled', results: [] };
  // 生产路径（未注入任何 deps）统一委托应用层 runTckPregenTick（cc 2026-12-06 合流）：
  //   - 只保留一套预生成——部署入口轮询（server.js / server-3803.js）与例程 tick 附跑都落到同一实现，
  //     按 owner+业务日+批次（早/晚）幂等，两路同时开也不会重复生成；
  //   - 走 generateTodayTckCards 全流程：分类/禁忌（含同义词）/反馈与疲劳/置顶/批次/每日上限/同人互斥/简报暂停，
  //     卡片 meta 带 trigger:'pregen'（未看过的预生成卡不计入"已展示"）；
  //   - 对象为近 3 天活跃 owner（actors 参数在此路径不用），窗口为业务时区早/晚整点。
  // 注入 deps 时保持原有 07:30 单次语义（本模块单测覆盖）。
  if (!deps.collect && !deps.generate && !deps.store && !deps.schedulePath) {
    const r = await runTckPregenTick({
      store: defaultTckBundleStore(env),
      collectFacts,
      env,
      now,
      // 模型标签口（任务卡十四）：测试可注入 deps.labelFacts 覆盖；生产默认走 labelProducer 胶水（开关默认关）。
      labelFacts: typeof deps.labelFacts === 'function' ? deps.labelFacts : defaultPregenerateLabelFacts(env),
    });
    return { ...r, delegated: 'application/tckPregen' };
  }
  if (!shouldRunPregenerate(now)) return { ok: true, skipped: 'out_of_window', results: [] };
  const list = (Array.isArray(actors) ? actors : []).filter((actor) => typeof actor === 'string' && actor.trim());
  const results = [];
  for (const actor of list) {
    try {
      results.push(await pregenerateForActor(actor, { now, env, deps }));
    } catch (error) {
      results.push(fail('tck_pregenerate.failed', '预生成执行失败：' + String((error && error.message) || error).slice(0, 300)));
    }
  }
  return {
    ok: true,
    dayKey: dayKeyOf(now),
    generated: results.filter((row) => row.ok && row.duplicate === false && row.outcome === 'ok').length,
    duplicates: results.filter((row) => row.ok && row.duplicate === true).length,
    noCard: results.filter((row) => row.ok && row.duplicate === false && row.outcome === 'no_card').length,
    failed: results.filter((row) => row.ok === false || (row.ok === true && row.duplicate === false && row.outcome === 'failed')).length,
    results,
  };
}
