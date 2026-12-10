import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { withFileLock } from './fileLock.js';
import { persistStateAtomic } from './feedback.js';

export const MAIN_CONVERSATION = 'main';
export const MESSAGE_PAGE_LIMIT = 50;
// A2：旁聊列表标题上限——与 app/api/tomorrow/conversations（X11）的 CONVO_TITLE_MAX 一致，派生标题不会超长。
const SIDE_CONVERSATION_TITLE_MAX = 100;

const VERSION = 1;
const DEFAULT_LIMIT = 20;
const MAX_TEXT = 64_000;

export const validMessageKey = (value) => typeof value === 'string' && /^[A-Za-z0-9._-]{1,100}$/.test(value);
const validActor = (value) => typeof value === 'string' && value.trim().length > 0 && value.length <= 200;
const fail = (code, message) => ({ ok: false, code, message });
// 「删除记忆时同时删除原话」（cc 2026-12-08，用户拍板：默认保留聊天记录，勾选才删）：
// 原话不从数组里拿掉——序号就是数组下标，拿掉会让所有客户端的增量水位/分页游标错位；
// 改成就地墓碑：原文抹掉、换成占位、标 redacted。所有读原话的地方（情景记忆、发给模型的历史副本）跳过墓碑。
export const REDACTED_TEXT = '（这条已按你的要求删除）';
export const isRedacted = (item) => !!(item && item.redacted === true);

function fileOf(env = process.env) {
  return env.TOMORROW_MESSAGES_PATH || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'messages.json');
}

function validMessage(item) {
  return item && validMessageKey(item.id)
    && ['user', 'assistant'].includes(item.role)
    && typeof item.text === 'string' && item.text.trim().length > 0 && item.text.length <= MAX_TEXT
    && typeof item.ts === 'string' && Number.isFinite(Date.parse(item.ts))
    && (item.planRunId === undefined || (typeof item.planRunId === 'string' && /^run-[a-f0-9]{16}$/.test(item.planRunId)))
    && (item.mode === undefined || (item.role === 'assistant' && ['real', 'mock', 'rule'].includes(item.mode)))
    // PF-05（呈现→反馈审计 2026-12-08）：断流轮次的服务端持久标记，刷新/换设备后仍能提示「传输中断」。
    && (item.interrupted === undefined || typeof item.interrupted === 'boolean')
    // 12-10「这次聊天不记」：他开了无痕的那几句——照常显示在对话里，但不进记忆、日记、情景检索、卡片素材
    && (item.private === undefined || (item.private === true && item.role === 'user'))
    // ② 官方联网工具轮次（2026-12-10）：server_tool_calls 原样随助手消息持久化（signature/kind 是多轮回传的唯一载体）；
    //    citations 供刷新后仍能显示「参考来源」。两条都只允许出现在 assistant 消息上，且各有大小上限。
    && (item.serverToolCalls === undefined || (item.role === 'assistant' && validServerToolCalls(item.serverToolCalls)))
    && (item.citations === undefined || (item.role === 'assistant' && validCitationList(item.citations)))
    && (item.interruptedAt === undefined || (typeof item.interruptedAt === 'string' && Number.isFinite(Date.parse(item.interruptedAt))));
}
const SERVER_TOOL_CALLS_MAX = 262144;
const CITATIONS_MAX = 131072;
function validServerToolCalls(value) {
  if (!Array.isArray(value) || value.length > 64) return false;
  try { return JSON.stringify(value).length <= SERVER_TOOL_CALLS_MAX; } catch { return false; }
}
function validCitationList(value) {
  if (!Array.isArray(value) || value.length > 32) return false;
  if (!value.every((c) => c && typeof c.url === 'string' && /^https?:\/\//i.test(c.url))) return false;
  try { return JSON.stringify(value).length <= CITATIONS_MAX; } catch { return false; }
}

function readState(filePath) {
  try {
    const state = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const scopes = new Set();
    if (state?.version !== VERSION || !Array.isArray(state.conversations)) throw new Error();
    for (const row of state.conversations) {
      if (!validActor(row?.actor) || !validMessageKey(row.conversationId) || !Array.isArray(row.items)) throw new Error();
      const scope = JSON.stringify([row.actor, row.conversationId]);
      if (scopes.has(scope)) throw new Error();
      scopes.add(scope);
      const ids = new Set();
      for (const item of row.items) {
        if (!validMessage(item) || ids.has(item.id)) throw new Error();
        ids.add(item.id);
      }
    }
    return { ok: true, state };
  } catch (error) {
    if (error.code === 'ENOENT') return { ok: true, state: { version: VERSION, conversations: [] } };
    return fail('messages.storage_error', '消息存储不可读或版本不受支持');
  }
}

function withWriteLock(filePath, write) {
  try {
    return withFileLock(filePath, write);
  } catch (error) {
    return error.code === 'EEXIST'
      ? fail('messages.busy', '消息存储正忙，请重试')
      : fail('messages.storage_error', '消息写入失败');
  }
}

function conversationOf(state, actor, conversationId) {
  return state.conversations.find((row) => row.actor === actor && row.conversationId === conversationId);
}

function project(item, seq, { includeServerTools = false } = {}) {
  // 检索注只供情景记忆索引，不下发客户端；server_tool_calls 含 signature，默认只在服务端历史装配时取用
  // （GET /api/tomorrow/messages 之类客户端读面默认剥离，避免把加密网页大块下发到浏览器；citations 照常下发）。
  const { gloss, serverToolCalls, ...rest } = item;
  return { ...rest, ...(includeServerTools && serverToolCalls !== undefined ? { serverToolCalls } : {}), seq };
}

// 序号从 1 开始，按 actor 与会话独立递增。历史分页按首次快照倒序；增量按序号升序。
export function createMessageStore({ filePath = fileOf(), now = () => new Date().toISOString() } = {}) {
  return {
    append({ actor, conversationId = MAIN_CONVERSATION, id, role, text, mode, ts, planRunId, private: priv, serverToolCalls, citations } = {}) {
      const item = { id, role, text, ts: ts ?? now(), ...(mode === undefined ? {} : { mode }), ...(planRunId === undefined ? {} : { planRunId }), ...(priv === true ? { private: true } : {}),
        ...(serverToolCalls === undefined ? {} : { serverToolCalls }), ...(citations === undefined ? {} : { citations }) };
      if (!validActor(actor) || !validMessageKey(conversationId) || !validMessage(item)) {
        return fail('messages.invalid_input', '消息字段不合法');
      }
      return withWriteLock(filePath, () => {
        const current = readState(filePath);
        if (!current.ok) return current;
        const state = current.state;
        let row = conversationOf(state, actor, conversationId);
        if (!row) {
          row = { actor, conversationId, items: [] };
          state.conversations.push(row);
        }
        const index = row.items.findIndex((existing) => existing.id === id);
        if (index !== -1) {
          const existing = row.items[index];
          if (existing.role !== role || existing.text !== text || existing.mode !== mode || existing.planRunId !== planRunId) {
            return fail('messages.conflict', '消息编号已对应其他内容');
          }
          return { ok: true, created: false, item: project(existing, index + 1), highWatermark: row.items.length };
        }
        row.items.push(item);
        const persisted = persistStateAtomic(filePath, state);
        return persisted.ok
          ? { ok: true, created: true, item: project(item, row.items.length), highWatermark: row.items.length }
          : fail('messages.storage_error', '消息写入失败');
      });
    },

    // S2-② 情景记忆的原料（cc 2026-12-07）：这个人在别的会话里说过的原话（只取用户说的，带时间）。只读；
    // 排除当前会话（当前会话已整段进窗口，见 chat/turn.js S1）。读失败返回空，不阻断对话。
    userEpisodes({ actor, excludeConversationId = null, limit = 2000 } = {}) {
      if (!validActor(actor)) return [];
      const current = readState(filePath);
      if (!current.ok) return [];
      const out = [];
      for (const row of current.state.conversations) {
        if (row.actor !== actor || row.conversationId === excludeConversationId) continue;
        for (const item of row.items) if (item.role === 'user' && !isRedacted(item) && item.private !== true) out.push({ conversationId: row.conversationId, text: item.text, ts: item.ts, ...(item.gloss ? { gloss: item.gloss } : {}) });
      }
      return out.sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts)).slice(0, limit);
    },

    // M2 检索注（memory/gloss.js）：写到该会话里最近一条同原文、还没注的用户原话上。只改 gloss，不动序号/原文。
    setGloss({ actor, conversationId = MAIN_CONVERSATION, text, gloss } = {}) {
      if (!validActor(actor) || !validMessageKey(conversationId) || typeof text !== 'string' || typeof gloss !== 'string' || !gloss.trim() || gloss.length > 200) {
        return fail('messages.invalid_input', '参数不合法');
      }
      return withWriteLock(filePath, () => {
        const current = readState(filePath);
        if (!current.ok) return current;
        const items = conversationOf(current.state, actor, conversationId)?.items ?? [];
        let hit = null;
        for (let i = items.length - 1; i >= 0; i--) {
          const it = items[i];
          if (it.role === 'user' && !isRedacted(it) && it.text === text) { hit = it.gloss ? null : it; break; }
        }
        if (!hit) return { ok: true, updated: false };
        hit.gloss = gloss.trim();
        const persisted = persistStateAtomic(filePath, current.state);
        return persisted.ok ? { ok: true, updated: true } : fail('messages.storage_error', '消息写入失败');
      });
    },

    // PF-05：断流轮次的持久标记（只改标记，不动原文/序号）：刷新/换设备后用户消息仍能显示
    // 「传输中断 · 未确认完成」并挂恢复入口；同 turnId 重试成功时由 runChat 清掉标记。
    setInterrupted({ actor, conversationId = MAIN_CONVERSATION, id, interrupted, at } = {}) {
      if (!validActor(actor) || !validMessageKey(conversationId) || !validMessageKey(id) || typeof interrupted !== 'boolean') {
        return fail('messages.invalid_input', '参数不合法');
      }
      return withWriteLock(filePath, () => {
        const current = readState(filePath);
        if (!current.ok) return current;
        const items = conversationOf(current.state, actor, conversationId)?.items ?? [];
        const item = items.find((it) => it.id === id && it.role === 'user');
        if (!item) return { ok: true, updated: false };
        const had = item.interrupted === true || item.interruptedAt !== undefined;
        if (interrupted && !had) { item.interrupted = true; item.interruptedAt = typeof at === 'string' ? at : now(); }
        else if (!interrupted && had) { delete item.interrupted; delete item.interruptedAt; }
        else return { ok: true, updated: false }; // 无变化不落盘（每轮收尾不白写一次）
        const persisted = persistStateAtomic(filePath, current.state);
        return persisted.ok ? { ok: true, updated: true } : fail('messages.storage_error', '消息写入失败');
      });
    },

    // 墓碑化这个人说过的、命中 matches(text) 的原话，连同紧随其后的那条助手回复（回复常把原话复述一遍）。
    // 跨全部会话；幂等（已是墓碑的跳过）。返回被抹掉的条目定位与用户原文（供前端同步清本机缓存）。
    redactUserUtterances({ actor, matches } = {}) {
      if (!validActor(actor) || typeof matches !== 'function') return fail('messages.invalid_input', '参数不合法');
      return withWriteLock(filePath, () => {
        const current = readState(filePath);
        if (!current.ok) return current;
        const redacted = [];
        const texts = [];
        for (const row of current.state.conversations) {
          if (row.actor !== actor) continue;
          row.items.forEach((item, i) => {
            if (item.role !== 'user' || isRedacted(item) || !matches(item.text)) return;
            texts.push(item.text);
            const hit = [item];
            const next = row.items[i + 1];
            if (next && next.role === 'assistant' && !isRedacted(next)) hit.push(next);
            for (const it of hit) {
              it.text = REDACTED_TEXT; it.redacted = true; delete it.planRunId; delete it.gloss;
              redacted.push({ conversationId: row.conversationId, id: it.id, role: it.role });
            }
          });
        }
        if (!redacted.length) return { ok: true, redacted, texts };
        const persisted = persistStateAtomic(filePath, current.state);
        return persisted.ok ? { ok: true, redacted, texts } : fail('messages.storage_error', '消息写入失败');
      });
    },

    list({ actor, conversationId = MAIN_CONVERSATION, cursor, since, until, limit = DEFAULT_LIMIT, missing = [], includeTaskTurns = false, includeServerTools = false } = {}) {
      if (!validActor(actor) || !validMessageKey(conversationId)
        || !Number.isSafeInteger(limit) || limit < 1 || limit > MESSAGE_PAGE_LIMIT
        || (cursor !== undefined && since !== undefined)
        || (until !== undefined && since === undefined)
        || (since !== undefined && (!Number.isSafeInteger(since) || since < 0))
        || (until !== undefined && (!Number.isSafeInteger(until) || until < since))
        || !Array.isArray(missing) || missing.length > MESSAGE_PAGE_LIMIT || !missing.every(validMessageKey)) {
        return fail('messages.invalid_input', '会话、分页或补拉参数不合法');
      }
      const current = readState(filePath);
      if (!current.ok) return current;
      const items = conversationOf(current.state, actor, conversationId)?.items ?? [];
      let highWatermark = items.length;
      let before = highWatermark + 1;
      if (cursor !== undefined) {
        if (typeof cursor !== 'string' || !/^\d{1,15}:\d{1,15}$/.test(cursor)) {
          return fail('messages.invalid_cursor', '历史分页游标不合法');
        }
        [highWatermark, before] = cursor.split(':').map(Number);
        if (highWatermark > items.length || before < 2 || before > highWatermark) {
          return fail('messages.invalid_cursor', '历史分页游标超出范围');
        }
      }
      if (until !== undefined) highWatermark = until;
      if (since !== undefined && (since > highWatermark || highWatermark > items.length)) {
        return fail('messages.invalid_cursor', '增量水位超出范围');
      }
      const start = since ?? Math.max(0, before - 1 - limit);
      const end = since === undefined ? before - 1 : Math.min(since + limit, highWatermark);
      const page = items.slice(start, end).map((item, index) => project(item, start + index + 1, { includeServerTools }));
      const recovered = [];
      const unresolvedIds = [];
      for (const id of new Set(missing)) {
        const index = items.findIndex((item) => item.id === id);
        if (index < 0) unresolvedIds.push(id);
        else recovered.push(project(items[index], index + 1, { includeServerTools }));
      }
      return {
        ok: true,
        items: since === undefined ? page.reverse() : page,
        nextCursor: since === undefined && start > 0 ? highWatermark + ':' + (start + 1) : null,
        changeCursor: since === undefined ? highWatermark : end,
        highWatermark,
        hasMore: since === undefined ? start > 0 : end < highWatermark,
        ...(includeTaskTurns ? { taskTurns: items.slice(0, end).filter(item => item.role === 'user' && !isRedacted(item)).slice(-200).map(item => item.text) } : {}),
        missingItems: recovered,
        unresolvedIds,
      };
    },

    // A2 会话索引收敛（inf 审计 2026-12-08）：messages.json 是「会话是否存在」的唯一真相，
    // convos.json（X11 旁聊改名/删除）只是标题/时间覆盖层。这里按 actor 派生旁聊会话摘要，
    // 供 GET /api/tomorrow/conversations 与索引对齐——历史会话不会因索引文件缺行而列表为空（换设备/退出重登找不到）。
    // 只读；主对话不进列表（UI 固定保留主对话）。标题取第一条未删除的用户原话（≤100 字），没有就退回首条可见消息。
    sideConversations({ actor } = {}) {
      if (!validActor(actor)) return fail('messages.invalid_input', 'actor 必须是非空字符串');
      const current = readState(filePath);
      if (!current.ok) return current;
      const atOf = (item) => { const ms = Date.parse(item && item.ts); return Number.isFinite(ms) ? ms : null; };
      const conversations = [];
      for (const row of current.state.conversations) {
        if (row.actor !== actor || row.conversationId === MAIN_CONVERSATION || !row.items.length) continue;
        const visible = row.items.filter((item) => !isRedacted(item));
        const firstUser = visible.find((item) => item.role === 'user');
        const titleSource = firstUser || visible[0] || null;
        const title = titleSource
          ? (String(titleSource.text || '').replace(/\s+/g, ' ').trim().slice(0, SIDE_CONVERSATION_TITLE_MAX) || '新旁聊')
          : '新旁聊';
        let createdAt = 0;
        let updatedAt = null;
        for (const item of row.items) {
          const ms = atOf(item);
          if (ms === null) continue;
          if (!createdAt || ms < createdAt) createdAt = ms;
          if (!isRedacted(item) && (updatedAt === null || ms > updatedAt)) updatedAt = ms;
        }
        conversations.push({ conversationId: row.conversationId, title, createdAt, updatedAt: updatedAt ?? createdAt });
      }
      return { ok: true, conversations };
    },

    // A2：删除旁聊时内容与会话索引一起删（前端删除确认文案承诺「里面聊的内容会一起删掉」）。
    // 否则列表从 messages 派生会把已删会话又列出来（索引删了、原话还在 = 假删除）。
    // 主对话不可删；会话不存在返回 removed:false（幂等）。整行删除不改其他会话的序号/增量水位。
    removeConversation({ actor, conversationId = MAIN_CONVERSATION } = {}) {
      if (!validActor(actor) || !validMessageKey(conversationId)) return fail('messages.invalid_input', '会话参数不合法');
      if (conversationId === MAIN_CONVERSATION) return fail('messages.invalid_input', '主对话不可删除');
      return withWriteLock(filePath, () => {
        const current = readState(filePath);
        if (!current.ok) return current;
        const index = current.state.conversations.findIndex((row) => row.actor === actor && row.conversationId === conversationId);
        if (index === -1) return { ok: true, removed: false, items: 0 };
        const removed = current.state.conversations.splice(index, 1)[0];
        const persisted = persistStateAtomic(filePath, current.state);
        return persisted.ok
          ? { ok: true, removed: true, items: removed.items.length }
          : fail('messages.storage_error', '消息写入失败');
      });
    },
  };
}

// ================== H1 主/旁对话归属（Muse 式）· 会话实体 ==================
// 冻结契约：server/tomorrow/ds-post-conv-router.test.mjs（H1 的唯一验收口径）。
// 与 H2 的 conversationStore.js 共用同一份 conversations.json 行格式（status/archived/updatedAt 超集）：
//   { conversationId, actor, title, topic, status, archived, createdAt, updatedAt, archivedAt? }
// 本工厂按 H1 契约：rename 必须同时更新 title 与 topic；archive 幂等保留首个 archivedAt。
// router 只读复用本工厂 list（同一路径、同一文件），不得创建/改写会话文件。
const CONVERSATION_VERSION = 1;
const CONVERSATION_TITLE_MAX = 200;
const CONVERSATION_TOPIC_MAX = 200; // H1 契约：title/topic ≤200（H2 写入侧更严，读取侧容忍 200）

export const conversationFilePath = (env = process.env) =>
  env.TOMORROW_CONVERSATIONS_PATH
  || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'conversations.json');

const validConversationActor = (value) => typeof value === 'string' && value.trim().length > 0 && value.length <= 200;
const validIsoStamp = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value));

// 行格式的唯一解析入口：H1 本文件与 H2 conversationStore.js 共用（同一 conversations.json）。
export function normalizeConversationRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  if (!validMessageKey(row.conversationId) || row.conversationId === MAIN_CONVERSATION) return null;
  if (!validConversationActor(row.actor)) return null;
  if (typeof row.title !== 'string' || !row.title.trim() || row.title.trim().length > CONVERSATION_TITLE_MAX) return null;
  if (typeof row.topic !== 'string' || !row.topic.trim() || row.topic.trim().length > CONVERSATION_TOPIC_MAX) return null;
  if (!validIsoStamp(row.createdAt)) return null;
  const archived = row.archived === true || row.status === 'archived';
  const updatedAt = validIsoStamp(row.updatedAt) ? row.updatedAt : row.createdAt;
  const conversation = {
    conversationId: row.conversationId,
    actor: row.actor,
    title: row.title.trim(),
    topic: row.topic.trim(),
    status: archived ? 'archived' : 'active',
    archived,
    createdAt: row.createdAt,
    updatedAt,
  };
  if (archived) conversation.archivedAt = validIsoStamp(row.archivedAt) ? row.archivedAt : updatedAt;
  return conversation;
}

export function readConversationRows(filePath) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { ok: true, rows: [] };
    return fail('conv.storage_error', '会话存储不可读');
  }
  try {
    const state = JSON.parse(raw);
    if (state?.version !== CONVERSATION_VERSION || !Array.isArray(state.conversations)) throw new Error('invalid state');
    const rows = [];
    const scopes = new Set();
    for (const rawRow of state.conversations) {
      const row = normalizeConversationRow(rawRow);
      if (!row) throw new Error('invalid row');
      const scope = JSON.stringify([row.actor, row.conversationId]);
      if (scopes.has(scope)) throw new Error('duplicate row');
      scopes.add(scope);
      rows.push(row);
    }
    return { ok: true, rows };
  } catch {
    return fail('conv.storage_error', '会话存储损坏或版本不受支持');
  }
}

export function writeConversationRows(filePath, rows) {
  return persistStateAtomic(filePath, { version: CONVERSATION_VERSION, conversations: rows }).ok
    ? { ok: true }
    : fail('conv.storage_error', '会话写入失败');
}

export function withConversationLock(filePath, work) {
  try {
    return withFileLock(filePath, work);
  } catch (error) {
    return error.code === 'EEXIST'
      ? fail('conv.storage_error', '会话存储正忙，请重试')
      : fail('conv.storage_error', '会话写入失败');
  }
}

export function createConversationStore({ filePath = conversationFilePath(), now = () => new Date().toISOString() } = {}) {
  const pathOf = () => filePath || conversationFilePath();
  const stamp = () => {
    let value;
    try {
      value = typeof now === 'function' ? now() : now;
    } catch {
      return new Date().toISOString();
    }
    if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
    return validIsoStamp(value) ? new Date(Date.parse(value)).toISOString() : new Date().toISOString();
  };

  return {
    create({ actor, title, topic } = {}) {
      if (!validConversationActor(actor)
        || typeof title !== 'string' || !title.trim() || title.trim().length > CONVERSATION_TITLE_MAX
        || typeof topic !== 'string' || !topic.trim() || topic.trim().length > CONVERSATION_TOPIC_MAX) {
        return fail('conv.invalid_input', '会话字段不合法（actor/title/topic 均为非空字符串）');
      }
      return withConversationLock(pathOf(), () => {
        const current = readConversationRows(pathOf());
        if (!current.ok) return current;
        const rows = current.rows;
        let conversationId = '';
        do {
          conversationId = 'conv-' + randomUUID();
        } while (conversationId === MAIN_CONVERSATION
          || rows.some((row) => row.actor === actor && row.conversationId === conversationId));
        const createdAt = stamp();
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
        const written = writeConversationRows(pathOf(), [...rows, conversation]);
        return written.ok ? { ok: true, conversation } : written;
      });
    },

    list({ actor } = {}) {
      if (!validConversationActor(actor)) return fail('conv.invalid_input', 'actor 必须是非空字符串（≤200）');
      const current = readConversationRows(pathOf());
      if (!current.ok) return current;
      return { ok: true, conversations: current.rows.filter((row) => row.actor === actor) };
    },

    rename({ actor, conversationId, title, topic } = {}) {
      if (!validConversationActor(actor)
        || typeof conversationId !== 'string' || !conversationId
        || typeof title !== 'string' || !title.trim() || title.trim().length > CONVERSATION_TITLE_MAX
        || typeof topic !== 'string' || !topic.trim() || topic.trim().length > CONVERSATION_TOPIC_MAX) {
        return fail('conv.invalid_input', 'rename 需要 actor/conversationId + 非空 title 与 topic');
      }
      return withConversationLock(pathOf(), () => {
        const current = readConversationRows(pathOf());
        if (!current.ok) return current;
        const rows = current.rows;
        const index = rows.findIndex((row) => row.conversationId === conversationId);
        if (index === -1 || rows[index].actor !== actor || conversationId === MAIN_CONVERSATION) {
          return fail('conv.not_found', '会话不存在或不属于当前 actor');
        }
        const conversation = { ...rows[index], title: title.trim(), topic: topic.trim(), updatedAt: stamp() };
        const next = rows.slice();
        next[index] = conversation;
        const written = writeConversationRows(pathOf(), next);
        return written.ok ? { ok: true, conversation } : written;
      });
    },

    archive({ actor, conversationId } = {}) {
      if (!validConversationActor(actor) || typeof conversationId !== 'string' || !conversationId) {
        return fail('conv.invalid_input', 'archive 需要 actor 与非空 conversationId');
      }
      return withConversationLock(pathOf(), () => {
        const current = readConversationRows(pathOf());
        if (!current.ok) return current;
        const rows = current.rows;
        const index = rows.findIndex((row) => row.conversationId === conversationId);
        if (index === -1 || rows[index].actor !== actor || conversationId === MAIN_CONVERSATION) {
          return fail('conv.not_found', '会话不存在或不属于当前 actor');
        }
        if (rows[index].status === 'archived') return { ok: true, conversation: rows[index] };
        const archivedAt = stamp();
        const conversation = { ...rows[index], status: 'archived', archived: true, archivedAt, updatedAt: archivedAt };
        const next = rows.slice();
        next[index] = conversation;
        const written = writeConversationRows(pathOf(), next);
        return written.ok ? { ok: true, conversation } : written;
      });
    },
  };
}
