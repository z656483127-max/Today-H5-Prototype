// 照见和其他事件消费者只读取仍有依据的源事件。
import { loadState, resolveStatePath } from '../feedback.js';
import { ensureSqlite } from '../../store/sqlite.js';
import { contractFromRow } from '../events/contract.js';
import { eventContractV2Enabled } from '../pipelineFlags.js';

export const discoveryDb = ensureSqlite;

// 一次读取该 actor 的 JSON 权威记录。读取失败时仍可展示没有引用反馈的事件或候选。
export function currentFeedbackIds(actor) {
  const state = loadState(resolveStatePath());
  const ids = state.ok ? state.state.feedbacks.filter((f) => f?.actor === actor && typeof f.feedbackId === 'string').map((f) => f.feedbackId) : [];
  return JSON.stringify(ids);
}

// 旧版会把多个判断合成同一事件；任一依据撤回后，正文和标签都无法再归属到仍有效的那条反馈。
// 已经被旧版从 JSON 删除的记录可能仍有 SQLite 活跃投影，因此同时核对当前 actor 的反馈快照。
export const CURRENT_EVENT_SQL = `
  e.deleted_at IS NULL AND (
    e.channel <> 'feedback' OR (
      EXISTS (SELECT 1 FROM tomorrow_projections p WHERE p.event_id=e.event_id AND p.target='judgment')
      AND NOT EXISTS (
        SELECT 1 FROM tomorrow_projections p
        WHERE p.event_id=e.event_id AND p.target='judgment'
          AND (p.removed_at IS NOT NULL OR p.target_id NOT IN (SELECT value FROM json_each($feedbackIds)))
      )
    )
  )`;

export function listEventsFor(actor, { limit = 500, feedbackIds = currentFeedbackIds(actor) } = {}) {
  const db = discoveryDb();
  try {
    return db.prepare(`
      SELECT e.*,
        CASE WHEN e.unique_count>0 THEN (SELECT json_group_array(DISTINCT fingerprint)
         FROM tomorrow_event_evidence WHERE event_id=e.event_id) ELSE '[]' END AS source_fingerprints
      FROM tomorrow_events e WHERE e.actor=? AND ${CURRENT_EVENT_SQL} ORDER BY e.recorded_at DESC LIMIT ?
    `).all({ feedbackIds }, actor, limit).map((r) => {
      let tags = {};
      try { tags = JSON.parse(r.tags_json || '{}'); } catch (_) {}
      const topicKey = (tags.T1 && tags.T1.value) || String((r.identity_key || '').split('|')[0] || '');
      const { event_id, identity_key, channel, text, tags_json, depth, supersedes, occurred_at, recorded_at, deleted_at, observation_count = 1, hashes_json } = r;
      let hashes;
      try {
        const parsed = JSON.parse(hashes_json || 'null');
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) hashes = parsed;
      } catch (_) {}
      return {
        event_id, identity_key, channel, text, tags_json, depth, supersedes, occurred_at, recorded_at, deleted_at,
        observation_count, evidence_count: r.evidence_count, unique_count: r.unique_count,
        sourceFingerprints: JSON.parse(r.source_fingerprints), freshUntil: r.fresh_until, topicKey, tags,
        ...(hashes ? { hashes } : {}),
        // G3 ①：开关打开时附带 23 字段事件对象（旧行缺失列 → null，不编造）。
        ...(eventContractV2Enabled() ? { contract: contractFromRow({ ...r, created_at: r.recorded_at }) } : {}),
      };
    });
  } catch (_) {
    return [];
  }
}
