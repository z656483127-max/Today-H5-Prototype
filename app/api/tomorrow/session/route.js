import { NextResponse } from 'next/server';
import { issueSession } from '@/server/p5/auth';
import { expectedActor } from '@/server/tomorrow/actor';
import { authnEnabled } from '@/server/tomorrow/authn';

export const dynamic = 'force-dynamic';

// 受限演示会话：仅 TOMORROW_DEMO_SESSION=1（本机演示/隔离实例）签发；actor 由服务端配置确定
export async function POST() {
  if (authnEnabled() || process.env.TOMORROW_DEMO_SESSION !== '1') {
    return NextResponse.json({ object: 'error', code: 'demo.session_disabled', message: '演示会话未启用' }, { status: 403 });
  }
  const actor = expectedActor();
  const token = issueSession(actor);
  if (!token) return NextResponse.json({ object: 'error', code: 'demo.session_unavailable', message: '缺少 P5_SESSION_SECRET' }, { status: 503 });
  return NextResponse.json({ object: 'demo_session', actor, token, synthetic: true });
}
