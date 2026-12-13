import fs from 'node:fs';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { readForOwner, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { persistStateAtomic } from '@/server/tomorrow/feedback';
import { withFileLock } from '@/server/tomorrow/fileLock';
import { errorBody } from '@/server/tomorrow/errorEnvelope';
import { conversationItemsForActor, mergeConversationItems } from '@/server/tomorrow/conversationsIndex';

export const dynamic = 'force-dynamic';

// X11 旁聊改名/删除后端：本机对话列表搬后端（前端 S.convs 仍是权威，后端是增强副本，同步失败不回写本机）。
//   GET    readForOwner → {object:'conversations', items:[{id,title,updatedAt}]}（只回该 actor，updatedAt 为 ms，按更新时间倒序）
//   POST   ownerWriteSession {id?,title} → 改名/新建：带 id 且已存在=改标题；带 id 但不存在=按该 id 新建（前端本地 id 搬过来，
//          保持两端 id 对齐，后续改名/删除才删得对）；不带 id=后端生成 id 新建。title 必填，≤100 字。
//   DELETE ownerWriteSession ?id= → 删除（按 actor 隔离；不存在返回 removed:false，不报错）
// 存储：最小 JSON 域 TOMORROW_CONVOS_PATH || STORE_DATA_DIR/convos.json（版本 1，按 actor 分区）。
//   原子写复用 feedback.persistStateAtomic（tmp+fsync+rename）+ .lock 简单互斥（busy 不丢更新）；损坏 fail-closed（不静默清空）。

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
        s.convos.some((c) => !c || typeof c.id !== 'string' || typeof c.actor !== 'string' || typeof c.title !== 'string' ||
          (c.hidden !== undefined && typeof c.hidden !== 'boolean'))) {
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
  const mine = cur.state.convos.filter((c) => c.actor === actor);
  const hiddenIds = mine.filter((c) => c.hidden === true).map((c) => c.id);
  const items = mine
    .filter((c) => c.hidden !== true)
    .slice()
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt }));
  return { ok: true, items, hiddenIds };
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
        existing.hidden = false; // R2：改名/重新创建 = 重新出现在列表
        existing.updatedAt = nowMs;
        return { ok: true, created: false, item: { id: existing.id, title: existing.title, updatedAt: existing.updatedAt } };
      }
      // 带 id 但不存在：按前端本地 id 新建（保持两端 id 对齐）
      const conv = { id: id, actor, title: t, createdAt: nowMs, updatedAt: nowMs, hidden: false };
      state.convos.push(conv);
      return { ok: true, created: true, item: { id: conv.id, title: conv.title, updatedAt: conv.updatedAt } };
    }
    const conv = { id: 'conv-' + randomUUID(), actor, title: t, createdAt: nowMs, updatedAt: nowMs };
    state.convos.push(conv);
    return { ok: true, created: true, item: { id: conv.id, title: conv.title, updatedAt: conv.updatedAt } };
  });
}

// R2（2026-12-13 DSH）：删除=从列表移除（持久隐藏标记），不清历史消息（Codex 交接单问题 2）。
// 列表读会把 messages.json 派生会话补回来；隐藏必须落盘，否则删完立刻又出现。改名/新消息重新创建时清除隐藏。
function removeConvo(actor, id) {
  if (typeof id !== 'string' || !id) return { ok: false, code: 'invalid_input', message: 'id required' };
  return transaction((state) => {
    const nowMs = Date.now();
    const existing = state.convos.find((c) => c.actor === actor && c.id === id);
    if (existing) {
      const wasHidden = existing.hidden === true;
      existing.hidden = true;
      existing.updatedAt = nowMs;
      return { ok: true, removed: !wasHidden, hidden: true };
    }
    state.convos.push({ id, actor, title: '', createdAt: nowMs, updatedAt: nowMs, hidden: true });
    return { ok: true, removed: true, hidden: true };
  });
}

export function GET(request) {
  return readForOwner(request, (actor) => {
    const r = listConvos(actor);
    if (!r.ok) throw new Error(r.message); // 读损坏 → 503 store.unavailable（fail-closed，不静默空列表）
    // P2 会话索引（infoflow 归属存储 A3）：正文在 messages.json、列表在 convos.json 双轨不同步。
    // 读时用 messages.json 派生补全（显式索引/人改标题优先）；派生读失败只退回显式索引，不把列表挂成 503。
    let items = r.items;
    const hidden = new Set(r.hiddenIds || []);
    try {
      const derived = conversationItemsForActor(actor);
      if (derived.ok) items = mergeConversationItems(items, derived.items).filter((c) => !hidden.has(c.id));
    } catch { /* messages 不可读时退回显式索引 */ }
    return { object: 'conversations', items };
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
  return Response.json({ object: 'conversation-delete', removed: r.removed, id }, { headers: session.headers });
}
