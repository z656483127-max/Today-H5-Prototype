// 某份读进记忆的文件（cc 2026-12-09）：GET 原文 + 从它记下了哪些；DELETE 删文件，连它记下（且他没改过）的条目一起删。
import { ownerSession, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { getMemoryFile, deleteMemoryFile } from '@/server/tomorrow/application/memoryFiles';
import { errorBody } from '@/server/tomorrow/errorEnvelope';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const statusOf = (code) => ({ invalid_input: 400, not_found: 404 })[code] || 503;
const validId = (id) => typeof id === 'string' && /^mf-[0-9a-f-]{36}$/.test(id);

export async function GET(request, { params }) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const { fileId } = await params;
  if (!validId(fileId)) return Response.json(errorBody('memory_files.not_found', '没有这份文件'), { status: 404, headers: session.headers });
  const r = getMemoryFile(session.actor, fileId);
  if (!r.ok) return Response.json(errorBody('memory_files.' + r.code, r.message || r.code), { status: statusOf(r.code), headers: session.headers });
  return Response.json({ object: 'memory_file', ...r }, { headers: session.headers });
}

export async function DELETE(request, { params }) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const { fileId } = await params;
  if (!validId(fileId)) return Response.json(errorBody('memory_files.not_found', '没有这份文件'), { status: 404, headers: session.headers });
  const r = deleteMemoryFile(session.actor, fileId);
  if (!r.ok) return Response.json(errorBody('memory_files.' + r.code, r.message || r.code), { status: statusOf(r.code), headers: session.headers });
  return Response.json({ ok: true, object: 'memory_file.deleted', fileId: r.fileId, forgotten: r.forgotten }, { headers: session.headers });
}
