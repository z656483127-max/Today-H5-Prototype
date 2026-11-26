import { NextResponse } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';

export const dynamic = 'force-dynamic';

// EVIDENCE: A -- 形状对齐实测 /v1/health/overview（含 metricCount/enableHealthReport/sections.keySignals）
export async function GET() {
  const j = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'server', 'fixtures', 'health-overview.json'), 'utf8'));
  return NextResponse.json(j);
}
