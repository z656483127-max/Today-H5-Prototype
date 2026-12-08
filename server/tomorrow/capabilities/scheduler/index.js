// Reserved scheduler contract. Existing manual execution remains at its own entry points.
const REASON = 'scheduler disabled/manual trigger only';

export const schedulerCapability = Object.freeze({
  meta: Object.freeze({
    id: 'scheduler', kind: 'scheduler', label: '调度（预留）', cost: 'none', enabled: false,
  }),

  async probe() {
    return { ok: false, code: 'unavailable', reason: REASON, detail: REASON };
  },

  describe() {
    return {
      kind: 'scheduler',
      inputs: { action: 'tick | register（预留操作，当前均拒绝）' },
      outputs: { ok: 'false', code: 'unavailable', reason: REASON },
      note: '调度预留端口未启用；现有执行需从各自的手动入口触发。',
    };
  },

  async run() {
    return { ok: false, code: 'unavailable', reason: REASON };
  },
});
