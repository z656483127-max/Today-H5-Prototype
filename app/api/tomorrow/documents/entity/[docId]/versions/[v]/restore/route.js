// D1 文档实体化 · 恢复版本（L5）。
// POST /api/tomorrow/documents/entity/:docId/versions/:v/restore → append-only 生成新版本（内容复刻 v），note=restoredFrom=v
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { restoreVersion } from '@/server/tomorrow/documents/entityService';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const err = (r, headers = {}) => Response.json({ object: 'error', code: r.code, message: r.message }, { status: r.status || 400, headers });

export async function POST(request, { params }) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  let body = {};
  try {
    const clone = request.clone();
    const parsed = await parseJsonObject(clone);
    if (parsed.ok) body = parsed.body;
  } catch { body = {}; }
  const { docId, v } = await params;
  const result = restoreVersion({ owner: session.actor, docId, version: v, body });
  if (!result.ok) return err(result, session.headers);
  return Response.json({ ok: true, object: 'tomorrow-document', doc: result.doc, version: result.version, restoredFrom: result.restoredFrom }, { status: 201, headers: session.headers });
}
