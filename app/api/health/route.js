import { NextResponse } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';

export const dynamic = 'force-dynamic';

// M5-1 健康检查（只读探针，Codex P1-2 修正）
// 约束：**不得触发** store 初始化（migrations/seed/backfill/events ingest 都可能写库）
// 做法：以 readOnly 打开 SQLite，仅执行 SELECT 1；不 import '@/server/store'
export async function GET() {
  const startedAt = process.env.__APP_STARTED_AT ? Number(process.env.__APP_STARTED_AT) : null;
  const backend = process.env.STORE_BACKEND === 'json' ? 'json' : 'sqlite';

  let db = 'unknown';
  let dbError = null;
  let probe = null;

  // 数据目录与 server/store 同口径：STORE_DATA_DIR 优先，回退 cwd/data（隔离实例的健康探针必须看自己的库）
  const dataDir = process.env.STORE_DATA_DIR || path.join(process.cwd(), 'data');
  if (backend === 'json') {
    const p = path.join(dataDir, 'app.db.json');
    try {
      const raw = fs.readFileSync(p, 'utf8');
      JSON.parse(raw); // 只读校验，不写回
      db = 'ok';
    } catch (e) {
      db = 'error';
      dbError = String(e && e.message).slice(0, 200);
    }
  } else {
    const dbPath = path.join(dataDir, 'app.sqlite');
    if (!fs.existsSync(dbPath)) {
      db = 'error';
      dbError = 'database file missing (not initialized yet)';
    } else {
      try {
        const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
        const conn = new DatabaseSync(dbPath, { readOnly: true });
        try {
          const row = conn.prepare('SELECT 1 AS ok').get();
          const u = conn.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table'").get();
          probe = { select1: row?.ok === 1, tables: u?.c ?? null };
          db = probe.select1 ? 'ok' : 'unexpected';
        } finally {
          conn.close();
        }
      } catch (e) {
        db = 'error';
        dbError = String(e && e.message).slice(0, 200);
      }
    }
  }

  const ok = db === 'ok';
  return NextResponse.json(
    {
      status: ok ? 'ok' : 'degraded',
      backend,
      db,
      dbError,
      probe,
      readOnly: true,
      node: process.version,
      uptimeSec: Math.round(process.uptime()),
      startedAt,
      ts: new Date().toISOString(),
    },
    { status: ok ? 200 : 503 }
  );
}
