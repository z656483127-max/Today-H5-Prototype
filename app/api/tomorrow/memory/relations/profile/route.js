// P1-F 关系人画像读口：GET /api/tomorrow/memory/relations/profile
// → { object:'memoryRelationProfile', people:[{name,aliases,relation,relations,depth,status,statusText,count,latestAt,topics,facts,omitted}],
//     unlinked:{count,omitted,facts}, counts:{...}, limits:{...}, rule, generatedAt }
// 只读、owner 作用域（actor 只从 session 取，不认 query/body 里的 owner）；默认不注入 prompt、不改 tier。
// 注：本文件被测试直接 import（deps 注入可测），故用相对路径（同 about-me/topics/stale 读口）。
import { ownerSession } from '../../../../../../server/tomorrow/ownerRead.js';
import { relationProfileFor } from '../../../../../../server/tomorrow/application/relationProfile.js';
import { errorBody } from '../../../../../../server/tomorrow/errorEnvelope.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function headersOf(session) {
  return { ...(session && session.headers ? session.headers : {}), 'Cache-Control': 'private, no-store' };
}

export function GET(request, context = {}, deps = {}) {
  const session = (deps.ownerSession ?? ownerSession)(request);
  if (!session || !session.ok) {
    if (session && session.response) return session.response;
    return Response.json(errorBody('demo.unauthorized', '请先登录'), { status: 401, headers: { 'Cache-Control': 'private, no-store' } });
  }
  const headers = headersOf(session);
  let r;
  try {
    r = (deps.relationProfile ?? relationProfileFor)(session.actor);
  } catch {
    r = { ok: false, code: 'storage_error', message: '关系画像读取失败，请重试' };
  }
  if (!r || r.ok === false) {
    return Response.json(errorBody('demo.storage_error', (r && r.message) || '关系画像读取失败，请重试'), { status: 503, headers });
  }
  const { ok: _ok, ...body } = r;
  return Response.json(body, { headers });
}
