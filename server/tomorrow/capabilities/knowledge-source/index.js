// Reserved knowledge-source contract. Activation requires a real adapter implementation.
const REASON = '知识源预留端口，尚未接入真实数据源';

export const knowledgeSourceCapability = Object.freeze({
  meta: Object.freeze({
    id: 'knowledge-source', kind: 'knowledge', label: '知识源（预留）', cost: 'none', enabled: false,
  }),

  async probe() {
    return { ok: false, code: 'unavailable', reason: REASON, detail: REASON };
  },

  describe() {
    return {
      kind: 'knowledge',
      inputs: { query: '查询文本（预留参数）' },
      outputs: { ok: 'false', code: 'unavailable', reason: '未接入原因' },
      note: REASON,
    };
  },

  async run() {
    return { ok: false, code: 'unavailable', reason: REASON };
  },
});
