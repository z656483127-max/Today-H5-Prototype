import { load, save, hhmm, todayKey } from './store.js';
import { generateBatch } from './cards.js';

let started = false;

// ---- H8 调度对账：纯函数（不碰文件、不读时钟，便于单测）----

/**
 * 到点且未跑过的时间槽。返回 string[]（保留 briefTimes 顺序）。
 * hhmmStr/todayKeyStr 由调用方注入（tick 内用 hhmm()/todayKey()）。
 * 去重口径与旧 dueTimes 一致：今日批次（batches date/time）或 lastRuns 键 `${todayKey}@${time}` 视为已跑。
 */
export function dueSlots({ briefTimes = [], hhmmStr, todayKeyStr, lastRuns = [], batches = [] }) {
  const runKey = (time) => `${todayKeyStr}@${time}`;
  const due = [];
  for (const time of briefTimes) {
    if (typeof time !== 'string' || !/^\d{2}:\d{2}$/.test(time)) continue;
    const done =
      batches.some((b) => b && b.date === todayKeyStr && b.time === time) ||
      lastRuns.includes(runKey(time));
    if (hhmmStr >= time && !done) due.push(time);
  }
  return due;
}

const toMin = (s) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/**
 * 对账（catch-up）：自 lastTickAt 以来、windowMs 内、尚未跑过的到点槽位，最多 cap 条（升序）。
 * - lastTickAt 为 ISO 字符串；为 null/非法/跨日时视为“很久以前”，仅受 window 约束。
 * - 只认“同日已过点”槽位：跨午夜的昨日槽位因缺少日期信息不在本函数范围（避免误判）。
 * - “未跑过”的判定依据是槽位晚于 lastTickAt（若已跑过，lastTickAt 理应推进到其后）；
 *   具体的 lastRuns/batches 去重在 tick 合并时再做（本函数签名不含运行历史）。
 */
export function reconcileMissed({ briefTimes = [], hhmmStr, lastTickAt = null, todayKeyStr, windowMs = 2 * 3600 * 1000, cap = 3 }) {
  const nowMin = toMin(hhmmStr);
  if (nowMin === null) return [];
  const windowMin = Math.max(1, Math.round(windowMs / 60000));
  let lastMin = null; // 同日 lastTickAt 的分钟数；null = 无界
  const lastMs = Date.parse(String(lastTickAt || ''));
  if (Number.isFinite(lastMs)) {
    const d = new Date(lastMs);
    if (d.toLocaleDateString('sv-SE') === todayKeyStr) lastMin = d.getHours() * 60 + d.getMinutes();
  }
  const seen = new Set();
  const out = [];
  for (const time of briefTimes) {
    if (seen.has(time)) continue;
    seen.add(time);
    const tMin = toMin(time);
    if (tMin === null || tMin > nowMin) continue; // 未到点 / 非法格式
    const agoMin = nowMin - tMin;
    if (agoMin > windowMin) continue; // 超出窗口
    if (lastMin !== null && tMin < lastMin) continue; // 早于上次 tick，不在 missed 区间
    out.push(time);
  }
  out.sort();
  return out.slice(0, Math.max(0, Math.floor(cap)));
}

/**
 * 失败退避延迟（ms）：对齐 XAgent scheduler 的 2/5/10 分钟重试延迟。
 * 序列：1 次失败→2min、2 次→5min、3 次→10min、≥4 次→10min 封顶。
 */
const BACKOFF_DELAYS_MS = [120_000, 300_000, 600_000];
export function backoffDelayMs(failures) {
  if (!Number.isFinite(failures) || failures <= 0) return 0;
  return BACKOFF_DELAYS_MS[Math.min(Math.floor(failures) - 1, BACKOFF_DELAYS_MS.length - 1)];
}

/**
 * 是否允许本次尝试：距上次尝试已满足退避间隔才试。
 * delayMs 缺省时由 failures 推导；lastAttemptAt 为 null/非法时直接放行。
 */
export function shouldAttempt({ failures = 0, now, lastAttemptAt = null, delayMs = null }) {
  const delay = Number.isFinite(delayMs) ? Math.max(0, delayMs) : backoffDelayMs(failures);
  if (delay <= 0) return true;
  const last = Date.parse(String(lastAttemptAt || ''));
  if (!Number.isFinite(last)) return true;
  return Number(now) - last >= delay;
}

// tick 内复用：槽位是否已跑（今日批次 / lastRuns 键）
function alreadyRun(store, today, time) {
  return (
    (store.batches || []).some((b) => b && b.date === today && b.time === time) ||
    (store.automation?.lastRuns || []).includes(`${today}@${time}`)
  );
}

/**
 * 一次调度检查。对外行为与旧版兼容：返回 {skipped} 或 {ran}，force=true 时只跑 manual。
 * 新增 opts.reconcile：并入 reconcileMissed 的 missed 槽位（去重后追加，按 now 与 store.automation.lastTickAt）。
 * 失败计数写入 store.automation.failures（本次任一槽位失败则 +1，全部成功则归 0）；lastAttemptAt 记录本次尝试时间。
 * 所有新字段只落在 store.automation 下，不影响其他读取方。
 */
export async function tick({ force = false, reconcile = false } = {}) {
  const store = load();
  store.automation = store.automation || { lastRuns: [], lastTickAt: null, lastError: null };
  const prevLastTickAt = store.automation.lastTickAt;
  const nowIso = new Date().toISOString();
  const hhmmStr = hhmm();
  const today = todayKey();
  store.automation.lastTickAt = nowIso;
  store.automation.lastAttemptAt = nowIso;
  // 兼容旧行为：proactive off 时除 manual 外不跑；跳过路径不落盘（与旧版一致）
  if (!force && !store.settings.proactive) return { skipped: 'proactive off' };
  const due = force
    ? ['manual']
    : dueSlots({
        briefTimes: store.settings.briefTimes || [],
        hhmmStr,
        todayKeyStr: today,
        lastRuns: store.automation.lastRuns || [],
        batches: store.batches || [],
      });
  if (!force && reconcile) {
    const missed = reconcileMissed({
      briefTimes: store.settings.briefTimes || [],
      hhmmStr,
      lastTickAt: prevLastTickAt,
      todayKeyStr: today,
    }).filter((time) => !due.includes(time) && !alreadyRun(store, today, time));
    due.push(...missed);
  }
  if (!due.length) return { skipped: 'not due' };
  const results = [];
  let failed = 0;
  for (const time of due) {
    try {
      const r = await generateBatch(store, { reason: time === 'manual' ? 'manual' : 'scheduled', force: true });
      results.push({ time, cards: r.cards.length, source: r.batch.source });
      store.automation.lastRuns = [...(store.automation.lastRuns || []), `${today}@${time}`].slice(-40);
    } catch (e) {
      failed += 1;
      store.automation.lastError = e.message;
    }
  }
  store.automation.failures = failed > 0 ? (store.automation.failures || 0) + 1 : 0;
  save(store);
  return { ran: results };
}

/**
 * 启动调度器：15s 后首检（reconcile），之后 60s 间隔循环。
 * 保持 60s interval 不清除；tick 失败后按 backoffDelayMs 用 setTimeout 单次调度退避重试，
 * 期间 interval 触发由 shouldAttempt 门禁放行（记录 lastAttemptAt），成功后 failures 归 0 恢复常规节奏。
 */
export function startScheduler() {
  if (process.env.SCHEDULER_ENABLED === '0') return;
  if (started) return;
  started = true;

  let retryTimer = null;
  const scheduleRetry = (delay) => {
    if (retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      attempt().catch(() => {});
    }, delay);
  };

  const attempt = async () => {
    const store = load();
    store.automation = store.automation || { lastRuns: [], lastTickAt: null, lastError: null };
    const failures = store.automation.failures || 0;
    const lastAttemptAt = store.automation.lastAttemptAt || null;
    const delayMs = backoffDelayMs(failures);
    if (!shouldAttempt({ failures, now: Date.now(), lastAttemptAt, delayMs })) return;
    try {
      await tick({ reconcile: true });
    } catch (e) {
      const s = load();
      s.automation = s.automation || {};
      s.automation.failures = (s.automation.failures || 0) + 1;
      s.automation.lastAttemptAt = new Date().toISOString();
      s.automation.lastError = e.message;
      save(s);
      console.error('[scheduler] tick failed:', e.message);
    }
    const f = (load().automation?.failures) || 0;
    if (f > 0) scheduleRetry(backoffDelayMs(f));
  };

  // 启动 15 秒后先跑一次检查，之后每分钟一次
  setTimeout(() => {
    attempt().catch(() => {});
  }, 15000);
  setInterval(() => {
    attempt().catch(() => {});
  }, 60_000);
  console.log('[scheduler] started (interval 60s)');
}
