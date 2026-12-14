// 记忆质量读口（W3 · 2026-12-14）：GET /api/tomorrow/memory/quality（owner 隔离、只读、确定性、零模型调用）
// 返回 { object:'memoryQuality', total, themed, unlabeled, unlabeledRatio, types, pendingCount, duplicateGroups, mergeCandidates, topicRules, active, notes }
// 注：本文件被测试直接 import（deps 注入可测），故用相对路径。
import { ownerSession } from '../../../../../server/tomorrow/ownerRead.js';
import { memoryQualityFor } from '../../../../../server/tomorrow/application/memoryQuality.js';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request, context = {}, deps = {}) {
  const session = (deps.ownerSession ?? ownerSession)(request);
  if (!session.ok) return session.response;
  const headers = { ...(session.headers || {}), 'Cache-Control': 'private, no-store' };
  try {
    const result = (deps.quality ?? memoryQualityFor)(session.actor);
    if (!result || result.ok !== true) {
      const status = result && result.code === 'invalid_input' ? 400 : 503;
      return Response.json({ object: 'error', code: status === 400 ? 'demo.invalid_input' : 'memory.storage_error', message: (result && result.message) || '记忆质量统计失败，请重试' }, { status, headers });
    }
    return Response.json(result.body, { status: 200, headers });
  } catch {
    return Response.json({ object: 'error', code: 'memory.storage_error', message: '记忆质量统计失败，请重试' }, { status: 503, headers });
  }
}
