// GET /api/tomorrow/proactive/inbox —— 读本账号「该说的话」（主动队列）。
//   用户打开 App / 明天页加载时调用；默认读后标记已读（可 ?peek=1 只看不读）。
import { NextResponse } from 'next/server';
import { readForOwner } from '@/server/tomorrow/ownerRead';
import { listProactive, countProactive } from '@/server/tomorrow/application/proactiveGateway';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request) {
  return readForOwner(request, (actor) => {
    const peeking = new URL(request.url).searchParams.get('peek') === '1';
    const r = listProactive(actor, { markRead: !peeking });
    if (!r.ok) {
      return NextResponse.json({ object: 'error', code: r.code || 'proactive_queue.storage_error', message: r.message || '主动队列不可读' }, { status: 503 });
    }
    const c = countProactive(actor);
    return {
      object: 'proactive-inbox',
      items: r.items,
      count: r.items.length,
      unread: (c && c.count) || 0,
      rule: '主动开口（App 内）：来自心跳判断的「该说的话」，不是系统推送',
    };
  });
}
