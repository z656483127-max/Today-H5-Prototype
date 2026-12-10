// TCK 信息源：conversation —— 最近 N 轮问答（主素材，读 messageStore/conversationStore 共享存储）【L4 采集刀】。
// 主会话（main）优先，其后按 updatedAt 倒序补读活跃旁会话；每条消息 → 一条 Fact（kind 'qa'）。
// 读失败抛错：注册表统一捕获 → 记 sourceRuns（ok:false），不拖垮整体采集。
import path from 'node:path';
import {
  createMessageStore,
  MAIN_CONVERSATION,
  MESSAGE_PAGE_LIMIT,
  conversationFilePath,
  readConversationRows,
} from '../../tomorrow/messageStore.js';
import { findChatFileText, FILE_MARKER_RE } from '../../tomorrow/application/chatFiles.js';

export const CONVERSATION_SOURCE = 'conversation';
export const FACT_TEXT_MAX = 2000;
// 除 main 外最多补读的旁会话数（防超大会话表拖垮单轮采集）。
export const MAX_SIDE_CONVERSATIONS = 10;

export function messageStorePathOf(env = process.env) {
  return env.TOMORROW_MESSAGES_PATH
    || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'messages.json');
}

export function conversationStorePathOf(env = process.env) {
  return conversationFilePath(env);
}

export function factOf(message, conversationId) {
  return {
    id: 'conv:' + conversationId + ':' + message.id,
    source: CONVERSATION_SOURCE,
    kind: 'qa',
    text: String(message.text).slice(0, FACT_TEXT_MAX),
    occurredAt: message.ts,
    ref: { conversationId, messageId: message.id },
    meta: { role: message.role, ...(message.mode === undefined ? {} : { mode: message.mode }) },
  };
}

// 12-10 对话附件：用户消息里只存「〔附件：名 · 格式 · 大小〕」一行，文件文字在 chatFiles 副本里。
// 卡片素材要知道他发的文件里写了什么（否则文件里的事只出现在助手回复里，被当成「助手的说法」打回）→ 把开头一段接在这条用户消息后面。
export const FILE_EXCERPT_CHARS = 1200;
export function withFileExcerpt(fact, actor, conversationId, findText = findChatFileText) {
  if (fact?.meta?.role !== 'user') return fact;
  const m = FILE_MARKER_RE.exec(String(fact.text || ''));
  if (!m) return fact;
  let text = null;
  try { text = findText(actor, conversationId, m[1]); } catch { text = null; }
  if (!text) return fact;
  const merged = String(fact.text) + '\n（他发的文件「' + m[1] + '」开头：' + String(text).slice(0, FILE_EXCERPT_CHARS).replace(/\s+/g, ' ') + '）';
  return { ...fact, text: merged.slice(0, FACT_TEXT_MAX) };
}

async function collectFor(messages, actor, conversationId, want, findText) {
  const listed = messages.list({ actor, conversationId, limit: Math.min(want, MESSAGE_PAGE_LIMIT) });
  if (!listed || listed.ok !== true || !Array.isArray(listed.items)) throw new Error('消息存储不可读');
  // 「这次聊天不记」的那几句不做卡片素材
  return listed.items.filter((item) => item.private !== true).map((item) => withFileExcerpt(factOf(item, conversationId), actor, conversationId, findText));
}

export default {
  name: CONVERSATION_SOURCE,
  enabled: () => true,
  async collect({ actor, now, limit = 50, env = process.env, stores } = {}) {
    const target = Number.isSafeInteger(limit) && limit > 0 ? limit : 50;
    const messages = stores?.messageStore ?? createMessageStore({ filePath: messageStorePathOf(env) });
    const readRows = stores?.readConversationRows ?? readConversationRows;
    const rowsPath = stores?.conversationPath ?? conversationStorePathOf(env);
    const facts = [];
    const done = new Set();
    const take = async (conversationId) => {
      if (facts.length >= target || done.has(conversationId)) return;
      done.add(conversationId);
      const items = await collectFor(messages, actor, conversationId, target - facts.length, stores?.findChatFileText ?? ((a, c, n) => findChatFileText(a, c, n, { env })));
      facts.push(...items.slice(0, target - facts.length));
    };
    await take(MAIN_CONVERSATION);
    if (facts.length < target) {
      const rowsResult = readRows(rowsPath);
      if (!rowsResult || rowsResult.ok !== true) throw new Error('会话存储不可读');
      const rows = (rowsResult.rows ?? [])
        .filter((row) => row.actor === actor && !row.archived)
        .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
        .slice(0, MAX_SIDE_CONVERSATIONS);
      for (const row of rows) {
        if (facts.length >= target) break;
        await take(row.conversationId);
      }
    }
    return facts;
  },
};
