// 撤回还没发出的对话附件（cc 2026-12-10 复盘补洞：输入框点 × 以前只撤前端，服务端全文要留到 7 天过期）
// 注：本文件被 server/tomorrow/chat-files.test.mjs 直接 import（deps 注入可测），故用相对路径。
import { ownerWriteSession } from '../../../../../../server/tomorrow/ownerRead.js';
import { removeChatFile } from '../../../../../../server/tomorrow/application/chatFiles.js';
import { errorBody } from '../../../../../../server/tomorrow/errorEnvelope.js';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function DELETE(request, context = {}, deps = {}) {
  const session = (deps.ownerWriteSession ?? ownerWriteSession)(request);
  if (!session.ok) return session.response;
  const params = await (context && context.params);
  const r = (deps.removeChatFile ?? removeChatFile)(session.actor, params && params.id);
  if (!r.ok) return Response.json(errorBody('chat_files.' + r.code, r.message || r.code), { status: r.code === 'in_use' ? 409 : r.code === 'invalid_input' ? 400 : 503, headers: session.headers });
  return Response.json({ ok: true, removed: !!r.removed }, { headers: session.headers });
}
