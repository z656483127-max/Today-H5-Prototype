import { NextResponse } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';
import { actorIdentity, legacyAccountActor, messagesList } from '@/server/tomorrow/legacyAccountView';

export const dynamic = 'force-dynamic';

// EVIDENCE: A -- 实测 GET /v1/messages（M7 有界 GET 扫描，已保存原始响应）
// P0 G1：账号模式只返回 session.actor 的空列表（该遗留接口无 owner 历史表），
// 不再把 george 的完整私聊 fixture 返回给任一登录账号。
export async function GET(request) {
  const scoped = legacyAccountActor(request);
  if (scoped.response) return scoped.response;
  if (!scoped.demo) {
    return NextResponse.json(messagesList(actorIdentity(scoped)), { headers: { 'cache-control': 'private, no-store' } });
  }
  const j = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'server', 'fixtures', 'messages.json'), 'utf8'));
  return NextResponse.json(j);
}
