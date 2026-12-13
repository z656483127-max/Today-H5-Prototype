// 后台任务（AGENT-ROLES §9）：本人的后台任务列表 / 停止。
// GET  /api/tomorrow/agent-tasks                      → 最近 20 个（进度步骤、结果、来源）
// POST /api/tomorrow/agent-tasks {action:'stop', taskId} → 停止一个在跑/排队的任务
// 新建只经主控对话（agent_task_create 工具），不开放直接建——派什么、怎么写说明由主控决定。
import { ownerSession, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { agentTaskService } from '@/server/tomorrow/application/agentTasks.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const STATUS = { 'agent_tasks.not_found': 404, 'agent_tasks.finished': 409, 'agent_tasks.bad_transition': 409, 'agent_tasks.invalid_input': 400, 'agent_tasks.busy': 503, 'agent_tasks.storage_error': 500 };
const error = (r, headers) => Response.json({ object: 'error', code: r.code || 'agent_tasks.failed', message: r.message || '后台任务暂时不可用' }, { status: STATUS[r.code] || 500, headers });

export function GET(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const svc = agentTaskService();
  const r = svc.list({ actor: session.actor, limit: 20 });
  if (!r.ok) return error(r, session.headers);
  return Response.json({ object: 'list', enabled: svc.enabled(session.actor), items: r.items }, { headers: session.headers });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const { action, taskId } = parsed.body;
  if (action !== 'stop' || typeof taskId !== 'string' || !/^at-[a-f0-9]{12}$/.test(taskId)) {
    return error({ code: 'agent_tasks.invalid_input', message: '只支持 {action:"stop", taskId}' }, session.headers);
  }
  const r = agentTaskService().stop({ actor: session.actor, taskId });
  if (!r.ok) return error(r, session.headers);
  return Response.json({ object: 'agent_task', task: r.task }, { headers: session.headers });
}
