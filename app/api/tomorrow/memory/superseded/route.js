// 记忆页「已过时」（cc 2026-12-08，M1 配套）：GET 列出被新说法取代的事实与依据；POST {factId} =「还是旧的对」撤回。
import { ownerSession, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { ownerMemory } from '@/server/tomorrow/application/memory';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const STATUS = { invalid_input: 400, not_found: 404, forbidden: 403, storage_error: 503 };

export function GET(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const r = ownerMemory(session.actor).listSuperseded();
  return Response.json(r, { status: r.ok ? 200 : STATUS[r.code] || 500, headers: session.headers });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const id = parsed.body.factId;
  if (typeof id !== 'string' || !id) return Response.json({ ok: false, code: 'invalid_input', message: 'factId required' }, { status: 400, headers: session.headers });
  const r = ownerMemory(session.actor).restoreSuperseded(id);
  return Response.json(r, { status: r.ok ? 200 : STATUS[r.code] || r.status || 500, headers: session.headers });
}
