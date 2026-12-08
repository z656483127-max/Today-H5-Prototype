import { NextResponse } from 'next/server';
import { store } from '@/server/tomorrow/application/persistence';
import { legacyGlobalUnavailable } from '@/server/tomorrow/ownerRead';

export const dynamic = 'force-dynamic';
export async function GET() {
  // A1：feature_flags 为全局配置表（无 owner）；不是个人数据，但同样属遗留全局接口 → 账号模式 404。
  const gate = legacyGlobalUnavailable();
  if (gate) return gate;
  return NextResponse.json({ data: { items: store.flags.list(), attributes: { appEnv: 'local', appRegion: 'cn', appStage: 'baseline', appLane: 'baseline' } } });
}
