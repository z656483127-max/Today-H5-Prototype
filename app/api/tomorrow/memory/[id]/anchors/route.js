// 记忆锚点读口（W3 · 2026-12-14）：GET /api/tomorrow/memory/:id/anchors
// 返回 { object:'memoryAnchors', fact, anchors:{sources,timeContext,versions,workRefs,why}, coverage:{sources,versions,workRefs,notes} }
// owner 隔离：只读本人 memory state；不存在或属于他人一律 404（不看别人的事实，避免存在性泄漏）。
// 注：本文件被测试直接 import（deps 注入可测），故用相对路径。
import { ownerSession } from '../../../../../../server/tomorrow/ownerRead.js';
import { memoryAnchorsFor } from '../../../../../../server/tomorrow/application/memoryAnchors.js';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ERR = {
  not_found: { status: 404, code: 'memory.not_found', message: '记忆不存在' },
  storage_error: { status: 503, code: 'memory.storage_error', message: '记忆锚点读取失败，请重试' },
  invalid_input: { status: 400, code: 'demo.invalid_input', message: '参数不合法' },
};

export async function GET(request, context = {}, deps = {}) {
  const session = (deps.ownerSession ?? ownerSession)(request);
  if (!session.ok) return session.response;
  const headers = { ...(session.headers || {}), 'Cache-Control': 'private, no-store' };
  try {
    const params = await (context.params || {});
    const id = typeof params.id === 'string' ? params.id : '';
    const result = (deps.anchors ?? memoryAnchorsFor)(session.actor, id);
    if (!result || result.ok !== true) {
      const e = ERR[result && result.code] || ERR.storage_error;
      return Response.json({ object: 'error', code: e.code, message: e.message }, { status: e.status, headers });
    }
    return Response.json(result.body, { status: 200, headers });
  } catch {
    return Response.json({ object: 'error', code: ERR.storage_error.code, message: ERR.storage_error.message }, { status: 503, headers });
  }
}
