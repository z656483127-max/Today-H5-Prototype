// D1 文档实体化 · 文档列表/新建（2026-12-12 DSH，L5）。
// GET  /api/tomorrow/documents/entity → 当前账号文档列表（按 docId 聚合，默认 active）
// POST /api/tomorrow/documents/entity → 新建文档（渲染 v1）：{format,title,markdown}
// 鉴权：读 ownerSession / 写 ownerWriteSession（与 habits/events 同口径）；错误信封 {object:'error',code,message}。
import { ownerSession, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { createDocument, listDocuments } from '@/server/tomorrow/documents/entityService';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ok = (data, status = 200, headers = {}) => Response.json({ ok: true, ...data }, { status, headers });
const err = (r, headers = {}) => Response.json({ object: 'error', code: r.code, message: r.message }, { status: r.status || 400, headers });

export function GET(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const url = new URL(request.url);
  const status = url.searchParams.get('status') || 'active';
  const result = listDocuments({ owner: session.actor, status });
  if (!result.ok) return err({ ...result, status: 400 }, session.headers);
  return ok({ object: 'tomorrow-documents', items: result.items, count: result.count }, 200, session.headers);
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const result = await createDocument({ owner: session.actor, body: parsed.body });
  if (!result.ok) return err(result, session.headers);
  return ok({ object: 'tomorrow-document', doc: result.doc, version: result.version, artifactHash: result.artifactHash, filename: result.filename }, 201, session.headers);
}
