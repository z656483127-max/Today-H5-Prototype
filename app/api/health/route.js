import { NextResponse } from 'next/server';
import { storeBackend } from '@/server/store';

export const dynamic = 'force-dynamic';

// M5-1 健康检查：进程存活 + 数据层可读（SELECT 1 等价探针）
export async function GET() {
  const startedAt = process.env.__APP_STARTED_AT ? Number(process.env.__APP_STARTED_AT) : null;
  let db = 'unknown';
  let dbError = null;
  try {
    const { store } = await import('@/server/store');
    // 轻量读：取 1 条批次元信息（走 StorePort，等价 SELECT 1）
    const r = store.batches.list({ limit: 1 });
    db = Array.isArray(r.batches) ? 'ok' : 'unexpected';
  } catch (e) {
    db = 'error';
    dbError = String(e && e.message).slice(0, 200);
  }
  const ok = db === 'ok';
  return NextResponse.json(
    {
      status: ok ? 'ok' : 'degraded',
      backend: storeBackend,
      db,
      dbError,
      node: process.version,
      uptimeSec: Math.round(process.uptime()),
      startedAt,
      ts: new Date().toISOString(),
    },
    { status: ok ? 200 : 503 }
  );
}
