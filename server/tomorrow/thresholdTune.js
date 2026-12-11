// G1 天级调阈（2026-12-11）【L3 回路】：每天一次按反馈（打扰预算 / 口味 / 时机）更新各用户阈值快照。
// 默认影子：只算、只落快照（shadow=1），不改任何现有行为；TOMORROW_THRESHOLD_APPLY=1 时快照 applied=1，
// 由 server/tomorrow/thresholds.js 的 appliedBudgetFor 读口交给 interruptBudgetFor（推送上限/每批卡张数）。
// 开关 TOMORROW_THRESHOLD_TUNE 默认关（登记 docs/env-registry.json）；窗口 TOMORROW_THRESHOLD_TUNE_HOUR 默认 4 点起 5 小时。
import { store } from '../store/index.js';
import { thresholdSnapshotId } from '../store/loopArtifacts.js';
import { interruptBudgetFor } from './readModels/pushInputs.js';
import { createTimingFeedbackStore } from './timingFeedbackStore.js';
import { timingProfileOf } from './timingProfile.js';
import { defaultTckBundleStore } from '../tck/feature.mjs';
import { beatLoop } from './loopHeartbeat.js';
import { createRunLedger, traceEmit } from './runtime/runLedger.js';
import {
  deriveThresholds, thresholdApplyEnabled, thresholdDayKey, thresholdTuneEnabled, thresholdWindowOpen,
} from './thresholds.js';

export { thresholdTuneEnabled };

const MAX_ACTORS = 500;

function traceLoopStep({ ok, code = null, ms = 0, units = 0, runId, actor = 'system' }) {
  try {
    const ledger = createRunLedger();
    traceEmit({ actor, runId, surface: 'loop', ledger })('capability.invoked', { name: 'loop.threshold_tune', ok, code, ms, units, costYuan: 0 });
  } catch { /* 运行账不可写不影响回路本身 */ }
}

/**
 * 跑一次调阈（窗口外/已完成当天直接 skipped，不打点，避免每分钟刷心跳）。
 * 每天每人一条快照；进程重启后按库里的 (actor, day) 去重，同一天不重复算、不重复写。
 */
export async function runThresholdTune({ now = Date.now(), env = process.env, storeImpl = store, deps = {} } = {}) {
  if (!thresholdTuneEnabled(env)) return { ok: true, skipped: 'disabled' };
  if (!thresholdWindowOpen(now, env)) return { ok: true, skipped: 'out_of_window' };
  const started = Date.now();
  const day = thresholdDayKey(now);
  const runId = 'loop:threshold:' + day;
  const budgetOf = deps.interruptBudgetFor || interruptBudgetFor;
  const timingItemsOf = deps.timingItems || ((actor) => {
    try { return createTimingFeedbackStore().list(actor) || []; } catch { return []; }
  });
  const tasteOf = deps.tasteProfile || ((actor) => {
    try { return defaultTckBundleStore(env).tasteProfile({ ownerId: actor, days: 30 }); } catch { return { ok: false }; }
  });

  let actors = [];
  try {
    actors = storeImpl.loopArtifacts.eventActors({ limit: MAX_ACTORS });
    const existing = storeImpl.loopArtifacts.thresholdSnapshots(day, { limit: 1000 });
    const covered = new Set((existing || []).map((row) => row.actor));
    const pending = actors.filter((actor) => !covered.has(actor));
    if (!pending.length && actors.length) return { ok: true, skipped: 'done', day, actors: actors.length };
    const applied = thresholdApplyEnabled(env);
    const createdAt = new Date(now).toISOString();
    let inserted = 0, failed = 0;
    for (const actor of pending) {
      try {
        const budget = budgetOf(actor, { now, interruptedToday: 0, apply: false }) || {};
        const timing = timingProfileOf(timingItemsOf(actor), { now });
        const tasteResult = tasteOf(actor);
        const taste = tasteResult && tasteResult.ok ? { kinds: tasteResult.kinds, shapes: tasteResult.shapes } : null;
        const thresholds = deriveThresholds({ budget, taste, timing });
        const row = {
          snapshotId: thresholdSnapshotId(actor, day),
          actor,
          day,
          shadow: !applied,
          applied,
          thresholds,
          signals: {
            budget: { level: budget.level || null, score: Number(budget.score) || 0, why: Array.isArray(budget.why) ? budget.why.slice(0, 8) : [] },
            timing: { n: Number(timing && timing.n) || 0, avoid: (timing && timing.avoid) || [], leadShift: (timing && timing.leadShift) || null },
            taste: taste ? { kinds: taste.kinds ? taste.kinds.length : 0, shapes: taste.shapes ? taste.shapes.length : 0 } : null,
          },
          createdAt,
          appliedAt: applied ? createdAt : null,
          runId,
        };
        const written = storeImpl.loopArtifacts.insertThresholdSnapshot(row);
        if (written && written.inserted) inserted += 1;
      } catch {
        failed += 1;
      }
    }
    const ms = Date.now() - started;
    const ok = failed === 0;
    beatLoop('threshold_tune', { ok, note: 'day=' + day + ' actors=' + actors.length + ' new=' + inserted + ' shadow=' + String(!applied), now, env });
    traceLoopStep({ ok, code: ok ? null : 'partial_failure', ms, units: inserted, runId });
    return { ok, day, actors: actors.length, inserted, failed, shadow: !applied, applied, ms };
  } catch (error) {
    const ms = Date.now() - started;
    const message = String((error && error.message) || error).slice(0, 160);
    beatLoop('threshold_tune', { ok: false, note: message, now, env });
    traceLoopStep({ ok: false, code: 'storage_error', ms, runId });
    return { ok: false, code: 'threshold_tune.storage_error', message, ms };
  }
}
