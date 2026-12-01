// 预留接口：不读取健康数据，不创建连接、存储或后台任务。
const REASON = '健康源预留端口，尚未接入真实健康数据源';

export const healthSourceCapability = Object.freeze({
  meta: Object.freeze({
    id: 'health-source', kind: 'health', label: '健康源（预留）', cost: 'none', enabled: false,
  }),

  async probe() {
    return { ok: false, code: 'unavailable', reason: REASON, detail: REASON };
  },

  describe() {
    return {
      kind: 'health',
      inputs: { metric: '健康指标名称（预留参数）' },
      outputs: { ok: 'false', code: 'unavailable', reason: '未接入原因' },
      note: REASON,
    };
  },

  async run() {
    return { ok: false, code: 'unavailable', reason: REASON };
  },
});
