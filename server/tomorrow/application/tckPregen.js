// TCK 今日卡定时预生成（应用服务 L4）：早/晚两个窗口在用户打开前把卡备好，打开今天页即见、免等 5–15 秒。
// 只编排、不复制业务规则：生成仍走 generateTodayTckCards（auto=true → 尊重简报暂停 423；每日上限 429；同人互斥 409）。
// 对象：近 3 天真正打开过今天页 / 页面触发过生成的 owner（预生成自己的留痕不算活跃）；新用户仍由页面首次打开时现生成。
// 幂等：该 owner 当天同一批（slot）已有运行留痕 → 跳过（进程重启也不重复；失败/无题同样算"跑过"，不每分钟重试烧模型）；
// 留痕写盘失败时由进程内集合降级承载。
// 逐人串行：一次只占一路模型调用；单 tick 有人数上限，余下的人下一分钟继续。
import { businessDayKey, businessTimeZone } from '../businessDay.js';
import { generateTodayTckCards, slotOf } from './tckCards.js';
import { beatLoop } from '../loopHeartbeat.js';
// 调度内核（AGENT-ROLES §6.3）：每人一次预生成是 content.cards 作业（内容车道：同人串行、全局最多 2 路，过预算闸）
import { runJob } from '../kernel/scheduler.js';

export const DEFAULT_PREGEN_HOURS = Object.freeze({ morning: 7, evening: 17 });
export const PREGEN_MAX_PER_TICK = 5;
// 进程内降级路径（owner|day|slot）：留痕写盘失败时也不在同一窗口里每分钟重跑模型
const attempted = (globalThis.__tckPregenAttempted ??= new Set());

export function tckPregenEnabled(env = process.env) {
  return env.TCK_CARD === '1' && env.TCK_PREGEN === '1';
}

function hourIn(ms, zone) {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' }).format(new Date(ms)));
}

/** 窗口：业务时区的早窗口小时（默认 7 点）或晚窗口小时（默认 17 点）内，返回对应 slot；否则 null。 */
export function pregenWindow(now = Date.now(), env = process.env) {
  const zone = businessTimeZone(env);
  const h = hourIn(now, zone);
  const num = (raw, d) => { if (raw === undefined || raw === '') return d; const n = Number(raw); return Number.isInteger(n) && n >= 0 && n <= 23 ? n : d; };
  if (h === num(env.TCK_PREGEN_MORNING_HOUR, DEFAULT_PREGEN_HOURS.morning)) return 'morning';
  if (h === num(env.TCK_PREGEN_EVENING_HOUR, DEFAULT_PREGEN_HOURS.evening)) return 'evening';
  return null;
}

const ranThisSlot = (store, owner, day, slot) => {
  const r = store.runs({ ownerId: owner });
  return r.ok && r.items.some((x) => x.slot === slot && businessDayKey(Date.parse(x.at)) === day);
};

/**
 * 一次轮询。deps：{ store, collectFacts, generate?, now?, env?, maxPerTick? }
 * @returns {Promise<{ok:true, slot:string|null, skipped?:string, results:Array<{owner,status,code?}>}>}
 */
async function runTckPregenTickCore(deps = {}) {
  const env = deps.env || process.env;
  const now = deps.now ?? Date.now();
  if (!tckPregenEnabled(env)) return { ok: true, slot: null, skipped: 'disabled', results: [] };
  const slot = pregenWindow(now, env);
  // 窗口小时与生成侧的 slot 口径必须一致（晚窗口须 ≥ EVENING_FROM_HOUR），不一致则不跑，避免产出错批
  if (!slot || slotOf(now, businessTimeZone(env)) !== slot) return { ok: true, slot: null, skipped: 'out_of_window', results: [] };
  const store = deps.store;
  // 保留期全局清扫：不再回来的人的旧卡也按 30 天出库（save 时只在有人生成时触发）
  try { store.sweepExpired?.(); } catch {}
  const active = store.activeOwners({ days: 3 });
  if (!active.ok) return { ok: true, slot, skipped: 'store_error', results: [] };
  const day = businessDayKey(now);
  const key = (o) => o + '|' + day + '|' + slot;
  if (attempted.size > 5000) attempted.clear();
  const todo = active.items.filter((o) => !attempted.has(key(o)) && !ranThisSlot(store, o, day, slot)).slice(0, deps.maxPerTick ?? PREGEN_MAX_PER_TICK);
  // 先整批占位：部署入口轮询与例程 tick 可能同进程并发进来，避免两路同时认领同一人
  for (const owner of todo) attempted.add(key(owner));
  const results = [];
  for (const owner of todo) {
    let r;
    // 每人用自己的"现在"（串行处理多人时不沿用 tick 开始时刻）；测试注入 now 时保持固定
    // labelFacts（任务卡十四）：入口注入的模型标签口原样透传给生成主流程（未注入不加键，行为不变）。
    try {
      r = await runJob('content.cards', { actor: owner, key: day + '|' + slot, trigger: 'pregen', env, timeoutMs: 5 * 60e3 },
        () => (deps.generate || generateTodayTckCards)(owner, { store, collectFacts: deps.collectFacts, auto: true, trigger: 'pregen', env, now: deps.now ?? Date.now(), ...(typeof deps.labelFacts === 'function' ? { labelFacts: deps.labelFacts } : {}) }));
      // 内核没让跑（预算闸）/ 超时 / 作业抛错：按生成失败记一条留痕（本批不再重试）
      if (!r || typeof r.status !== 'number') r = { status: r?.code === 'budget_exhausted' ? 429 : 502, body: { code: r?.code === 'budget_exhausted' ? 'tck.budget_exhausted' : 'tck.generate_failed' } };
    } catch (e) { r = { status: 502, body: { code: 'tck.generate_failed' } }; }
    // 未写留痕的结局（暂停 423 / 上限 429 / 忙 409 / 异常）补一条，保证本批不再重试
    if (!ranThisSlot(store, owner, day, slot)) { try { store.logRun({ ownerId: owner, run: { slot, pregen: true, trigger: 'pregen', status: r.status, code: r.body?.code || null } }); } catch {} }
    results.push({ owner: String(owner).slice(0, 8) + '…', status: r.status, ...(r.body?.code ? { code: r.body.code } : {}) });
  }
  return { ok: true, slot, results };
}

// L1 回路心跳（cc 2026-12-06）：定时器每轮都打点（含窗口外跳过），连败可见。
export async function runTckPregenTick(...args) {
  let out;
  try { out = await runTckPregenTickCore(...args); }
  catch (error) { beatLoop('tck_pregen', { ok: false, note: String(error && error.message || error) }); throw error; }
  beatLoop('tck_pregen', { ok: !out || out.ok !== false, note: out && (out.skipped || out.error || out.kind || out.slot) ? String(out.skipped || out.error || out.kind || out.slot) : '' });
  return out;
}

