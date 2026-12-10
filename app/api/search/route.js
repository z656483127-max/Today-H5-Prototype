import { NextResponse } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';
import { actorIdentity, legacyAccountActor, searchResults } from '@/server/tomorrow/legacyAccountView';

export const dynamic = 'force-dynamic';

// EVIDENCE: A -- 实测 GET /v1/search（M7 有界 GET 扫描，已保存原始响应）
// P0 G1：账号模式只返回 session.actor 的空结果，不再把 george 的搜索历史返回给其他账号。
export async function GET(request) {
  const scoped = legacyAccountActor(request);
  if (scoped.response) return scoped.response;
  if (!scoped.demo) {
    return NextResponse.json(searchResults(actorIdentity(scoped)), { headers: { 'cache-control': 'private, no-store' } });
  }
  const j = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'server', 'fixtures', 'search.json'), 'utf8'));
  return NextResponse.json(j);
}
