import { NextResponse } from 'next/server';
import { store } from '@/server/store';

export const dynamic = 'force-dynamic';

// OWN 只读投影适配：字段仅取 /api/tasks 列表已证实字段；非 Today 详情响应还原
// 缺省说明：pending_user_answer 等 Today 详情独有字段 = UNKNOWN，不在此投影中
export async function GET(request, context) {
  const { taskId } = await context.params;
  const all = store.tasks.list({ limit: 200 });
  const t = all.find((x) => x.id === taskId);
  if (!t) {
    return NextResponse.json({ object: 'error', code: 'task.not_found', message: 'task not found' }, { status: 404 });
  }
  return NextResponse.json({ object: 'task', data: t });
}