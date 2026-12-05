// 健康 mock API（H5 极限版：演示数据，响应强制 simulated:true）
// 契约：docs/plan/collect-h5-limit.md——前端必须显著标注"模拟数据"
import { NextResponse } from 'next/server';
import { verifyOwnerRequest, gateOwnerRequest } from '@/server/tomorrow/ownerRead';
import { businessDayKey } from '@/server/tomorrow/businessDay';

export const runtime = 'nodejs';

// 确定性的演示数据（同一请求日稳定，便于前端测试）
const METRICS = [
  { key: 'sleep', name: '睡眠', unit: '小时', base: 7.2, variance: 0.6 },
  { key: 'steps', name: '步数', unit: '步', base: 8200, variance: 1500 },
  { key: 'heart_rate', name: '静息心率', unit: 'bpm', base: 62, variance: 3 },
  { key: 'focus', name: '专注时长', unit: '分钟', base: 190, variance: 40 },
];

function daySeed(dayKey) {
  let h = 0;
  for (const c of dayKey) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h;
}

export async function GET(request) {
  const v = verifyOwnerRequest(request);
  const g = gateOwnerRequest(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.code || (g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden'), message: g.error }, { status: g.status });
  const actor = v.actor;
  const dayKey = businessDayKey();
  const seed = daySeed(dayKey);
  const metrics = METRICS.map((m, i) => {
    const drift = ((seed >> (i * 4)) % 200) / 100 - 1; // -1..1
    const value = Math.round((m.base + drift * m.variance) * 10) / 10;
    return {
      key: m.key, name: m.name, unit: m.unit, value,
      trend: drift >= 0 ? 'up' : 'down',
      note: '演示数据（非真实健康数据）',
    };
  });
  return NextResponse.json({
    object: 'collect-health-mock',
    simulated: true,               // 强制幂等标注：前端必须显示"模拟"
    dayKey,
    metrics,
    note: 'H5 版健康为演示数据；真实健康采集（HealthKit/Health Connect）为原生能力，接口已预留（source: health-connect, status: reserved）',
  });
}
