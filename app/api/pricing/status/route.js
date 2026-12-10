import { NextResponse } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';
import { actorIdentity, legacyAccountActor, pricingStatus } from '@/server/tomorrow/legacyAccountView';

export const dynamic = 'force-dynamic';

// EVIDENCE: A -- 数据来自实测响应 fixture（只读参考数据，不入用户库）
// P0 G1：账号模式返回中性 free 状态；不再把 george 的 Pro/用量返回给其他账号。
export async function GET(request) {
  const scoped = legacyAccountActor(request);
  if (scoped.response) return scoped.response;
  if (!scoped.demo) {
    return NextResponse.json(pricingStatus(actorIdentity(scoped)), { headers: { 'cache-control': 'private, no-store' } });
  }
  const j = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'server', 'fixtures', 'pricing-status.json'), 'utf8'));
  return NextResponse.json(j);
}
