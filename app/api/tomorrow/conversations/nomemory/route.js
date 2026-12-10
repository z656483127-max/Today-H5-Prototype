// 「这次聊天不记」开关（服务端为准，cc 2026-12-10）：GET 列出开着的会话；POST {conversationId, on} 开/关
// 注：本文件被 server/tomorrow/privacy-nomemory.test.mjs 直接 import（deps 注入可测），故用相对路径。
import { ownerSession, ownerWriteSession } from '../../../../../server/tomorrow/ownerRead.js';
import { listNoMemory, toggleNoMemory } from '../../../../../server/tomorrow/application/userControls.js';
import { parseJsonObject } from '../../../../../server/tomorrow/parseJsonObject.js';
import { errorBody } from '../../../../../server/tomorrow/errorEnvelope.js';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request, context = {}, deps = {}) {
  const session = (deps.ownerSession ?? ownerSession)(request);
  if (!session.ok) return session.response;
  return Response.json({ object: 'nomemory', items: (deps.list ?? listNoMemory)(session.actor) }, { headers: { ...session.headers, 'Cache-Control': 'private, no-store' } });
}
export async function POST(request, context = {}, deps = {}) {
  const session = (deps.ownerWriteSession ?? ownerWriteSession)(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const r = (deps.set ?? toggleNoMemory)(session.actor, typeof parsed.body.conversationId === 'string' ? parsed.body.conversationId : 'main', parsed.body.on === true);
  if (!r.ok) return Response.json(errorBody('nomemory.' + r.code, r.message), { status: r.code === 'invalid_input' ? 400 : 503, headers: session.headers });
  return Response.json({ object: 'nomemory', ...r }, { headers: session.headers });
}
