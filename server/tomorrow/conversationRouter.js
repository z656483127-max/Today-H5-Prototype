// H1 主/旁对话归属判定（Muse 式）：显式指定 → 主题匹配 → 默认主对话；结果二次校验后回落 main。
// 冻结契约：server/tomorrow/ds-post-conv-router.test.mjs（勿改测试文件）。
// 纯判定：只读会话集合，不写盘、不追加消息、不改会话（消息落库由调用方 messageStore.append 负责）。
// 会话存储与 messageStore.js 的会话实体同一路径/同一文件（conversations.json），按 actor 隔离。
import { MAIN_CONVERSATION, createConversationStore } from './messageStore.js';

const MAX_ACTOR = 200;
const invalid = (message) => ({ ok: false, code: 'conv.invalid_input', message });
const validActor = (value) => typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_ACTOR;
const validNow = (value) => value === undefined || (typeof value === 'number' && Number.isFinite(value));

// 本 actor 的 active 会话，按创建顺序（list 保留存储顺序；archived 不参与主题匹配/显式校验）。
function activeConversationsOf(actor) {
  try {
    const listed = createConversationStore().list({ actor });
    if (!listed || listed.ok !== true || !Array.isArray(listed.conversations)) return [];
    return listed.conversations.filter((row) => row
      && row.actor === actor
      && row.status === 'active'
      && typeof row.conversationId === 'string'
      && typeof row.topic === 'string'
      && row.topic.trim().length > 0);
  } catch {
    // 纯判定：会话存储不可读时退回「无侧边会话」，仍可安全落到 main。
    return [];
  }
}

export function routeMessage({ actor, text, conversationId, now } = {}) {
  if (!validActor(actor)) return invalid('actor 必须是非空字符串（≤200）');
  if (typeof text !== 'string' || !text.trim()) return invalid('text 必须是非空字符串');
  if (!validNow(now)) return invalid('now 提供时必须是有限数字');
  if (conversationId !== undefined && typeof conversationId !== 'string') {
    return invalid('conversationId 提供时必须是字符串');
  }

  const active = activeConversationsOf(actor);
  const activeIds = new Set(active.map((row) => row.conversationId));

  // 1) 显式指定优先：'main' 永远有效；其它 id 必须由二次校验落在本 actor active 集合内，否则回落 main。
  if (typeof conversationId === 'string') {
    if (conversationId === MAIN_CONVERSATION || activeIds.has(conversationId)) {
      return { ok: true, conversationId, basis: 'explicit' };
    }
    return { ok: true, conversationId: MAIN_CONVERSATION, basis: 'default' };
  }

  // 2) 主题匹配：按创建顺序取第一个命中（只匹配 topic，大小写不敏感子串；matchedTopic 保留原串大小写）。
  const haystack = text.toLowerCase();
  for (const row of active) {
    const topic = row.topic;
    if (haystack.includes(topic.toLowerCase())) {
      return { ok: true, conversationId: row.conversationId, basis: 'topic', matchedTopic: topic };
    }
  }

  // 3) 默认主对话。
  return { ok: true, conversationId: MAIN_CONVERSATION, basis: 'default' };
}
