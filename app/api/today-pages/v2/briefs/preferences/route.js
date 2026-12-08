import { NextResponse } from 'next/server';
import { store } from '@/server/tomorrow/application/persistence';
import { legacyGlobalUnavailable } from '@/server/tomorrow/ownerRead';

export const dynamic = 'force-dynamic';
export async function GET() {
  // A1：偏好读写走全局 store（无 owner 参数），账号模式整路由 404。
  const gate = legacyGlobalUnavailable();
  if (gate) return gate;
  return NextResponse.json({ data: store.preferences.get() });
}
