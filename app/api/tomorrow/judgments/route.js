// 判断留痕读口（W3 · 2026-12-14）：GET /api/tomorrow/judgments?limit=&kind=
// 只读归集本人已落盘的真实判断记录（memory/task/event/artifact/claim/verifier/route），按时间倒序；owner 隔离。
// kind 白名单直接跟随 application/judgments.js 的 JUDGMENT_KINDS（P1-E 起含 route / claim / artifact 新留痕）。
// 返回 { object:'judgments', kind, limit, total, count, counts, items:[{at,kind,summary,refs,basis,source}], limitations, generatedAt }
// 注：本文件被测试直接 import（deps 注入可测），故用相对路径。
import { ownerSession } from '../../../../server/tomorrow/ownerRead.js';
import { collectJudgments, JUDGMENT_KINDS } from '../../../../server/tomorrow/application/judgments.js';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request, context = {}, deps = {}) {
  const session = (deps.ownerSession ?? ownerSession)(request);
  if (!session.ok) return session.response;
  const headers = { ...(session.headers || {}), 'Cache-Control': 'private, no-store' };
  try {
    const url = new URL(request.url);
    const sp = url.searchParams;
    const rawKind = sp.get('kind');
    const kind = rawKind && rawKind.trim() ? rawKind.trim() : null;
    if (kind && !JUDGMENT_KINDS.includes(kind)) {
      return Response.json({ object: 'error', code: 'demo.invalid_input', message: 'kind 必须是 ' + JUDGMENT_KINDS.join(' / ') }, { status: 400, headers });
    }
    const rawLimit = sp.get('limit');
    const limit = rawLimit != null && rawLimit !== '' && Number.isFinite(Number(rawLimit)) ? Number(rawLimit) : undefined;
    const result = (deps.judgments ?? collectJudgments)(session.actor, { kind, limit });
    if (!result || result.ok !== true) {
      const status = result && result.code === 'invalid_input' ? 400 : 503;
      return Response.json({ object: 'error', code: status === 400 ? 'demo.invalid_input' : 'demo.storage_error', message: (result && result.message) || '判断留痕读取失败，请重试' }, { status, headers });
    }
    return Response.json(result.body, { status: 200, headers });
  } catch {
    return Response.json({ object: 'error', code: 'demo.storage_error', message: '判断留痕读取失败，请重试' }, { status: 503, headers });
  }
}
