import { NextResponse } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';
import { authenticateRequest } from '../../../server/tomorrow/authn/index.js';
import providerHealth from '../../../server/tomorrow/providerHealth.cjs';
import release from './release.cjs';
import { loopSnapshot, loopAlertSnapshot } from '../../../server/tomorrow/loopHeartbeat.js';
import loopSchedulerState from '../../../server/tomorrow/loopSchedulerState.cjs';
import { parityStats } from '../../../server/tomorrow/storage/parity.js';
import { readMemoryState } from '../../../server/tomorrow/memory/backend.js';
import { workHealthSnapshot } from '../../../server/tomorrow/application/workHealth.js';
import { loopMetricsSnapshot } from '../../../server/tomorrow/chat/loopMetrics.js';

export const dynamic = 'force-dynamic';

// 首次业务请求会递归建立目录。探针只检查已有的最近一级父目录，不触发迁移或种子写入。
function checkInitializationDirectory(dataDir) {
  let dir = path.resolve(dataDir);
  while (!fs.lstatSync(dir, { throwIfNoEntry: false })) {
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error('Data directory has no accessible parent');
    dir = parent;
  }
  if (!fs.statSync(dir).isDirectory()) throw new Error('Data directory path is not a directory');
  fs.accessSync(dir, fs.constants.W_OK | fs.constants.X_OK);
}

export async function GET(request) {
  const provider = providerHealth.snapshot();
  if (request && new URL(request.url).searchParams.get('ready') === 'model') {
    return NextResponse.json({status:provider.status}, {
      status:provider.status === 'ok' ? 200 : 503, headers:{'Cache-Control':'no-store'}
    });
  }
  if (request && new URL(request.url).searchParams.get('detail') === '1') {
    const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };
    const session = authenticateRequest(request);
    if (!session.ok) return NextResponse.json({ code: session.code }, { status: session.status, headers });
    // L1 回路心跳台账（cc 2026-12-06）：登录后可见每条定时回路的最近运行 / 连败 / 是否从未跑过
    // 2026-12-11 交接 §9：alerts 暴露 [loop-watch] 最近告警（loop-alerts.json，滚动）与 webhook 是否配置
    return NextResponse.json({
      ...release.releaseState(),
      provider,
      loops: loopSnapshot(),
      // G1 2026-12-11：节拍器到期表（四时间尺度回路的 nextDue/最近运行/连败）；custom server 不在时 started=false
      scheduler: loopSchedulerState.schedulerSnapshot(),
      alerts: loopAlertSnapshot(),
      // E0 存储迁移（12-11）：dual 双写期各域对账（messages / usage / agent_tasks）；mismatches 应为 0，last 是最近一次差异
      storeParity: parityStats(),
      // P0-6 内测运维（12-14，additive）：工作域只读观测（全 owner 聚合；缺失/读失败回 0，不影响 200）
      work: workHealthSnapshot(),
      // P0-A 工具循环观测（12-14，additive）：loop.warn / loop.hard_stop 进程内计数（含降级 fallback 分布）；只读、无用户原文
      loop: loopMetricsSnapshot(),
    }, { headers });
  }

  const startedAt = process.env.__APP_STARTED_AT ? Number(process.env.__APP_STARTED_AT) : null;
  const backend = process.env.STORE_BACKEND === 'json' ? 'json' : 'sqlite';

  let db = 'unknown';
  let dbError = null;
  let probe = null;

  // 数据目录与 server/store 同口径：STORE_DATA_DIR 优先，回退 cwd/data（隔离实例的健康探针必须看自己的库）
  const dataDir = process.env.STORE_DATA_DIR || path.join(process.cwd(), 'data');
  const dbPath = path.join(dataDir, backend === 'json' ? 'app.db.json' : 'app.sqlite');
  try {
    const DatabaseSync = backend === 'sqlite' ? process.getBuiltinModule('node:sqlite').DatabaseSync : null;
    if (!fs.lstatSync(dbPath, { throwIfNoEntry: false })) {
      checkInitializationDirectory(dataDir);
      if (backend === 'sqlite') {
        const hasSidecar = ['-wal', '-shm', '-journal'].some(suffix =>
          fs.lstatSync(dbPath + suffix, { throwIfNoEntry: false })
        );
        // 业务请求可能刚建好主库和日志。只把仍缺主库的日志认作故障。
        if (hasSidecar && !fs.lstatSync(dbPath, { throwIfNoEntry: false })) {
          throw new Error('SQLite journal exists without the database file');
        }
      }
      db = 'initializing';
    } else if (!fs.statSync(dbPath).isFile()) {
      throw new Error('Database path is not a regular file');
    } else if (backend === 'json') {
      const data = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
      // JSON 后端从首版起就直接读写这五个集合；后加的可选字段可以缺省。
      const collections = ['batches', 'widgets', 'briefs', 'brief_preferences', 'feature_flags'];
      for (const name of collections) {
        if (!Array.isArray(data?.[name])) throw new Error('Invalid JSON database collection: ' + name);
      }
      db = 'ok';
    } else {
      const conn = new DatabaseSync(dbPath, { readOnly: true });
      try {
        const row = conn.prepare('SELECT 1 AS ok').get();
        const u = conn.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table'").get();
        probe = { select1: row?.ok === 1, tables: u?.c ?? null };
        db = probe.select1 ? 'ok' : 'unexpected';
        if (probe.select1 && probe.tables === 0) {
          checkInitializationDirectory(dataDir);
          fs.accessSync(dbPath, fs.constants.W_OK);
          db = 'initializing';
        }
      } finally {
        conn.close();
      }
    }
  } catch (e) {
    db = 'error';
    dbError = String(e && e.message).slice(0, 200);
  }

  // 健康探针扩库（2026-12-13）：主库 ok 不代表 memory/messages/usage/tomorrow 可读。
  // 口径：文件不存在 = { ok:null }（探针不初始化、不建文件）；存在却读不了/形状不对 = { ok:false } 且整体 degraded。
  const stores = {};
  if (backend === 'sqlite') {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const tomorrowPath = path.join(dataDir, 'tomorrow.sqlite');
    try {
      if (!fs.lstatSync(tomorrowPath, { throwIfNoEntry: false })) {
        stores.tomorrow = { ok: null };
      } else if (!fs.statSync(tomorrowPath).isFile()) {
        throw new Error('not a regular file');
      } else {
        const conn = new DatabaseSync(tomorrowPath, { readOnly: true });
        try {
          const okRow = conn.prepare('SELECT 1 AS ok').get();
          const counts = {};
          for (const table of ['tm_messages', 'tm_memory', 'tm_usage', 'tm_agent_tasks']) {
            try { counts[table] = Number(conn.prepare('SELECT COUNT(*) AS n FROM "' + table + '"').get().n); }
            catch { counts[table] = null; }
          }
          stores.tomorrow = okRow?.ok === 1 ? { ok: true, counts } : { ok: false };
        } finally { conn.close(); }
      }
    } catch (e) {
      stores.tomorrow = { ok: false, error: String(e && e.message).slice(0, 120) };
    }
  }
  // memory.json 走存储后端统一读口（与业务同口径，不直读文件——memory-sqlite 守卫要求）。
  try {
    if (!fs.lstatSync(path.join(dataDir, 'memory.json'), { throwIfNoEntry: false })) {
      stores.memory = { ok: null };
    } else {
      const state = readMemoryState({ env: process.env });
      stores.memory = state && Array.isArray(state.facts) ? { ok: true } : { ok: false, error: 'invalid shape' };
    }
  } catch (e) {
    stores.memory = { ok: false, error: String(e && e.message).slice(0, 120) };
  }
  for (const [name, file, valid] of [
    ['messages', 'messages.json', (d) => d && d.version !== undefined && d.conversations !== undefined],
    ['usage', 'usage.json', (d) => d && d.version === 1 && d.actors && typeof d.actors === 'object'],
  ]) {
    try {
      const p = path.join(dataDir, file);
      if (!fs.lstatSync(p, { throwIfNoEntry: false })) { stores[name] = { ok: null }; continue; }
      if (!fs.statSync(p).isFile()) throw new Error('not a regular file');
      const data = JSON.parse(fs.readFileSync(p, 'utf8'));
      stores[name] = valid(data) ? { ok: true } : { ok: false, error: 'invalid shape' };
    } catch (e) {
      stores[name] = { ok: false, error: String(e && e.message).slice(0, 120) };
    }
  }
  const anyStoreBroken = Object.values(stores).some((s) => s && s.ok === false);
  const status = db === 'error' || anyStoreBroken ? 'degraded' : (db === 'ok' || db === 'initializing' ? db : 'degraded');
  return NextResponse.json(
    {
      status,
      provider: provider.status,
      backend,
      db,
      dbError,
      probe,
      stores,
      readOnly: true,
      node: process.version,
      uptimeSec: Math.round(process.uptime()),
      startedAt,
      ts: new Date().toISOString(),
    },
    { status: status === 'degraded' ? 503 : 200 }
  );
}
