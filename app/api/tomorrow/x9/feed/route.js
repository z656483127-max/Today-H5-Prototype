import { NextResponse } from 'next/server';
import { ownerSession, ownerWriteSession, readForOwner } from '@/server/tomorrow/ownerRead';
import { getFeed, setFeedPrompt, saveFeedPosts, fetchFeedPosts, FEED_CACHE_MS } from '@/server/tomorrow/x9Feed';
import { errorBody } from '@/server/tomorrow/errorEnvelope';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// 动态版块端点（2026-12-01 改造：动态 = AI 资讯流，非事件日志）
// GET /api/tomorrow/x9/feed → {object:'x9Feed', prompt, posts, updatedAt}
//   缓存过期（30 分钟）或空 → 现场抓真实 RSS（失败显式 ok:false + message，不返回假资讯）
// POST /api/tomorrow/x9/feed {prompt?} → 保存版块指示（prompt），清空缓存
export async function GET(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const actor = session.actor;
  try {
    const cur = getFeed({ actor });
    if (!cur.ok) return Response.json(errorBody('demo.storage_error', '动态读取失败：' + cur.error), { status: 503, headers: session.headers });
    const fresh = cur.updatedAt && (Date.now() - cur.updatedAt) < FEED_CACHE_MS;
    if (fresh && cur.posts.length) {
      return Response.json({ object: 'x9Feed', prompt: cur.prompt, posts: cur.posts, updatedAt: cur.updatedAt, cached: true }, { headers: session.headers });
    }
    // 现场抓取（真实 RSS）
    const fetched = await fetchFeedPosts({ prompt: cur.prompt });
    if (!fetched.ok) {
      return Response.json({ object: 'x9Feed', ok: false, prompt: cur.prompt, posts: cur.posts, updatedAt: cur.updatedAt, message: fetched.message, errors: fetched.errors }, { headers: session.headers });
    }
    saveFeedPosts({ actor, posts: fetched.posts });
    return Response.json({ object: 'x9Feed', prompt: cur.prompt, posts: fetched.posts, updatedAt: Date.now(), cached: false, aiFiltered: !!fetched.aiFiltered }, { headers: session.headers });
  } catch (e) {
    return Response.json(errorBody('demo.storage_error', '动态生成失败：' + String((e && e.message) || e)), { status: 503, headers: session.headers });
  }
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  let body = {};
  try { body = await request.json(); } catch (e) { return Response.json(errorBody('demo.invalid_json', '无效 JSON'), { status: 400 }); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return Response.json(errorBody('demo.invalid_input', '请求必须为对象'), { status: 400 });
  }
  const prompt = typeof body.prompt === 'string' ? body.prompt : '';
  if (!prompt.trim()) return Response.json(errorBody('demo.invalid_input', 'prompt 不能为空'), { status: 400 });
  const r = setFeedPrompt({ actor: session.actor, prompt });
  if (!r.ok) return Response.json(errorBody('demo.storage_error', r.error), { status: 503, headers: session.headers });
  return Response.json({ object: 'x9Feed', ok: true, prompt: r.prompt, note: '版块指示已保存，下次生成按新指示筛选' }, { headers: session.headers });
}
