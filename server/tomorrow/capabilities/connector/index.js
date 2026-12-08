// 预留接口：没有真实授权或同步实现；环境开关不能启用此部件。
const REASON = '连接器预留端口，尚未接入真实授权或同步服务';

// 连接器执行接口（预留，cc 指派 ③）：执行契约 fetch/act + CONNECTOR_EXEC_ENABLED 开关（默认关；
// 开时未注入 fetcher 返回显式"未接入"错误）。见 ./exec.js。镜像能力 connectorCapability 本身不变。
export {
  CONNECTOR_EXEC_FLAG,
  connectorExecEnabled,
  injectConnectorExec,
  connectorExecInjected,
  connectorExecDisabledError,
  connectorExecUnwiredError,
  createConnectorExec,
} from './exec.js';

export const connectorCapability = Object.freeze({
  meta: Object.freeze({
    id: 'connector', kind: 'connector', label: '连接器（预留）', cost: 'none', enabled: false,
  }),

  async probe() {
    return { ok: false, code: 'unavailable', reason: REASON, detail: REASON };
  },

  describe() {
    return {
      kind: 'connector',
      inputs: { action: 'connect | sync（预留操作）' },
      outputs: { ok: 'false', code: 'unavailable', reason: '未接入原因' },
      note: REASON,
    };
  },

  async run() {
    return { ok: false, code: 'unavailable', reason: REASON };
  },
});
