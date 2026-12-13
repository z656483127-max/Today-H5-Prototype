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
    // B2（2026-12-13 DSH）：对登录用户只下发白名单字段，不暴露 probe.detail 内部文本
    // （未配 key 时会带环境变量名/内部原因）。detail 仍留在服务端注册表与诊断/管理侧使用。
    const publicProbe = (p) => ({ id: (p && p.id) || null, ok: !!(p && p.ok) });
    return {
      object: 'capabilities',
      items: list.map((c) => ({
        id: c.id, kind: c.kind, label: c.label, cost: c.cost ?? null, enabled: c.enabled === true,
        probe: publicProbe(probe.items.find((p) => p.id === c.id)),
      })),
      allOk: probe.ok,
      note: '能力状态由配置与检查结果决定；未接入的部件显示为未启用',
    };
  });
}
