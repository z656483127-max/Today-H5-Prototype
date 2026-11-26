import { NextResponse } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';

export const dynamic = 'force-dynamic';

// EVIDENCE: A -- 实测 GET /v1/growth/invitations/me/link（M7 有界 GET 扫描，已保存原始响应）
export async function GET() {
  const j = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'server', 'fixtures', 'invitations-me-link.json'), 'utf8'));
  return NextResponse.json(j);
}
