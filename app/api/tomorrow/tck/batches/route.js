// GET /api/tomorrow/tck/batches?limit=N&cursor=C —— 往期简报批次（cc 2026-12-10 C2）。
// 开关 TCK_CARD 关 = 404 零读（不碰会话/存储）；开 = owner 会话 + 本人最近 N 批（按 dayKey+slot 分组成期）。
// 契约（稳定，cc 往期区按此渲染）：
//   200 {object:'tckBatches', limit, total, hasMore, nextCursor, items:[
//     {dayKey:'YYYY-MM-DD', slot:'morning'|'evening'|null, batchId, at, current, count,
//      cards:[{hash, cardId, title, why, kind, createdAt, hidden}]}]}
//   排序：at 倒序（最新一批在前）；同 at → dayKey 倒序，再 slot 晚→早。cards 按生成顺序（旧→新）。
//   分页：limit 默认 7、范围 1..50（超上限按 50）；下一页用 nextCursor 做 cursor 参数；nextCursor=null 表示到底。
//   错误：400 tck.invalid_limit / tck.invalid_cursor；401 未登录；404 tck.disabled；503 tck.store_error。
import { NextResponse } from 'next/server';
import { tckEnabled, defaultTckBundleStore } from '@/server/tck/feature.mjs';
import { readForOwner } from '@/server/tomorrow/ownerRead';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request) {
  return tckBatches(request);
}

export function tckBatches(request, deps = {}) {
  const enabled = deps.tckEnabled ?? tckEnabled;
  if (!enabled()) {
    return NextResponse.json({ object: 'error', code: 'tck.disabled' }, { status: 404, headers: { 'Cache-Control': 'private, no-store' } });
  }
  const params = new URL(request.url).searchParams;
  const limitRaw = params.get('limit');
  const cursorRaw = params.get('cursor');
  const read = deps.readForOwner ?? readForOwner;
  return read(request, (actor) => {
    const store = (deps.store ?? defaultTckBundleStore)();
    // 缺省/空 = 存储默认值；非数字（NaN）交给存储判 400，路由不另造口径
    const limit = limitRaw === null || limitRaw.trim() === '' ? undefined : Number(limitRaw);
    const cursor = cursorRaw === null || cursorRaw.trim() === '' ? null : cursorRaw.trim();
    let result;
    try { result = store.batches({ ownerId: actor, limit, cursor }); }
    catch { result = { ok: false, status: 503, code: 'tck.store_error' }; }
    if (!result?.ok) {
      return NextResponse.json({ object: 'error', code: result?.code ?? 'tck.store_error' }, { status: result?.status ?? 503 });
    }
    return { object: 'tckBatches', limit: result.limit, total: result.total, hasMore: result.hasMore, nextCursor: result.nextCursor, items: result.items };
  });
}
