import { NextResponse } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';

export const dynamic = 'force-dynamic';

// EVIDENCE: A -- 实测 /v1/agent-indicator => {status:"idle",tasks:[],phoneCall:null,ts}
export async function GET() {
  const j = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'server', 'fixtures', 'agent-indicator.json'), 'utf8'));
  return NextResponse.json({ ...j, ts: new Date().toISOString() });
}
