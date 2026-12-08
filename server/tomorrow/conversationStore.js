// H2 主题侧边管理（Muse Spaces 式）：create / get / rename / archive / remove / list + 一句话主题摘要。
// 冻结契约：server/tomorrow/ds-post-conv-spaces.test.mjs（H2 的唯一验收口径）。
// 与 messageStore.js 的 H1 会话实体共用同一份 conversations.json 行格式与读写实现（单一真相）：
//   H1 侧（strict，title+topic 同更）看 status/archivedAt，H2 侧（Spaces，title 单改）看 archived。
// 本模块按契约「也接受模块直接导出同名方法」直接导出六个方法；路径每次调用按 TOMORROW_CONVERSATIONS_PATH 解析。
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  createMessageStore,
  MAIN_CONVERSATION,
  validMessageKey,
  readConversationRows,
  writeConversationRows,
  withConversationLock,
} from './messageStore.js';

const TITLE_MAX = 200;
const TOPIC_MAX = 100;
const ACTOR_MAX = 200;
const SUMMARY_SNIPPET_MAX = 120;
const SUMMARY_MESSAGE_LIMIT = 50;

const fail = (code, message) => ({ ok: false, code, message });
const invalid = (message) => fail('conv.invalid_input', message);
const validActor = (value) => typeof value === 'string' && value.trim().length > 0 && value.length <= ACTOR_MAX;
const oneLine = (value) => String(value).replace(/\s+/g, ' ').trim();
const nowStamp = () => new Date().toISOString();

export function conversationStoreFilePath(env = process.env) {
  return env.TOMORROW_CONVERSATIONS_PATH
    || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'conversations.json');
}

function validateTarget(actor, conversationId) {
  if (!validActor(actor)) return invalid('actor 必须是非空字符串（≤200）');
  if (typeof conversationId !== 'string' || !conversationId.trim()) return invalid('conversationId 必须是非空字符串');
  return null;
}

function validateTitle(title) {
  if (typeof title !== 'string' || !title.trim() || title.trim().length > TITLE_MAX) {
    return invalid('title 必须是非空字符串（≤200）');
  }
  return null;
}

function validateTopic(topic) {
  if (typeof topic !== 'string' || !topic.trim() || topic.trim().length > TOPIC_MAX) {
    return invalid('topic 必须是非空字符串（≤100）');
  }
  return null;
}

// 校验顺序（契约）：参数校验 → 存在性 → 归属（forbidden，不泄露他人会话存在性）→ 执行。
function locate(rows, actor, conversationId) {
  const index = rows.findIndex((row) => row.actor === actor && row.conversationId === conversationId);
  if (index !== -1) return { index, conversation: rows[index], foreign: false };
  return { index: -1, conversation: null, foreign: rows.some((row) => row.conversationId === conversationId) };
}

const locateError = (found) => (found.foreign
  ? fail('conv.forbidden', '无权访问该会话')
  : fail('conv.not_found', '会话不存在'));

function create(args = {}) {
  const { actor, title, topic } = args;
  const actorError = validActor(actor) ? null : invalid('actor 必须是非空字符串（≤200）');
  if (actorError) return actorError;
  const titleError = validateTitle(title);
  if (titleError) return titleError;
  const topicError = validateTopic(topic);
  if (topicError) return topicError;
  const requestedId = args.conversationId;
  if (requestedId !== undefined
    && (typeof requestedId !== 'string' || !validMessageKey(requestedId) || requestedId === MAIN_CONVERSATION)) {
    return invalid('conversationId 必须匹配 /^[A-Za-z0-9._-]{1,100}$/ 且不得为保留会话 main');
  }
  const filePath = conversationStoreFilePath();
  return withConversationLock(filePath, () => {
    const current = readConversationRows(filePath);
    if (!current.ok) return current;
    const rows = current.rows;
    const scoped = rows.filter((row) => row.actor === actor);
    let conversationId = requestedId;
    if (conversationId !== undefined) {
      if (scoped.some((row) => row.conversationId === conversationId)) return fail('conv.conflict', '会话编号已存在');
    } else {
      do {
        conversationId = 'conv-' + randomUUID();
      } while (scoped.some((row) => row.conversationId === conversationId));
    }
    const createdAt = nowStamp();
    const conversation = {
      conversationId,
      actor,
      title: title.trim(),
      topic: topic.trim(),
      status: 'active',
      archived: false,
      createdAt,
      updatedAt: createdAt,
    };
    const written = writeConversationRows(filePath, [...rows, conversation]);
    return written.ok ? { ok: true, conversation } : written;
  });
}

function get(args = {}) {
  const targetError = validateTarget(args.actor, args.conversationId);
  if (targetError) return targetError;
  const current = readConversationRows(conversationStoreFilePath());
  if (!current.ok) return current;
  const found = locate(current.rows, args.actor, args.conversationId);
  return found.conversation ? { ok: true, conversation: found.conversation } : locateError(found);
}

function rename(args = {}) {
  const targetError = validateTarget(args.actor, args.conversationId);
  if (targetError) return targetError;
  const titleError = validateTitle(args.title);
  if (titleError) return titleError;
  const filePath = conversationStoreFilePath();
  return withConversationLock(filePath, () => {
    const current = readConversationRows(filePath);
    if (!current.ok) return current;
    const rows = current.rows;
    const found = locate(rows, args.actor, args.conversationId);
    if (!found.conversation) return locateError(found);
    // Spaces 契约：rename 只换 title，topic / status / archivedAt 均不得变；updatedAt 不早于原值。
    const candidate = nowStamp();
    const updatedAt = Date.parse(candidate) >= Date.parse(found.conversation.updatedAt)
      ? candidate
      : found.conversation.updatedAt;
    const conversation = { ...found.conversation, title: args.title.trim(), updatedAt };
    const next = rows.slice();
    next[found.index] = conversation;
    const written = writeConversationRows(filePath, next);
    return written.ok ? { ok: true, conversation } : written;
  });
}

function archive(args = {}) {
  const targetError = validateTarget(args.actor, args.conversationId);
  if (targetError) return targetError;
  const filePath = conversationStoreFilePath();
  return withConversationLock(filePath, () => {
    const current = readConversationRows(filePath);
    if (!current.ok) return current;
    const rows = current.rows;
    const found = locate(rows, args.actor, args.conversationId);
    if (!found.conversation) return locateError(found);
    if (found.conversation.archived) return { ok: true, conversation: found.conversation }; // 幂等：行不再变化
    const archivedAt = nowStamp();
    const conversation = { ...found.conversation, status: 'archived', archived: true, archivedAt, updatedAt: archivedAt };
    const next = rows.slice();
    next[found.index] = conversation;
    const written = writeConversationRows(filePath, next);
    return written.ok ? { ok: true, conversation } : written;
  });
}

function remove(args = {}) {
  const targetError = validateTarget(args.actor, args.conversationId);
  if (targetError) return targetError;
  const filePath = conversationStoreFilePath();
  return withConversationLock(filePath, () => {
    const current = readConversationRows(filePath);
    if (!current.ok) return current;
    const rows = current.rows;
    const found = locate(rows, args.actor, args.conversationId);
    if (!found.conversation) return locateError(found);
    const next = rows.filter((row, rowIndex) => rowIndex !== found.index);
    const written = writeConversationRows(filePath, next);
    return written.ok ? { ok: true, removed: args.conversationId } : written;
  });
}

function list(args = {}) {
  const { actor, includeArchived = false } = args;
  if (!validActor(actor)) return invalid('actor 必须是非空字符串（≤200）');
  if (typeof includeArchived !== 'boolean') return invalid('includeArchived 必须是布尔值');
  const current = readConversationRows(conversationStoreFilePath());
  if (!current.ok) return current;
  return {
    ok: true,
    conversations: current.rows.filter((row) => row.actor === actor && (includeArchived || !row.archived)),
  };
}

// H2 一句话主题摘要：由该 (actor, conversationId) 的真实消息规则生成，单行且包含会话 topic。
export function summarizeConversation(args = {}) {
  const targetError = validateTarget(args.actor, args.conversationId);
  if (targetError) return targetError;
  const current = readConversationRows(conversationStoreFilePath());
  if (!current.ok) return current;
  const found = locate(current.rows, args.actor, args.conversationId);
  if (!found.conversation) return locateError(found);
  let listed;
  try {
    listed = createMessageStore().list({ actor: args.actor, conversationId: args.conversationId, limit: SUMMARY_MESSAGE_LIMIT });
  } catch {
    return fail('conv.storage_error', '消息存储不可读');
  }
  if (!listed || listed.ok !== true || !Array.isArray(listed.items)) return fail('conv.storage_error', '消息存储不可读');
  const messages = listed.items.filter((item) => item && typeof item.text === 'string' && item.text.trim());
  if (!messages.length) return fail('conv.summary_empty', '会话暂无消息，无法生成摘要');
  const topicText = oneLine(found.conversation.topic);
  const snippet = oneLine(messages[messages.length - 1].text).slice(0, SUMMARY_SNIPPET_MAX);
  return { ok: true, summary: '主题「' + topicText + '」：' + snippet };
}

export { create, get, rename, archive, remove, list };
export const conversationStore = { create, get, rename, archive, remove, list };
