// This port never schedules or invokes the separate nightly reflection module.
const REASON = '夜间运行器预留端口，尚未接入自动调度；不会触发反思或生成重建产物';

export const nightlyRunnerCapability = Object.freeze({
  meta: Object.freeze({ id: 'nightly-runner', kind: 'nightly', label: '夜间运行器（预留）', cost: 'none', enabled: false }),
  async probe() { return { ok: false, code: 'unavailable', reason: REASON, detail: REASON }; },
  describe() {
    return { kind: 'nightly', inputs: { window: '反思时间窗（预留）' },
      outputs: { ok: 'false', code: 'unavailable', reason: '未接入原因' }, note: REASON };
  },
  async run() { return { ok: false, code: 'unavailable', reason: REASON }; },
});
