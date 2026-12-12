// D1 文档实体化 · 单版本读取（L5）。
// GET /api/tomorrow/documents/entity/:docId/versions/:v → 版本信息 + 下载信息
// 下载链接直接指向内容寻址产物；读取前用 readArtifact(owner, hash) 复检 owner（防跨账号拿文件）。
import { ownerSession } from '@/server/tomorrow/ownerRead';
import { getDocumentVersion } from '@/server/tomorrow/documents/entityService';
import { readArtifact } from '@/server/tomorrow/generate/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const err = (r, headers = {}) => Response.json({ object: 'error', code: r.code, message: r.message }, { status: r.status || 400, headers });

export async function GET(request, { params }) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const { docId, v } = await params;
  const result = getDocumentVersion({ owner: session.actor, docId, version: v });
  if (!result.ok) return err({ ...result, status: result.code === 'doc.gone' ? 410 : 404 }, session.headers);
  // owner 复检：产物必须属于同一个人
  const art = readArtifact(session.actor, result.version.artifactHash);
  if (!art || !art.ok) return err({ code: 'doc.artifact_missing', message: '产物不可读', status: 404 }, session.headers);
  return Response.json({
    ok: true,
    object: 'tomorrow-document-version',
    docId,
    version: result.version,
    downloadUrl: '/api/generate/v1/artifacts/' + encodeURIComponent(result.version.artifactHash) + '?dl=1',
  }, { status: 200, headers: session.headers });
}
