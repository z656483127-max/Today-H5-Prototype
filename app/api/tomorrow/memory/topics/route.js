// 记忆主题分组 + 目标（记忆成熟度 #3，2026-12-11）：GET → { goals, groups:[{topic,count}], byFact }
// 注：本文件被测试直接 import（deps 注入可测），故用相对路径。
import { ownerSession } from '../../../../../server/tomorrow/ownerRead.js';
import { memoryTopicsFor } from '../../../../../server/tomorrow/application/memoryTopics.js';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request, context = {}, deps = {}) {
  const session = (deps.ownerSession ?? ownerSession)(request);
  if (!session.ok) return session.response;
  return Response.json({ object: 'memoryTopics', ...(deps.topics ?? memoryTopicsFor)(session.actor) }, { headers: { ...session.headers, 'Cache-Control': 'private, no-store' } });
}
