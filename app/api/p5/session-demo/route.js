import { NextResponse } from 'next/server';
import { issueSession } from '@/server/p5/auth';
export const dynamic = 'force-dynamic';

// 演示会话：仅 P5_SESSION_ALLOW_INSECURE=1（显式测试隔离）时签发 demo-operator
export async function POST() {
  if (process.env.P5_SESSION_ALLOW_INSECURE !== '1') {
    return NextResponse.json({ object: 'error', code: 'p5.insecure_disabled', message: 'P5_SESSION_ALLOW_INSECURE not enabled' }, { status: 403 });
  }
  const token = issueSession('demo-operator', { allowInsecure: true });
  if (!token) return NextResponse.json({ object: 'error', code: 'p5.no_secret', synthetic: true }, { status: 500 });
  return NextResponse.json({ object: 'session', data: { token, actor: 'demo-operator', note: '演示会话（insecure 测试隔离显式开启），非真实认证' } });
}