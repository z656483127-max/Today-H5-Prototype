import { NextResponse } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';

export const dynamic = 'force-dynamic';

// EVIDENCE: A -- 数据来自实测响应 fixture（只读参考数据，不入用户库）
export async function GET() {
  const j = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'server', 'fixtures', 'pricing-status.json'), 'utf8'));
  return NextResponse.json(j);
}
