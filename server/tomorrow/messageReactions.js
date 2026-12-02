import reactions from '../../lib/contracts/messageReactions.cjs';

// Old Muse offered these glyphs in addition to the four it shares with the new picker.
const legacyGlyphs = new Set(['😂', '😮', '😢', '🙏', '😍', '🤔', '😅', '🥹', '🔥', '💡', '✅', '🙌', '🤝', '😴']);

export function decodeMessageReaction({ reactionCode, emoji }) {
  if (reactionCode !== undefined) {
    const entry = reactions.resolve(reactionCode);
    if (!entry || entry.code !== reactionCode) return null;
    if (emoji != null && (emoji === entry.code || reactions.resolve(emoji) !== entry)) return null;
    return entry;
  }
  const entry = reactions.resolve(emoji);
  if (entry && emoji !== entry.code) return entry;
  return legacyGlyphs.has(emoji) ? { code: null, emoji } : null;
}

// For replay comparisons only: the previous schema omitted both fields.
export function normalizeStoredReaction(row) {
  if (row.kind !== 'reaction') return row;
  const entry = decodeMessageReaction(row);
  return entry ? { ...row, conversationId: row.conversationId || 'main', reactionCode: entry.code, emoji: entry.emoji } : row;
}

// Old rows had a glyph and no conversation id. They remain readable in main.
export function withMessageReactions(page, snapshot, actor, conversationId) {
  if (!page.ok) return page;
  if (snapshot.error) return { ok: false, code: 'messages.storage_error', message: '消息回应暂时读不到' };
  const byMessage = new Map([...page.items, ...page.missingItems].map((item) => [item.id, new Map()]));
  for (const row of snapshot.listFeedback({ actor })) {
    const slots = byMessage.get(row.msgId);
    if (row.kind !== 'reaction' || !slots || (row.conversationId || 'main') !== conversationId) continue;
    const entry = reactions.resolve(row.reactionCode || row.emoji);
    const by = row.by === 'ai' ? 'ai' : 'user';
    slots.set(by, { id: row.feedbackId, by, reactionCode: entry?.code ?? null, emoji: entry?.emoji ?? String(row.emoji || ''), createdAt: row.createdAt });
  }
  const attach = (item) => ({ ...item, reactions: [...byMessage.get(item.id).values()] });
  return { ...page, items: page.items.map(attach), missingItems: page.missingItems.map(attach) };
}
