// 记忆时效对他可见（cc 2026-12-10）：GET 可能已经变了的条目（进行中的事说过太久 / 日子已过）；
// POST {factId, still:true} → 还在（刷新说过的时间）；{factId, still:false} → 不做了（失效不删除，「已过时」里可撤回）
// 注：本文件被测试直接 import（deps 注入可测），故用相对路径。
import { ownerSession, ownerWriteSession } from '../../../../../server/tomorrow/ownerRead.js';
import { staleMemoryFor, answerStale } from '../../../../../server/tomorrow/application/memoryStale.js';
import { parseJsonObject } from '../../../../../server/tomorrow/parseJsonObject.js';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request, context = {}, deps = {}) {
  const session = (deps.ownerSession ?? ownerSession)(request);
  if (!session.ok) return session.response;
  return Response.json({ object: 'staleMemory', items: (deps.list ?? staleMemoryFor)(session.actor) }, { headers: { ...session.headers, 'Cache-Control': 'private, no-store' } });
}
export async function POST(request, context = {}, deps = {}) {
  const session = (deps.ownerWriteSession ?? ownerWriteSession)(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const { factId, still } = parsed.body;
  if (typeof factId !== 'string' || typeof still !== 'boolean') return Response.json({ object: 'error', code: 'stale.invalid_input', message: 'factId 与 still(true/false) 必填' }, { status: 400, headers: session.headers });
  const r = (deps.answer ?? answerStale)(session.actor, factId, still);
  if (!r.ok) return Response.json({ object: 'error', code: 'stale.' + (r.code || 'storage_error'), message: r.message || '没记上' }, { status: r.code === 'not_found' ? 404 : 503, headers: session.headers });
  return Response.json({ object: 'staleMemory', ok: true, factId, still }, { headers: session.headers });
}
