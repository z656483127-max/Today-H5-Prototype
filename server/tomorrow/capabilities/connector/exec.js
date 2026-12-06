// 连接器执行接口（预留，cc 指派 ③）：
// 现状：连接器只是 settings 页镜像（connectorCapability 常显式 unavailable，见同目录 index.js）。
// 本模块定义"连接器执行契约"（fetch/act 形状）+ CONNECTOR_EXEC_ENABLED 开关：
//   - 默认关（未设 CONNECTOR_EXEC_ENABLED=1）→ fetch/act 返回显式"未开启"错误（不静默、不空成功）；
//   - 已开启但未注入实现 → 返回显式"未接入"错误（不静默）；
//   - 已开启且已注入（injectConnectorExec）→ 委托注入实现。
// 契约形状：
//   fetch({ connectorId, request }) → Promise<{ ok:true, data } | { ok:false, code, message }>
//   act({ connectorId, action, args })  → Promise<{ ok:true, result } | { ok:false, code, message }>
// 注入：injectConnectorExec(impl) —— impl 须提供 fetch 和/或 act 方法，否则显式 TypeError。

export const CONNECTOR_EXEC_FLAG = 'CONNECTOR_EXEC_ENABLED';

export function connectorExecEnabled(env = process.env) {
  return env.CONNECTOR_EXEC_ENABLED === '1' || env.CONNECTOR_EXEC_ENABLED === 'true';
}

let injected = null;

export function injectConnectorExec(impl) {
  if (!impl || typeof impl !== 'object' || (typeof impl.fetch !== 'function' && typeof impl.act !== 'function')) {
    throw new TypeError('injectConnectorExec: 实现必须提供 fetch({connectorId,request}) 和/或 act({connectorId,action,args}) 方法');
  }
  injected = impl;
}

export function connectorExecInjected() {
  return injected;
}

export function connectorExecDisabledError() {
  return { ok: false, code: 'connector.exec_disabled', message: '连接器执行接口默认关闭（未设 CONNECTOR_EXEC_ENABLED=1）' };
}

export function connectorExecUnwiredError() {
  return { ok: false, code: 'connector.exec_unwired', message: '连接器执行未接入：CONNECTOR_EXEC_ENABLED=1 但未注入 fetch/act 实现（预留扩展位）' };
}

export function createConnectorExec({ env = process.env } = {}) {
  return {
    enabled: connectorExecEnabled(env),
    async fetch(input) {
      if (!connectorExecEnabled(env)) return connectorExecDisabledError();
      const impl = injected;
      if (!impl || typeof impl.fetch !== 'function') return connectorExecUnwiredError();
      try {
        return await impl.fetch(input);
      } catch (e) {
        return { ok: false, code: 'connector.exec_error', message: String((e && e.message) || e) };
      }
    },
    async act(input) {
      if (!connectorExecEnabled(env)) return connectorExecDisabledError();
      const impl = injected;
      if (!impl || typeof impl.act !== 'function') return connectorExecUnwiredError();
      try {
        return await impl.act(input);
      } catch (e) {
        return { ok: false, code: 'connector.exec_error', message: String((e && e.message) || e) };
      }
    },
  };
}
