import { NextResponse } from 'next/server';
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { deleteProject, updateProject } from '@/server/tomorrow/application/projects';

export const dynamic = 'force-dynamic';

export async function PATCH(request, { params }) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return NextResponse.json(parsed.error, { status: parsed.status, headers: session.headers });
  const { projectId } = await params;
  const result = updateProject(session.actor, String(projectId || ''), parsed.body);
  return NextResponse.json(result.body, { status: result.status, headers: session.headers });
}

// 删除项目：任务不级联删除，只清归属（应用层/存储层事务保证）。
export async function DELETE(request, { params }) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const { projectId } = await params;
  const result = deleteProject(session.actor, String(projectId || ''));
  return NextResponse.json(result.body, { status: result.status, headers: session.headers });
}
