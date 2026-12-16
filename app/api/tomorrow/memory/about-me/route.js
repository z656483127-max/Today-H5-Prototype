// U9 read-only activity. Never reads or writes raw facts.
import { ownerSession } from '../../../../../server/tomorrow/ownerRead.js';
import { ownerActivity } from '../../../../../server/tomorrow/application/tasks.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request, context = {}, deps = {}) {
  const session = (deps.ownerSession ?? ownerSession)(request);
  if (!session.ok) return session.response;
  const raw = Number(new URL(request.url).searchParams.get('limit'));
  const limit = Math.min(Math.max(Number.isFinite(raw) && raw > 0 ? raw : 20, 1), 50);
  let items;
  try {
    items = (deps.aboutMe ?? ownerActivity)(session.actor, { limit });
  } catch {
    return Response.json({object:'error',code:'activity.unavailable',message:'暂时读不到任务或文件记录，请稍后重试。'},
      {status:503,headers:{...session.headers,'Cache-Control':'private, no-store'}});
  }
  return Response.json(
    { object: 'memoryAboutMe', items },
    { headers: { ...session.headers, 'Cache-Control': 'private, no-store' } },
  );
}
