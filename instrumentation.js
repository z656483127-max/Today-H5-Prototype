// Next.js instrumentation hook：Node 运行时启动时拉起调度器
export async function register() {
  // C1：用户数据只给运行账号本人读写（umask 077 + 收紧已有文件）；next dev / next start / server.js 都经过这里
  if (process.env.NEXT_RUNTIME === 'nodejs' && process.env.TOMORROW_DATA_HARDEN !== '0') {
    try {
      const { hardenDataPermissions } = await import('./server/tomorrow/dataPermissions.js');
      const r = hardenDataPermissions();
      if (r.errors.length || r.truncated) console.warn('[data-harden]', JSON.stringify({ changed: r.changed, errors: r.errors.slice(0, 5), truncated: r.truncated }));
    } catch (e) { console.warn('[data-harden] failed', e && e.message); }
  }
  if (process.env.NEXT_RUNTIME === 'nodejs' && process.env.SCHEDULER_ENABLED !== '0') {
    const { startScheduler } = await import('./lib/scheduler.js');
    startScheduler();
  }
}
