// Next.js instrumentation hook：Node 运行时启动时拉起调度器
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { default: provider } = await import('./server/tomorrow/providerHealth.cjs');
    provider.install();
  }
  // C1：用户数据只给运行账号本人读写（umask 077 + 收紧已有文件）；next dev / next start / server.js 都经过这里
  if (process.env.NEXT_RUNTIME === 'nodejs' && process.env.TOMORROW_DATA_HARDEN !== '0') {
    try {
      const { hardenDataPermissions } = await import('./server/tomorrow/dataPermissions.js');
      const r = hardenDataPermissions();
      if (r.errors.length || r.truncated) console.warn('[data-harden]', JSON.stringify({ changed: r.changed, errors: r.errors.slice(0, 5), truncated: r.truncated }));
    } catch (e) { console.warn('[data-harden] failed', e && e.message); }
  }
  // 任务 #14④：后台任务预算闸。把 task.run 的模型用量记入每日预算，并按次数/token 上限闸住（只拦 task.run）。
  // 进程启动时装一次，放在调度器启动之前：预算闸安装失败/调度器启动抛错都各自 catch，互不阻断。
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    try {
      const { installAgentTaskBudgetGate } = await import('./server/tomorrow/budget/agentTaskBudget.js');
      installAgentTaskBudgetGate();
    } catch (e) { console.warn('[agent-task-budget] install failed', e && e.message); }
  }
  // B3A：管理台配置中心的运行时覆盖。启动时（调度器之前）捕获 allowlist 各键的 env 基线、
  // 把持久化的热改值应用到 process.env（幂等）。文件缺失/损坏/写盘失败都只 warn，
  // 绝不阻断主站启动（loadRuntimeOverrides 自身不抛错；这里再兜一层 catch）。
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    try {
      const { loadRuntimeOverrides } = await import('./server/tomorrow/runtimeOverrides.js');
      const loaded = loadRuntimeOverrides();
      if (loaded.recovered) console.warn('[runtime-overrides] recovered corrupt state', JSON.stringify({ backupPath: loaded.backupPath || null }));
      if (loaded.warnings && loaded.warnings.length) console.warn('[runtime-overrides]', JSON.stringify(loaded.warnings.slice(0, 5)));
    } catch (e) { console.warn('[runtime-overrides] load failed', e && e.message); }
  }
  if (process.env.NEXT_RUNTIME === 'nodejs' && process.env.SCHEDULER_ENABLED !== '0') {
    const { startScheduler } = await import('./lib/scheduler.js');
    startScheduler();
  }
}
