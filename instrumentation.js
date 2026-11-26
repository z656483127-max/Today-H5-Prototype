// Next.js instrumentation hook：Node 运行时启动时拉起调度器
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { startScheduler } = await import('./lib/scheduler.js');
    startScheduler();
  }
}
