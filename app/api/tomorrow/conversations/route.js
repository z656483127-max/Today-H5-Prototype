import fs from 'node:fs';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { readForOwner, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { persistStateAtomic } from '@/server/tomorrow/feedback';
import { withFileLock } from '@/server/tomorrow/fileLock';
import { errorBody } from '@/server/tomorrow/errorEnvelope';
import { createMessageStore } from '@/server/tomorrow/application/messages';

export const dynamic = 'force-dynamic';

// X11 旁聊改名/删除后端：本机对话列表搬后端（前端 S.convs 仍是权威，后端是增强副本，同步失败不回写本机）。
//   GET    readForOwner → {object:'conversations', items:[{id,title,updatedAt}]}（只回该 actor，updatedAt 为 ms，按更新时间倒序）
//   POST   ownerWriteSession {id?,title} → 改名/新建：带 id 且已存在=改标题；带 id 但不存在=按该 id 新建（前端本地 id 搬过来，
//          保持两端 id 对齐，后续改名/删除才删得对）；不带 id=后端生成 id 新建。title 必填，≤100 字。
//   DELETE ownerWriteSession ?id= → 删除（按 actor 隔离；不存在返回 removed:false，不报错）
// 存储：最小 JSON 域 TOMORROW_CONVOS_PATH || STORE_DATA_DIR/convos.json（版本 1，按 actor 分区）。
//   原子写复用 feedback.persistStateAtomic（tmp+fsync+rename）+ .lock 简单互斥（busy 不丢更新）；损坏 fail-closed（不静默清空）。
//
// A2 会话索引收敛（inf 审计 2026-12-08）：同一「会话」此前是两份存储——内容在 messages.json（messageStore），
// 列表在 convos.json（本路由）。历史会话只在 messages 里、索引里没有行 → 退出重登/换设备后列表为空（历史找不到）。
// 现在以 messages.json 为会话存在性的真相：GET 把「messages 有、索引没有」的旁聊派生进列表（标题取首条用户原话）；
// convos.json 只负责标题覆盖/最近更新时间。DELETE 同时删该会话的原话，否则派生列表会把已删会话又列出来。

const CONVOS_STORE_VERSION = 1;
const CONVO_TITLE_MAX = 100;

function convosStorePath(env = process.env) {
  if (env.TOMORROW_CONVOS_PATH) return env.TOMORROW_CONVOS_PATH;
  return path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'convos.json');
}

function emptyState() {
  return { version: CONVOS_STORE_VERSION, convos: [] };
}

function readState() {
  const filePath = convosStorePath();
  if (!fs.existsSync(filePath)) return { ok: true, state: emptyState(), filePath };
  try {
    const s = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!s || s.version !== CONVOS_STORE_VERSION || !Array.isArray(s.convos) ||
        s.convos.some((c) => !c || typeof c.id !== 'string' || typeof c.actor !== 'string' || typeof c.title !== 'string')) {
      throw new Error('invalid conversations store');
    }
    return { ok: true, state: s, filePath };
  } catch (e) {
    return { ok: false, error: 'conversations store 损坏：' + String((e && e.message) || e), filePath };
  }
}

// 与 memory.js transaction 同模式：O_EXCL 锁内「读最新 → 变换 → 原子写」；EEXIST=busy，不丢更新。
function transaction(fn) {
  const filePath = convosStorePath();
  try {
    return withFileLock(filePath, () => {
      const cur = readState();
      if (!cur.ok) return { ok: false, code: 'storage_error', message: cur.error };
      const r = fn(cur.state);
      if (!r.ok) return r;
      const w = persistStateAtomic(filePath, cur.state);
      return w.ok ? r : { ok: false, code: 'storage_error', message: w.message };
    });
  } catch (e) {
    return { ok: false, code: 'storage_error', message: (e && e.code === 'EEXIST') ? 'conversations store busy' : String((e && e.message) || e) };
  }
}

function listConvos(actor) {
  const cur = readState();
  if (!cur.ok) return { ok: false, code: 'storage_error', message: cur.error };
  const items = cur.state.convos
    .filter((c) => c.actor === actor)
    .slice()
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt }));
  return { ok: true, items };
}

// A2：把 messages.json 里有、convos.json 里没有的旁聊补进列表（历史会话回填的读取侧；幂等、不写盘）。
// 索引行优先（用户改过的标题/最近更新时间以索引为准）；messages 读失败只少补历史会话，不让列表整体失败。
function mergeMessageConversations(actor, items) {
  let derived = [];
  try {
    const side = createMessageStore().sideConversations({ actor });
    if (side.ok) derived = side.conversations;
  } catch (_) { /* 派生失败只影响历史会话补全，不阻断既有列表 */ }
  const known = new Set(items.map((c) => c.id));
  const merged = items.slice();
  for (const c of derived) {
    if (known.has(c.conversationId)) continue;
    merged.push({ id: c.conversationId, title: c.title, updatedAt: c.updatedAt });
  }
  return merged.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

function upsertConvo(actor, { id, title }) {
  if (typeof title !== 'string' || !title.trim()) return { ok: false, code: 'invalid_input', message: '标题必填' };
  const t = title.trim();
  if (t.length > CONVO_TITLE_MAX) return { ok: false, code: 'invalid_input', message: '标题最多 ' + CONVO_TITLE_MAX + ' 字' };
  if (id !== undefined && id !== null && id !== '' && typeof id !== 'string') return { ok: false, code: 'invalid_input', message: 'id 非法' };
  const nowMs = Date.now();
  return transaction((state) => {
    if (id) {
      const existing = state.convos.find((c) => c.actor === actor && c.id === id);
      if (existing) {
        existing.title = t;
        existing.updatedAt = nowMs;
        return { ok: true, created: false, item: { id: existing.id, title: existing.title, updatedAt: existing.updatedAt } };
      }
      // 带 id 但不存在：按前端本地 id 新建（保持两端 id 对齐）
      const conv = { id: id, actor, title: t, createdAt: nowMs, updatedAt: nowMs };
      state.convos.push(conv);
      return { ok: true, created: true, item: { id: conv.id, title: conv.title, updatedAt: conv.updatedAt } };
    }
    const conv = { id: 'conv-' + randomUUID(), actor, title: t, createdAt: nowMs, updatedAt: nowMs };
    state.convos.push(conv);
    return { ok: true, created: true, item: { id: conv.id, title: conv.title, updatedAt: conv.updatedAt } };
  });
}

function removeConvo(actor, id) {
  if (typeof id !== 'string' || !id) return { ok: false, code: 'invalid_input', message: 'id required' };
  return transaction((state) => {
    const before = state.convos.length;
    state.convos = state.convos.filter((c) => !(c.actor === actor && c.id === id));
    return { ok: true, removed: state.convos.length < before };
  });
}

export function GET(request) {
  return readForOwner(request, (actor) => {
    const r = listConvos(actor);
    if (!r.ok) throw new Error(r.message); // 读损坏 → 503 store.unavailable（fail-closed，不静默空列表）
    return { object: 'conversations', items: mergeMessageConversations(actor, r.items) };
  });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status });
  const { body } = parsed;
  const r = upsertConvo(session.actor, {
    id: typeof body.id === 'string' && body.id ? body.id : '',
    title: body.title,
  });
  if (!r.ok) {
    const status = r.code === 'storage_error' ? 503 : 400;
    const code = r.code === 'storage_error' ? 'demo.storage_error' : 'demo.invalid_input';
    return Response.json(errorBody(code, r.message), { status });
  }
  return Response.json({ object: 'conversation', item: r.item, created: r.created }, { headers: session.headers });
}

export function DELETE(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const url = new URL(request.url);
  const id = url.searchParams.get('id') || '';
  const r = removeConvo(session.actor, id);
  if (!r.ok) {
    const status = r.code === 'storage_error' ? 503 : 400;
    const code = r.code === 'storage_error' ? 'demo.storage_error' : 'demo.invalid_input';
    return Response.json(errorBody(code, r.message), { status });
  }
  // A2：索引行删掉后同步删该会话的原话——列表从 messages 派生，不删原话就会「删了又回来」（假删除）。
  // 主对话不可删（removeConversation 拒绝）；会话本来就不存在 → removed:false（与既有口径一致）。
  let messagesRemoved = false;
  if (id && id !== 'main') {
    let m;
    try { m = createMessageStore().removeConversation({ actor: session.actor, conversationId: id }); }
    catch (_) { m = null; }
    if (!m || !m.ok) {
      return Response.json(errorBody('demo.storage_error', (m && m.message) || '消息删除失败'), { status: 503, headers: session.headers });
    }
    messagesRemoved = !!m.removed;
  }
  return Response.json({ object: 'conversation-delete', removed: r.removed || messagesRemoved, id }, { headers: session.headers });
}
