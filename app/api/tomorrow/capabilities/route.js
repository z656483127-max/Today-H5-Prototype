import { NextResponse } from 'next/server';
import { readForOwner } from '@/server/tomorrow/ownerRead';
import { listCapabilities, probeAll } from '@/server/tomorrow/application/capabilities';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// 能力部件状态读口（只读）：GET /api/tomorrow/capabilities
// 返回注册表清单 + 逐部件 probe（已接入/未接入如实标注）；用于全景页能力展示与判断层发现。
export async function GET(request) {
  return readForOwner(request, async () => {
    const list = listCapabilities();
    const probe = await probeAll();
    return {
      object: 'capabilities',
      items: list.map((c) => ({
        ...c,
        probe: (probe.items.find((p) => p.id === c.id) || { ok: false, detail: '未探测' }),
      })),
      allOk: probe.ok,
      note: '部件由 DSH 设计嫁接（契约统一：meta/probe/run/describe）；失败显式、不编造',
    };
  });
}
