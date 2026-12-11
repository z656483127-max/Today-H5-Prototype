// G1 调度与心跳（2026-12-11）【L3 存储语义】：分钟级打捆建议 / 天级调阈快照的纯校验与行映射。
// 存储实现分别在 server/store/sqlite.js 与 json.js 的 `loopArtifacts` 面；本文件零 IO，
// 两个后端共用同一套 id/字段口径，防止「同一条建议在 sqlite 与 json 里不是同一个 id」。
import { createHash } from 'node:crypto';

export const LOOP_BUNDLE_MODE = 'suggestion';
export const LOOP_BUNDLE_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_LIMIT = 1000;
const MAX_TEXT = 500;

export function loopActorKey(value) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 200 && !value.includes('\u0000');
}

export function clampLoopLimit(value, fallback = 100) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 1 ? Math.min(n, MAX_LIMIT) : fallback;
}

function digest(parts) {
  return createHash('sha256').update(parts.join('\u0000')).digest('hex');
}

/** 稳定 id：同一账号、同一捆 key、同一组事件 → 同一个 id（重复巡检 INSERT OR IGNORE，不会重复记账）。 */
export function loopBundleId(actor, key, eventIds) {
  return 'lb-' + digest([String(actor), String(key), [...new Set(eventIds.map(String))].sort().join(',')]).slice(0, 32);
}

export function thresholdSnapshotId(actor, day) {
  return 'ts-' + digest([String(actor), String(day)]).slice(0, 32);
}

const plainObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value, max = MAX_TEXT) => (typeof value === 'string' ? value.slice(0, max) : '');
const isoOrEmpty = (value) => (typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(Date.parse(value)).toISOString() : '');

function eventIdsOf(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((id) => typeof id === 'string' && id.length > 0 && id.length <= 200).map(String))].sort();
}

/** 打捆建议行：非法（没有账号 / key / 事件）→ null，调用方计 skipped。 */
export function normalizeBundleRow(row) {
  if (!row || !loopActorKey(row.actor)) return null;
  const key = text(row.key, 200);
  const eventIds = eventIdsOf(row.eventIds);
  if (!key || !eventIds.length) return null;
  const eventCount = Number.isSafeInteger(row.eventCount) && row.eventCount >= 1 ? row.eventCount : eventIds.length;
  const createdAt = isoOrEmpty(row.createdAt);
  if (!createdAt) return null;
  return {
    bundleId: typeof row.bundleId === 'string' && /^lb-[a-f0-9]{16,64}$/.test(row.bundleId) ? row.bundleId : loopBundleId(row.actor, key, eventIds),
    actor: row.actor,
    key,
    person: text(row.person, 120),
    topic: text(row.topic, 120),
    eventCount,
    channels: Array.isArray(row.channels) ? [...new Set(row.channels.filter((c) => typeof c === 'string' && c).map((c) => text(c, 40)))].sort() : [],
    relationReason: text(row.relationReason),
    note: text(row.note),
    windowStart: isoOrEmpty(row.windowStart) || new Date(Date.parse(createdAt) - LOOP_BUNDLE_WINDOW_MS).toISOString(),
    windowEnd: isoOrEmpty(row.windowEnd) || createdAt,
    createdAt,
    runId: text(row.runId, 120),
    mode: LOOP_BUNDLE_MODE,
    eventIds,
  };
}

/** 调阈快照行：thresholds 必须是对象；applied=true 时 shadow 强制 false（生效即不影子）。 */
export function normalizeThresholdRow(row) {
  if (!row || !loopActorKey(row.actor)) return null;
  const day = typeof row.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.day) ? row.day : '';
  if (!day || !plainObject(row.thresholds)) return null;
  const createdAt = isoOrEmpty(row.createdAt);
  if (!createdAt) return null;
  const applied = row.applied === true;
  return {
    snapshotId: typeof row.snapshotId === 'string' && /^ts-[a-f0-9]{16,64}$/.test(row.snapshotId) ? row.snapshotId : thresholdSnapshotId(row.actor, day),
    actor: row.actor,
    day,
    shadow: applied ? false : row.shadow !== false,
    applied,
    thresholds: JSON.parse(JSON.stringify(row.thresholds)),
    signals: plainObject(row.signals) ? JSON.parse(JSON.stringify(row.signals)) : {},
    createdAt,
    appliedAt: applied ? (isoOrEmpty(row.appliedAt) || createdAt) : null,
    runId: text(row.runId, 120),
  };
}

export function mapBundleRow(row) {
  if (!row) return null;
  return {
    bundleId: row.bundle_id,
    actor: row.actor,
    key: row.bundle_key,
    person: row.person || '',
    topic: row.topic || '',
    eventCount: Number(row.event_count) || 0,
    channels: safeJson(row.channels_json, []),
    relationReason: row.relation_reason || '',
    note: row.note || '',
    windowStart: row.window_start,
    windowEnd: row.window_end,
    createdAt: row.created_at,
    runId: row.run_id || '',
    mode: row.mode || LOOP_BUNDLE_MODE,
    eventIds: row.event_ids ? safeJson(row.event_ids, []) : undefined,
  };
}

export function mapThresholdRow(row) {
  if (!row) return null;
  return {
    snapshotId: row.snapshot_id,
    actor: row.actor,
    day: row.day,
    shadow: !!row.shadow,
    applied: !!row.applied,
    thresholds: safeJson(row.thresholds_json, {}),
    signals: safeJson(row.signals_json, {}),
    createdAt: row.created_at,
    appliedAt: row.applied_at || null,
    runId: row.run_id || '',
  };
}

function safeJson(value, fallback) {
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    return parsed == null ? fallback : parsed;
  } catch {
    return fallback;
  }
}
