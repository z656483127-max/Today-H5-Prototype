import { NextResponse } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';
import { actorIdentity, agentProfile, legacyAccountActor } from '@/server/tomorrow/legacyAccountView';

export const dynamic = 'force-dynamic';

// EVIDENCE: A -- 数据来自实测响应 fixture（只读参考数据，不入用户库）
// P0 G1：账号模式只返回 session.actor 自己的空助理档案，不再泄露 george 的默认助理。
export async function GET(request) {
  const scoped = legacyAccountActor(request);
  if (scoped.response) return scoped.response;
  if (!scoped.demo) {
    return NextResponse.json(agentProfile(actorIdentity(scoped)), { headers: { 'cache-control': 'private, no-store' } });
  }
  const j = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'server', 'fixtures', 'agent.json'), 'utf8'));
  return NextResponse.json(j);
}
