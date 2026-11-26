import { NextResponse } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';

export const dynamic = 'force-dynamic';
export async function GET() {
  // EVIDENCE: A(结构) —— 实测端点存在；选项内容为 B 级保守枚举
  const fx = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'server/fixtures/card-feedback-options.json'), 'utf8'));
  return NextResponse.json(fx);
}
