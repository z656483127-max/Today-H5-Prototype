// G1 分钟级打捆（2026-12-11）【L3 回路】：定时把 pending 事件按 bundlePlan 落成捆建议。
// 只写建议台账，不推送、不调模型、不改事件；下一次只处理还没被任何建议覆盖的事件（pending 口径）。
// 开关 TOMORROW_BUNDLE_LOOP 默认关（登记 docs/env-registry.json）；周期 TOMORROW_BUNDLE_LOOP_INTERVAL_MS 默认 5 分钟。
import { store } from '../store/index.js';
import { loopBundleId } from '../store/loopArtifacts.js';
import { bundlePlan, BUNDLE_WINDOW_MS } from './midLoop.js';
import { beatLoop } from './loopHeartbeat.js';
import { createRunLedger, traceEmit } from './runtime/runLedger.js';

export const BUNDLE_LOOP_ENV = 'TOMORROW_BUNDLE_LOOP';
export const BUNDLE_LOOP_INTERVAL_ENV = 'TOMORROW_BUNDLE_LOOP_INTERVAL_MS';
export const DEFAULT_BUNDLE_LOOP_INTERVAL_MS = 5 * 60 * 1000;
const MIN_INTERVAL_MS = 60 * 1000;
const MAX_EVENTS_PER_ACTOR = 500;

export function bundleLoopEnabled(env = process.env) {
  return env[BUNDLE_LOOP_ENV] === '1';
}

export function bundleLoopIntervalMs(env = process.env) {
  const raw = Number(env && env[BUNDLE_LOOP_INTERVAL_ENV]);
  if (!Number.isFinite(raw) || raw < MIN_INTERVAL_MS) return DEFAULT_BUNDLE_LOOP_INTERVAL_MS;
  return Math.min(Math.floor(raw), 24 * 60 * 60 * 1000);
}

function traceLoopStep({ name, ok, code = null, ms = 0, units = 0, runId, actor = 'system' }) {
  try {
    const ledger = createRunLedger();
    traceEmit({ actor, runId, surface: 'loop', ledger })('capability.invoked', { name, ok, code, ms, units, costYuan: 0 });
  } catch { /* 运行账不可写不影响回路本身 */ }
}

/**
 * 跑一轮打捆：遍历有事件的账号 → 读 pending 事件 → bundlePlan → 落库。
 * 返回 { ok, actors, bundles, inserted, skipped, ms }；存储异常收口为 ok:false，不抛给节拍器。
 */
export async function runBundleLoop({ now = Date.now(), env = process.env, storeImpl = store, deps = {} } = {}) {
  const started = Date.now();
  const runId = 'loop:bundle:' + new Date(now).toISOString();
  const planOf = deps.bundlePlan || bundlePlan;
  try {
    const actors = storeImpl.loopArtifacts.eventActors({ limit: 500 });
    const windowStart = new Date(now - BUNDLE_WINDOW_MS).toISOString();
    const windowEnd = new Date(now).toISOString();
    const rows = [];
    let bundles = 0;
    for (const actor of actors) {
      const events = storeImpl.loopArtifacts.pendingEvents(actor, { sinceIso: windowStart, limit: MAX_EVENTS_PER_ACTOR });
      if (!Array.isArray(events) || events.length < 2) continue;
      const plan = planOf({
        events: events.map((e) => ({ event_id: e.eventId, identity_key: e.identityKey, channel: e.channel, recorded_at: e.recordedAt })),
        now,
        withEventIds: true,
      });
      for (const bundle of (plan && plan.bundles) || []) {
        const eventIds = Array.isArray(bundle.eventIds) ? bundle.eventIds : [];
        if (!eventIds.length) continue;
        bundles += 1;
        rows.push({
          bundleId: loopBundleId(actor, bundle.key, eventIds),
          actor,
          key: bundle.key,
          person: bundle.person || '',
          topic: bundle.topic || '',
          eventCount: bundle.count,
          channels: bundle.channels || [],
          relationReason: bundle.relationReason || '',
          note: plan.note || '',
          windowStart,
          windowEnd,
          createdAt: new Date(now).toISOString(),
          runId,
          eventIds,
        });
      }
    }
    const written = storeImpl.loopArtifacts.insertBundles(rows);
    const ms = Date.now() - started;
    const note = 'actors=' + actors.length + ' bundles=' + bundles + ' new=' + written.inserted;
    beatLoop('bundle_loop', { ok: true, note, now, env });
    traceLoopStep({ name: 'loop.bundle', ok: true, ms, units: written.inserted, runId });
    return { ok: true, actors: actors.length, bundles, inserted: written.inserted, skipped: written.skipped, ms };
  } catch (error) {
    const ms = Date.now() - started;
    const message = String((error && error.message) || error).slice(0, 160);
    beatLoop('bundle_loop', { ok: false, note: message, now, env });
    traceLoopStep({ name: 'loop.bundle', ok: false, code: 'storage_error', ms, runId });
    return { ok: false, code: 'bundle_loop.storage_error', message, ms };
  }
}
