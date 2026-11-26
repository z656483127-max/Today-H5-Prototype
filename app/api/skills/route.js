import { NextResponse } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';

export const dynamic = 'force-dynamic';

// EVIDENCE: A -- 实测 /v1/skills => {object:"list", data:[{name,description,displaySourceName,enabled,canDisable,canDelete,showHowItWorks,...}]}
export async function GET() {
  const j = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'server', 'fixtures', 'skills.json'), 'utf8'));
  return NextResponse.json(j);
}
