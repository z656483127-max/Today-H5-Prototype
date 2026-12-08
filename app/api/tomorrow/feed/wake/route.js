import { NextResponse } from 'next/server';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { wakeTask, revokeWake } from '@/server/tomorrow/application/wakes';
import { errorBody } from '@/server/tomorrow/errorEnvelope';

export const dynamic = 'force-dynamic';

// judge4 J5 显式唤醒：「今天没说的」里点「现在就看」→ 当日该任务 keep（跳过四参数判断），次日恢复。
// POST {taskId} 唤醒；DELETE ?taskId= 撤回（可撤回，红线 5）。写端点走 ownerWriteSession（401/403/429 统一信封 + 限流）。
export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return NextResponse.json(parsed.error, { status: parsed.status });
  const { body } = parsed;
  const taskId = body && typeof body.taskId === 'string' ? body.taskId.trim() : '';
  if (!taskId) return NextResponse.json(errorBody('demo.invalid_input', 'taskId 不能为空'), { status: 400 });
  const result = wakeTask(session.actor, taskId);
  return NextResponse.json(result.body, { status: result.status, ...(result.status === 200 ? { headers: session.headers } : {}) });
}

export async function DELETE(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const taskId = String(new URL(request.url).searchParams.get('taskId') || '').trim();
  if (!taskId) return NextResponse.json(errorBody('demo.invalid_input', '缺 taskId'), { status: 400 });
  const result = revokeWake(session.actor, taskId);
  return NextResponse.json(result.body, { status: result.status, ...(result.status === 200 ? { headers: session.headers } : {}) });
}
