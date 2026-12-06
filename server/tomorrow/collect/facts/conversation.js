// conversation 源：H5 对话（主对话 + 未归档的旁对话）的最近问答——卡片主素材。
// 只读 messageStore/conversation 行；用户原话全量（截断），助手回复短摘以免淹没用户意图。
import { createMessageStore, createConversationStore, MAIN_CONVERSATION } from '../../messageStore.js';

const MAX_CONVS = 6, PER_CONV = 30, DAYS = 14, USER_CHARS = 400, ASSISTANT_CHARS = 160;
const clip = (s, n) => { const t = String(s).replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) + '…' : t; };

export default {
  name: 'conversation',
  enabled: (env) => env.TCK_SOURCE_CONVERSATION !== '0',
  async collect({ actor, now = new Date(), messages = createMessageStore(), conversations = createConversationStore() }) {
    const since = now.getTime() - DAYS * 86400e3;
    const listed = conversations.list({ actor });
    if (!listed.ok) throw Object.assign(new Error(listed.message || 'conv list failed'), { code: listed.code });
    const ids = [MAIN_CONVERSATION, ...listed.conversations.filter((c) => c.status !== 'archived' && !c.archived)
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))).map((c) => c.conversationId)]
      .filter((v, i, a) => a.indexOf(v) === i).slice(0, MAX_CONVS);
    const out = [];
    for (const cid of ids) {
      const r = messages.list({ actor, conversationId: cid, limit: PER_CONV });
      if (!r.ok) { if (cid === MAIN_CONVERSATION) throw Object.assign(new Error(r.message), { code: r.code }); continue; }
      for (const m of r.items) {
        if (Date.parse(m.ts) < since) continue;
        const user = m.role === 'user';
        out.push({ id: `conv:${cid}:${m.id}`, kind: user ? 'qa' : 'qa_reply', occurredAt: m.ts,
          text: (user ? '用户：' : '助手：') + clip(m.text, user ? USER_CHARS : ASSISTANT_CHARS), ref: { conversationId: cid, messageId: m.id } });
      }
    }
    return out;
  },
};
