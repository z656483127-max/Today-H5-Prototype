// 会话索引（convos.json）与消息存储（messages.json）收敛（infoflow 审计「归属→存储」A3，agent-163 2026-12-09）。
//
// 断点：聊天正文写 messages.json（实测 244+ 会话/800 条），会话列表写 convos.json（实测仅 5 行），
// 两处互不同步；退出重登/换设备后按已知 conversationId 仍能读回消息，但 GET /api/tomorrow/conversations
// 列表为空 → 旧会话不可发现 = 「找不回」。本模块提供：
//   ① conversationItemsForActor：从 messages.json 派生该 actor 的会话列表（读时补全，无需写放大）；
//   ② mergeConversationItems：显式索引（人改过的标题）优先 + 派生列表补全，按最近消息倒序；
//   ③ backfillConvos：离线把历史 messages 回填进 convos.json（scripts/backfill-convos.cjs），幂等。
// 纯读派生 + 显式索引优先：既有 convos.json 的人改标题不会被派生标题覆盖；messages 不可读时路由退回显式索引。
// 分层：本模块只依赖 node:fs/path，注册为 infrastructure（路由 L5 直接引用的存储适配边界，同 ownerRead）。
import fs from 'node:fs';
import path from 'node:path';

export const CONVOS_VERSION = 1;
export const CONVO_TITLE_MAX = 100;
const CONVERSATION_KEY = /^[A-Za-z0-9._-]{1,100}$/;
const ACTOR_MAX = 200;
// 与 messageStore.REDACTED_TEXT 同口径：墓碑原话不能当会话标题（隐私）。
const REDACTED_TEXT = '（这条已按你的要求删除）';

export function messagesFilePath(env = process.env) {
  return env.TOMORROW_MESSAGES_PATH
    || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'messages.json');
}

export function convosFilePath(env = process.env) {
  return env.TOMORROW_CONVOS_PATH
    || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'convos.json');
}

const isRedacted = (item) => !!(item && item.redacted === true);
const oneLine = (value) => String(value == null ? '' : value).replace(/\s+/g, ' ').trim();

// messages.json 只做派生所需的宽松校验：顶层版本/结构损坏 → fail-closed（调用方退回显式索引）；
// 单行/单条不合法就跳过该行/该条，不让一条历史脏数据拖垮整个会话列表。
export function readMessagesRows({ filePath = messagesFilePath() } = {}) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { ok: true, rows: [] };
    return { ok: false, code: 'messages.storage_error' };
  }
  try {
    const state = JSON.parse(raw);
    if (!state || state.version !== 1 || !Array.isArray(state.conversations)) throw new Error('invalid messages state');
    const rows = [];
    for (const row of state.conversations) {
      if (!row || typeof row.actor !== 'string' || !row.actor.trim() || row.actor.length > ACTOR_MAX) continue;
      if (typeof row.conversationId !== 'string' || !CONVERSATION_KEY.test(row.conversationId) || !Array.isArray(row.items)) continue;
      rows.push(row);
    }
    return { ok: true, rows };
  } catch {
    return { ok: false, code: 'messages.storage_error' };
  }
}

// 一个会话的索引摘要：标题取第一条用户原话（没有则第一条非墓碑消息）；时间为首末消息时间。
export function conversationSummaries(rows, actor, { titleMax = CONVO_TITLE_MAX, now = Date.now() } = {}) {
  if (typeof actor !== 'string' || !actor.trim()) return [];
  const out = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || row.actor !== actor || !Array.isArray(row.items)) continue;
    const items = row.items.filter((item) => item && typeof item.text === 'string' && item.text.trim());
    const usable = items.filter((item) => !isRedacted(item));
    if (!usable.length) continue;
    const firstUser = usable.find((item) => item.role === 'user');
    const title = oneLine((firstUser || usable[0]).text).slice(0, titleMax);
    if (!title) continue;
    const times = items.map((item) => Date.parse(item.ts)).filter((ms) => Number.isFinite(ms));
    out.push({
      id: row.conversationId,
      actor,
      title,
      createdAt: times.length ? Math.min(...times) : now,
      updatedAt: times.length ? Math.max(...times) : now,
      messageCount: items.length,
    });
  }
  return out;
}

// 读时补全：该 actor 从 messages.json 派生的会话条目（与显式 convos 同形状：{id,title,updatedAt}）。
export function conversationItemsForActor(actor, { env = process.env, now = Date.now() } = {}) {
  const read = readMessagesRows({ filePath: messagesFilePath(env) });
  if (!read.ok) return { ok: false, code: read.code, items: [] };
  return { ok: true, items: conversationSummaries(read.rows, actor, { now }).map((row) => ({ id: row.id, title: row.title, updatedAt: row.updatedAt })) };
}

// 显式索引优先（人改过的标题不被派生覆盖），更新时间取两者较大值，按最近消息倒序。
export function mergeConversationItems(explicitItems = [], derivedItems = []) {
  const merged = new Map();
  for (const item of Array.isArray(derivedItems) ? derivedItems : []) {
    if (!item || typeof item.id !== 'string' || !item.id) continue;
    merged.set(item.id, { id: item.id, title: oneLine(item.title), updatedAt: Number(item.updatedAt) || 0 });
  }
  for (const item of Array.isArray(explicitItems) ? explicitItems : []) {
    if (!item || typeof item.id !== 'string' || !item.id) continue;
    const derived = merged.get(item.id) || { id: item.id, title: '', updatedAt: 0 };
    const explicitTitle = oneLine(item.title);
    merged.set(item.id, {
      id: item.id,
      title: explicitTitle || derived.title,
      updatedAt: Math.max(Number(derived.updatedAt) || 0, Number(item.updatedAt) || 0),
    });
  }
  return [...merged.values()].filter((item) => item.title).sort((a, b) => b.updatedAt - a.updatedAt);
}

// 回填计划（纯函数）：不覆盖显式标题、不丢显式孤儿行，只补缺 + 推进 updatedAt。
export function planConvoBackfill({ convos = [], messages = [], now = Date.now() } = {}) {
  const existing = (Array.isArray(convos) ? convos : []).filter((c) => c && typeof c.id === 'string' && typeof c.actor === 'string');
  const messageKeys = new Set();
  const next = existing.map((row) => ({ ...row }));
  const byPair = new Map(next.map((row, index) => [row.actor + '|' + row.id, { row, index }]));
  let added = 0;
  let updated = 0;
  let unchanged = 0;
  for (const messageRow of Array.isArray(messages) ? messages : []) {
    if (!messageRow || typeof messageRow.actor !== 'string' || typeof messageRow.conversationId !== 'string') continue;
    messageKeys.add(messageRow.actor + '|' + messageRow.conversationId);
  }
  const derived = [];
  for (const messageRow of Array.isArray(messages) ? messages : []) {
    if (!messageRow || typeof messageRow.actor !== 'string') continue;
    derived.push(...conversationSummaries([messageRow], messageRow.actor, { now }));
  }
  for (const summary of derived) {
    const key = summary.actor + '|' + summary.id;
    const hit = byPair.get(key);
    if (!hit) {
      const row = { id: summary.id, actor: summary.actor, title: summary.title, createdAt: summary.createdAt, updatedAt: summary.updatedAt };
      next.push(row);
      byPair.set(key, { row, index: next.length - 1 });
      added += 1;
      continue;
    }
    const current = hit.row;
    const title = oneLine(current.title) || summary.title;
    const updatedAt = Math.max(Number(current.updatedAt) || 0, Number(summary.updatedAt) || 0);
    if (title === current.title && updatedAt === (Number(current.updatedAt) || 0)) { unchanged += 1; continue; }
    const changed = { ...current, title, updatedAt };
    next[hit.index] = changed;
    byPair.set(key, { row: changed, index: hit.index });
    updated += 1;
  }
  const orphans = existing.filter((row) => !messageKeys.has(row.actor + '|' + row.id)).map((row) => ({ actor: row.actor, id: row.id }));
  return { next, added, updated, unchanged, kept: existing.length, derivedCount: derived.length, orphans, messageKeys };
}

export function readConvosState({ filePath = convosFilePath() } = {}) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { ok: true, convos: [] };
    return { ok: false, code: 'convos.storage_error' };
  }
  try {
    const state = JSON.parse(raw);
    if (!state || state.version !== CONVOS_VERSION || !Array.isArray(state.convos)) throw new Error('invalid convos state');
    if (state.convos.some((row) => !row || typeof row.actor !== 'string' || typeof row.id !== 'string' || typeof row.title !== 'string')) throw new Error('invalid convos row');
    return { ok: true, convos: state.convos };
  } catch {
    return { ok: false, code: 'convos.storage_error' };
  }
}

// tmp + fsync + rename 原子写（与其它 JSON 域同口径；脚本用，路由写路径继续走既有事务）。
export function writeConvosAtomic(filePath, convos) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = filePath + '.tmp-' + process.pid + '-' + Date.now().toString(36);
  const payload = JSON.stringify({ version: CONVOS_VERSION, convos: convos.map((row) => ({ ...row })) });
  fs.writeFileSync(tmp, payload);
  const fd = fs.openSync(tmp, 'r+');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, filePath);
  return { ok: true };
}

// 离线回填（dry-run 默认）：从 messages.json 派生缺失会话，补进 convos.json；--prune-orphans 可清无消息残留行。
export function backfillConvos({ env = process.env, apply = false, pruneOrphans = false, now = Date.now() } = {}) {
  const messages = readMessagesRows({ filePath: messagesFilePath(env) });
  if (!messages.ok) return { ok: false, code: messages.code };
  const convos = readConvosState({ filePath: convosFilePath(env) });
  if (!convos.ok) return { ok: false, code: convos.code };
  const plan = planConvoBackfill({ convos: convos.convos, messages: messages.rows, now });
  let next = plan.next;
  let pruned = 0;
  if (pruneOrphans) {
    const before = next.length;
    next = next.filter((row) => plan.messageKeys.has(row.actor + '|' + row.id));
    pruned = before - next.length;
  }
  if (apply) writeConvosAtomic(convosFilePath(env), next);
  return {
    ok: true,
    messagesPath: messagesFilePath(env),
    convosPath: convosFilePath(env),
    messagesRows: messages.rows.length,
    derived: plan.derivedCount,
    existing: plan.kept,
    added: plan.added,
    updated: plan.updated,
    unchanged: plan.unchanged,
    orphans: plan.orphans.length,
    pruned,
    applied: !!apply,
  };
}
