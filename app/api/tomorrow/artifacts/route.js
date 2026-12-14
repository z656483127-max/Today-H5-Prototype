// 工作域产物统一入口（2026-12-14 工作闭环契约）：
//   POST /api/tomorrow/artifacts  body=GenerationRequest {kind,template,title,projectId?,taskId?,conversationId?,requestKey?,sources?,userNotes?}
//        → 六步生成管线（workPipeline.generateWorkArtifact）→ 201 {object:'artifact', hash, filename, downloadUrl, previewUrl, docId?, docVersion?, template, gaps, sources}
//        → 幂等（requestKey 命中既有登记 → 200 + duplicate:true，不重复渲染/不建新版本）
//   GET  /api/tomorrow/artifacts?projectId=&taskId=&limit=  → owner 列产物（挂接只读：项目/任务详情可列「材料」）
// 归属：全部 owner 隔离（ownerSession/ownerWriteSession）；他人 taskId/projectId → 404；不落库失败不返回成功。
import { ownerSession, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { generateWorkArtifact, listOwnerArtifacts } from '@/server/tomorrow/generate/workPipeline';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function noStore(session) {
  return { ...session.headers, 'Cache-Control': 'private, no-store' };
}

export function GET(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const q = new URL(request.url).searchParams;
  const limitRaw = Number(q.get('limit'));
  const result = listOwnerArtifacts(session.actor, {
    projectId: q.get('projectId') || null,
    taskId: q.get('taskId') || null,
    limit: Number.isFinite(limitRaw) ? limitRaw : 50,
  });
  if (!result.ok) {
    return Response.json({ object: 'error', code: result.code || 'artifact.storage_error', message: result.message || '产物读不了' }, { status: result.status || 503, headers: noStore(session) });
  }
  return Response.json(result, { headers: noStore(session) });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: noStore(session) });
  const result = await generateWorkArtifact({ actor: session.actor, request: parsed.body });
  if (!result || result.ok !== true) {
    const status = (result && result.status) || 400;
    return Response.json(
      { object: 'error', ok: false, code: (result && result.code) || 'artifact.failed', message: (result && result.message) || '产物没生成成功', ...(result && result.gaps ? { gaps: result.gaps } : {}) },
      { status, headers: noStore(session) },
    );
  }
  const { ok, object, duplicate, ...body } = result;
  return Response.json({ object: object || 'artifact', ok: true, ...(duplicate ? { duplicate: true } : {}), ...body }, { status: duplicate ? 200 : 201, headers: noStore(session) });
}
