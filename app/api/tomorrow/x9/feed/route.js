import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { NextResponse } from 'next/server';
import { ownerSession, ownerWriteSession, readForOwner } from '@/server/tomorrow/ownerRead';
import { getFeed, setFeedPrompt, saveFeedPosts, fetchFeedPosts, describeFeedPrompt, FEED_CACHE_MS, DEFAULT_FEED_PROMPT } from '@/server/tomorrow/x9Feed';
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
    // A5/G6：如实暴露版块指示解析结果（主题/关键词/是否真个性化），缓存命中与现场抓取同字段。
    const plan = describeFeedPrompt(cur.prompt);
    const meta = { personalized: plan.personalized, topic: plan.topic, mode: plan.mode, keywords: plan.keywords, aiFiltered: plan.mode === 'ai',
      customPrompt: String(cur.prompt || '').trim() !== DEFAULT_FEED_PROMPT };
    const fresh = cur.updatedAt && (Date.now() - cur.updatedAt) < FEED_CACHE_MS;
    if (fresh && cur.posts.length) {
      return Response.json({ object: 'x9Feed', prompt: cur.prompt, posts: cur.posts, updatedAt: cur.updatedAt, cached: true, ...meta }, { headers: session.headers });
    }
    // 现场抓取（真实 RSS）
    const fetched = await fetchFeedPosts({ prompt: cur.prompt });
    if (!fetched.ok) {
      return Response.json({ object: 'x9Feed', ok: false, prompt: cur.prompt, posts: cur.posts, updatedAt: cur.updatedAt, message: fetched.message, errors: fetched.errors, ...meta, ...(fetched.empty ? { empty: true } : {}) }, { headers: session.headers });
    }
    saveFeedPosts({ actor, posts: fetched.posts });
    return Response.json({
      object: 'x9Feed', prompt: cur.prompt, posts: fetched.posts, updatedAt: Date.now(), cached: false,
      personalized: fetched.personalized, topic: fetched.topic, mode: fetched.mode, keywords: fetched.keywords,
      aiFiltered: !!fetched.aiFiltered, fetchedCount: fetched.fetchedCount, matchedCount: fetched.matchedCount,
      customPrompt: String(cur.prompt || '').trim() !== DEFAULT_FEED_PROMPT,
      ...(fetched.empty ? { empty: true, message: fetched.message } : {}),
    }, { headers: session.headers });
  } catch (e) {
    return Response.json(errorBody('demo.storage_error', '动态生成失败：' + String((e && e.message) || e)), { status: 503, headers: session.headers });
  }
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const { body } = parsed;
  const prompt = typeof body.prompt === 'string' ? body.prompt : '';
  if (!prompt.trim()) return Response.json(errorBody('demo.invalid_input', 'prompt 不能为空'), { status: 400 });
  const r = setFeedPrompt({ actor: session.actor, prompt });
  if (!r.ok) return Response.json(errorBody('demo.storage_error', r.error), { status: 503, headers: session.headers });
  return Response.json({ object: 'x9Feed', ok: true, prompt: r.prompt, note: '版块指示已保存，下次生成按新指示筛选' }, { headers: session.headers });
}
