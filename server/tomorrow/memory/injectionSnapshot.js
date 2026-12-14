// P0-3 注入快照审计（2026-12-13，xagent Snapshot hash / memory_run_audits 口径 + 3.0「审计即功能」原则）：
// 每轮对话把「这轮记忆注入了什么」压缩成一行审计快照：快照哈希（sha256 前 16 位展示）+ 常驻/索引/省略/检索计数
// + 按需检索的 factId 列表（只存 id，不存问句原文——隐私同「检索命中：」口径）。
// 纯函数零 IO：只依赖 node:crypto；被 L4 application/chat 装配、经 store/eventCommands 落 system 事件（前缀「记忆注入：」）。
import { createHash } from 'node:crypto';

export const INJECT_EVENT_PREFIX = '记忆注入：';

/**
 * 组装一轮注入快照。
 * @param {{actor: string, conversationId?: string|null, turnId?: string|null, retrievedIds?: string[], stats?: object, at?: number}} input
 * @returns {{actor, conversationId, turnId, at, retrieved: string[], stats: object, hash: string}}
 */
export function injectionSnapshotOf({ actor, conversationId = null, turnId = null, retrievedIds = [], stats = {}, at = Date.now() } = {}) {
  const retrieved = [...new Set((retrievedIds || []).map((id) => String(id)).filter(Boolean))].slice(0, 20);
  const row = {
    actor: String(actor || ''),
    conversationId: conversationId ? String(conversationId) : null,
    turnId: turnId ? String(turnId) : null,
    at: Number.isFinite(at) ? at : Date.now(),
    retrieved,
    stats: {
      residentCount: Number(stats.residentCount) || 0,
      indexCount: Number(stats.indexCount) || 0,
      indexOmitted: Number(stats.indexOmitted) || 0,
      retrievedCount: Number(stats.retrievedCount) || retrieved.length,
      profileInline: Number(stats.profileInline) || 0,
      bytes: Number(stats.bytes) || 0,
      truncated: !!stats.truncated,
      ...(typeof stats.mode === 'string' ? { mode: stats.mode } : {}),
    },
  };
  const hash = createHash('sha256')
    .update(JSON.stringify({ actor: row.actor, conversationId: row.conversationId, turnId: row.turnId, at: row.at, retrieved: row.retrieved, stats: row.stats }))
    .digest('hex');
  return { ...row, hash };
}

/** 一行审计文本（system 事件正文；长度有界，只放 id 与计数）。 */
export function injectionAuditText(snap) {
  if (!snap || !snap.hash) return '';
  const s = snap.stats || {};
  const parts = [
    INJECT_EVENT_PREFIX + '#' + String(snap.hash).slice(0, 16),
    'resident=' + (s.residentCount ?? 0),
    'index=' + (s.indexCount ?? 0),
    'omitted=' + (s.indexOmitted ?? 0),
    'retrieved=' + (s.retrievedCount ?? 0),
    'bytes=' + (s.bytes ?? 0),
  ];
  if (Array.isArray(snap.retrieved) && snap.retrieved.length) parts.push('ids=' + snap.retrieved.join(','));
  return parts.join(' ');
}

/** 消费侧解析：从审计文本取回检索 factId（与 parseRetrievalFactIds 同用途，供离线统计/回查）。 */
export function parseInjectionFactIds(text) {
  const s = String(text || '');
  if (!s.startsWith(INJECT_EVENT_PREFIX)) return [];
  const m = /(?:^| )ids=([^ ]+)/.exec(s);
  return m ? String(m[1]).split(',').filter(Boolean) : [];
}
