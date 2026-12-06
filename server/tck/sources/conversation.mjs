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

async function collectFor(messages, actor, conversationId, want) {
  const listed = messages.list({ actor, conversationId, limit: Math.min(want, MESSAGE_PAGE_LIMIT) });
  if (!listed || listed.ok !== true || !Array.isArray(listed.items)) throw new Error('消息存储不可读');
  return listed.items.map((item) => factOf(item, conversationId));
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
      const items = await collectFor(messages, actor, conversationId, target - facts.length);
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
