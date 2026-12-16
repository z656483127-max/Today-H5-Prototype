// R8 材料研究前置：研究来源的进程内 registry（L2 chat/reply 写、L4 chatArtifactRegistry 读、L5 chat 入口
// 在修订场景补写）。它是跨层共享的进程内契约，不落盘；两端必须使用同一 Symbol/条目形状。
export const CHAT_RESEARCH_REGISTRY_KEY = Symbol.for('tomorrow.chatResearchSources.v1');
export const CHAT_RESEARCH_TTL_MS = 30 * 60 * 1000;

export function rememberChatResearchForArtifact({ actor, turnId = null, conversationId = null, userText = '', research, at = Date.now() } = {}) {
  try {
    const owner = typeof actor === 'string' ? actor.trim() : '';
    if (!owner || !research || typeof research !== 'object') return false;
    const bucket = (globalThis[CHAT_RESEARCH_REGISTRY_KEY] ??= { entries: new Map() });
    if (!(bucket.entries instanceof Map)) bucket.entries = new Map();
    const now = Number.isFinite(Number(at)) ? Number(at) : Date.now();
    for (const [k, v] of bucket.entries) { if (!v || now - Number(v.at || 0) > CHAT_RESEARCH_TTL_MS) bucket.entries.delete(k); }
    while (bucket.entries.size >= 100) { const first = bucket.entries.keys().next().value; if (first === undefined) break; bucket.entries.delete(first); }
    const key = [owner, turnId || '', conversationId || ''].join('\u0000');
    bucket.entries.set(key, {
      actor: owner, turnId: turnId || null, conversationId: conversationId || null,
      userText: String(userText || '').replace(/\s+/g, ' ').trim().slice(0, 300), at: now,
      research: {
        ok: research.ok === true, code: research.code || null, topicKind: research.topicKind || 'ai',
        topic: research.topic || '', topicLabel: research.topicLabel || '', date: research.date || '', dateLabel: research.dateLabel || '',
        queries: Array.isArray(research.queries) ? research.queries.slice(0, 8) : [], rounds: Number(research.rounds) || 0,
        sources: Array.isArray(research.sources) ? research.sources.slice(0, 10) : [],
        primaryCount: Number(research.primaryCount) || 0, otherCount: Number(research.otherCount) || 0,
        readCount: Number(research.readCount) || 0, primaryReadCount: Number(research.primaryReadCount) || 0,
        limited: research.limited === true, gaps: Array.isArray(research.gaps) ? research.gaps.slice(0, 3) : [],
      },
    });
    return true;
  } catch { return false; }
}
