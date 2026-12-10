import { NextResponse } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';
import { actorIdentity, legacyAccountActor, profileStats } from '@/server/tomorrow/legacyAccountView';

export const dynamic = 'force-dynamic';

// EVIDENCE: A -- 实测 /v1/bff/profile?diaryLimit=7 => {schemaVersion,me,sections,counters,degraded}
// P0 G1：账号模式只返回 session.actor 自己的空档案统计；不再读 george 的全局 fixture。
export async function GET(request) {
  const scoped = legacyAccountActor(request);
  if (scoped.response) return scoped.response;
  if (!scoped.demo) {
    return NextResponse.json(profileStats(actorIdentity(scoped)), { headers: { 'cache-control': 'private, no-store' } });
  }
  const j = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'server', 'fixtures', 'bff-profile.json'), 'utf8'));
  return NextResponse.json(j);
}
