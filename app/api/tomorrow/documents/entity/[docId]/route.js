// D1 文档实体化 · 文档详情/改名归档/软删（L5）。
// GET    /api/tomorrow/documents/entity/:docId → 详情 + 版本列表（deleted → 410）
// PATCH  /api/tomorrow/documents/entity/:docId → {title?} 改名 / {status?} 归档（冲突 409）
// DELETE /api/tomorrow/documents/entity/:docId → 软删（deleted 终态）
import { ownerSession, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { deleteDocument, getDocument, patchDocument } from '@/server/tomorrow/documents/entityService';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ok = (data, status = 200, headers = {}) => Response.json({ ok: true, ...data }, { status, headers });
const err = (r, headers = {}) => Response.json({ object: 'error', code: r.code, message: r.message }, { status: r.status || 400, headers });

export async function GET(request, { params }) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const { docId } = await params;
  const result = getDocument({ owner: session.actor, docId });
  if (!result.ok) return err(result, session.headers);
  return ok({ object: 'tomorrow-document', doc: result.doc, versions: result.versions }, 200, session.headers);
}

export async function PATCH(request, { params }) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const { docId } = await params;
  const result = patchDocument({ owner: session.actor, docId, body: parsed.body });
  if (!result.ok) return err(result, session.headers);
  return ok({ object: 'tomorrow-document', doc: result.doc }, 200, session.headers);
}

export async function DELETE(request, { params }) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const { docId } = await params;
  const result = deleteDocument({ owner: session.actor, docId });
  if (!result.ok) return err(result, session.headers);
  return ok({ object: 'tomorrow-document', doc: result.doc }, 200, session.headers);
}
