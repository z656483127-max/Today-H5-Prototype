// 记忆完整变更记录（E3，2026-12-11，对齐 Today fullChangeLog）：GET → { items:[{at, kind, text, why, current}] }
// kind：create 新记 / update 改了 / nightly 夜间整理 / superseded 过时 / merged 合并 / task_done 任务带走 / restored 恢复 / topic 归类 / deleted 删了一条（不留原文）
// 注：本文件被测试直接 import（deps 注入可测），故用相对路径。
import { ownerSession } from '../../../../../server/tomorrow/ownerRead.js';
import { memoryChangeLogFor } from '../../../../../server/tomorrow/application/memoryTopics.js';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request, context = {}, deps = {}) {
  const session = (deps.ownerSession ?? ownerSession)(request);
  if (!session.ok) return session.response;
  const limit = Math.min(Math.max(Number(new URL(request.url).searchParams.get('limit')) || 100, 1), 500);
  return Response.json({ object: 'memoryChangeLog', items: (deps.log ?? memoryChangeLogFor)(session.actor, { limit }) }, { headers: { ...session.headers, 'Cache-Control': 'private, no-store' } });
}
