import { NextResponse } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';
import { actorIdentity, legacyAccountActor } from '@/server/tomorrow/legacyAccountView';

export const dynamic = 'force-dynamic';

// EVIDENCE: A -- 实测 /v1/users/me（id/preferredName/avatarUrl...）
// P0 G1：账号模式只返回 session.actor 自己的身份；owner header 不一致 403；无 session 401。
export async function GET(request) {
  const scoped = legacyAccountActor(request);
  if (scoped.response) return scoped.response;
  if (!scoped.demo) return NextResponse.json(actorIdentity(scoped), { headers: { 'cache-control': 'private, no-store' } });
  const j = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'server', 'fixtures', 'users-me.json'), 'utf8'));
  return NextResponse.json(j);
}
