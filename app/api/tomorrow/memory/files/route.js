// 文件读进记忆（cc 2026-12-09，对齐 Today「添加与你有关的文件 / 正在分析文件…」）：
// GET 列出他上传的文件（状态 reading/done/failed、记下几条）；POST {name, text} 上传一份纯文本，后台读进记忆（写明的直接记、推断进待确认）。
import { ownerSession, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { listMemoryFiles, addMemoryFile } from '@/server/tomorrow/application/memoryFiles';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { errorBody } from '@/server/tomorrow/errorEnvelope';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const statusOf = (code) => ({ invalid_input: 400, disabled: 403, limit: 409, not_found: 404 })[code] || 503;

export function GET(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const r = listMemoryFiles(session.actor);
  if (!r.ok) return Response.json(errorBody('memory_files.' + r.code, r.message || r.code), { status: statusOf(r.code), headers: session.headers });
  return Response.json({ ok: true, object: 'list', items: r.items }, { headers: session.headers });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request, { maxBytes: 512 * 1024 });
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const r = addMemoryFile(session.actor, { name: parsed.body.name, text: parsed.body.text });
  if (!r.ok) return Response.json(errorBody('memory_files.' + r.code, r.message || r.code), { status: statusOf(r.code), headers: session.headers });
  return Response.json({ ok: true, object: 'memory_file', file: r.file }, { status: 202, headers: session.headers });
}
