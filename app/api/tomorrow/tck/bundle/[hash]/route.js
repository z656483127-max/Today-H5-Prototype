import { ownerSession } from '@/server/tomorrow/ownerRead';
import { tckEnabled, readTckBundle } from '@/server/tomorrow/application/tckCards';

export const dynamic = 'force-dynamic';

// 只给归属人；非归属人与不存在同为 404。内容寻址不可变，但按人鉴权，故 private 缓存。
export async function GET(request, { params }) {
  if (!tckEnabled()) return new Response(null, { status: 404 });
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const { hash } = await params;
  const r = readTckBundle(session.actor, hash);
  if (r.status !== 200) return Response.json(r.body, { status: r.status, headers: session.headers });
  return new Response(r.zip, { status: 200, headers: { ...session.headers, 'Content-Type': 'application/zip',
    'Cache-Control': 'private, max-age=86400, immutable', 'X-Content-Type-Options': 'nosniff' } });
}
