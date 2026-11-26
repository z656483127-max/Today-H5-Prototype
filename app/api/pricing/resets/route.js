import { NextResponse } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';

export const dynamic = 'force-dynamic';

// EVIDENCE: A -- 实测 M6 /v1/pricing/resets => {items:[],totalCount:0,observedAt}
export async function GET() {
  const j = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'server', 'fixtures', 'pricing-resets.json'), 'utf8'));
  return NextResponse.json(j);
}
