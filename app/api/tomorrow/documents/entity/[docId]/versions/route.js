// D1 文档实体化 · 版本列表/新版本（L5）。
// GET  /api/tomorrow/documents/entity/:docId/versions → 版本列表（deleted → 410）
// POST /api/tomorrow/documents/entity/:docId/versions → 改正文生成新版本（format 不可改）
import { ownerSession, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { getDocument, updateDocument } from '@/server/tomorrow/documents/entityService';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ok = (data, status = 200, headers = {}) => Response.json({ ok: true, ...data }, { status, headers });
const err = (r, headers = {}) => Response.json({ object: 'error', code: r.code, message: r.message }, { status: r.status || 400, headers });

export function GET(request, { params }) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  return params.then(({ docId }) => {
    const result = getDocument({ owner: session.actor, docId });
    if (!result.ok) return err(result, session.headers);
    return ok({ object: 'tomorrow-document-versions', docId, versions: result.versions, currentVersion: result.doc.currentVersion }, 200, session.headers);
  });
}

export async function POST(request, { params }) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const { docId } = await params;
  const result = await updateDocument({ owner: session.actor, docId, body: parsed.body });
  if (!result.ok) return err(result, session.headers);
  return ok({ object: 'tomorrow-document', doc: result.doc, version: result.version, artifactHash: result.artifactHash, filename: result.filename }, 201, session.headers);
}
