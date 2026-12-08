// Reserved transport only. Existing runService/taskWorker remain the execution authority.
const REASON = '执行器预留端口，尚未接入自动派发服务；当前任务仍由既有手动入口执行';

export const executorCapability = Object.freeze({
  meta: Object.freeze({ id: 'executor', kind: 'executor', label: '执行器（预留）', cost: 'none', enabled: false }),
  async probe() { return { ok: false, code: 'unavailable', reason: REASON, detail: REASON }; },
  describe() {
    return { kind: 'executor', inputs: { action: '执行请求（预留）' },
      outputs: { ok: 'false', code: 'unavailable', reason: '未接入原因' }, note: REASON };
  },
  async run() { return { ok: false, code: 'unavailable', reason: REASON }; },
});
