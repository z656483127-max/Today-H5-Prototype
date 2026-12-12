import { NextResponse } from 'next/server';
import { verifyOwnerRequest, gateOwnerRequest, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { createProject, listProjectItems } from '@/server/tomorrow/application/projects';
import { errorBody } from '@/server/tomorrow/errorEnvelope';

export const dynamic = 'force-dynamic';

// 项目列表：只读门禁与 tasks 列表同口径（demo 单 owner / 账号模式 owner 分区）。
export async function GET(request) {
  const v = verifyOwnerRequest(request);
  const g = gateOwnerRequest(v);
  if (!g.ok) {
    return NextResponse.json(errorBody(g.code || (g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden'), g.error), { status: g.status });
  }
  const result = listProjectItems(v.actor);
  return NextResponse.json(result.body, { status: result.status, headers: { 'Cache-Control': 'private, no-store' } });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return NextResponse.json(parsed.error, { status: parsed.status, headers: session.headers });
  const result = createProject(session.actor, parsed.body);
  return NextResponse.json(result.body, { status: result.status, headers: session.headers });
}
