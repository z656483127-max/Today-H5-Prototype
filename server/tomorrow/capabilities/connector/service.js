// 连接器编排服务（G2 · 能力层 · 2026-12-11）【L3 存储/读取 + 编排】
//
// 全链路：register（contract 声明）→ connect（状态机 + 密文令牌）→ call（授权校验 + 执行动作）
//        → revoke（清理令牌，后续调用显式被拒）。开关 TOMORROW_CONNECTORS_V1 默认关：
// 关时每个入口都返回显式 connectors.disabled，不写库、不外呼；打开但没有密钥/未接入执行器时
// 也各有显式错误码（token_key_missing / unwired），绝不静默空成功。
import {
  CONNECTOR_FRAMEWORK_FLAG,
  connectorFrameworkEnabled,
  connectorDefinitionById,
  connectorActionByName,
  listConnectorDefinitions,
  effectiveConnectorState,
  CONNECTOR_SCOPES,
} from './contract.js';
import {
  connectConnector,
  readConnectorAccount,
  listConnectorAccounts,
  revokeConnector,
  expireConnector,
  readConnectorToken,
  listConnectorAudit,
  CONNECTOR_TTL_MS,
} from '../../../store/connectors.js';
import { randomBytes } from 'node:crypto';
import { executeLocalCalendarAction } from './local_calendar.js';

const TTL_MIN_MS = 1000;
const TTL_MAX_MS = 365 * 86400e3;

const fail = (code, message) => ({ ok: false, code, message });

function disabledError() {
  return fail('connectors.disabled', '连接器框架默认关闭（' + CONNECTOR_FRAMEWORK_FLAG + '=1 才生效）');
}

function nowMs(now) {
  const n = typeof now === 'function' ? now() : now;
  return Number.isFinite(n) ? n : Date.now();
}

function ttlOf(ttlMs) {
  if (ttlMs === undefined || ttlMs === null) return CONNECTOR_TTL_MS;
  if (!Number.isInteger(ttlMs) || ttlMs < TTL_MIN_MS || ttlMs > TTL_MAX_MS) return null;
  return ttlMs;
}

function describe(def, account, state) {
  return {
    id: def.id,
    name: def.name,
    description: def.description,
    authType: def.authType,
    state,
    connected: state === 'connected',
    scopes: account ? account.scopes : [],
    connectedAt: account ? account.connectedAt : null,
    expiresAt: account ? account.expiresAt : null,
    revokedAt: account ? account.revokedAt : null,
    actions: def.actions.map((action) => ({
      name: action.name, label: action.label || action.name, description: action.description,
      risk: action.risk, idempotent: action.idempotent, scope: action.scope,
    })),
  };
}

/** 单个连接器状态（只读；过期只按有效期计算，不写库）。 */
export function connectorStatus({ actor, connectorId, env = process.env, now = Date.now() } = {}) {
  if (!connectorFrameworkEnabled(env)) return disabledError();
  if (typeof actor !== 'string' || !actor) return fail('connector.no_actor', '缺少归属账号');
  const def = connectorDefinitionById(connectorId);
  if (!def) return fail('connector.unknown', '没有这个连接器：' + String(connectorId));
  const read = readConnectorAccount({ actor, connectorId });
  if (!read.ok) return read;
  const state = effectiveConnectorState(read.account, nowMs(now));
  return { ok: true, connector: describe(def, read.account, state) };
}

/** 全部连接器状态（管理台/测试用）。 */
export function listConnectorStatuses({ actor, env = process.env, now = Date.now() } = {}) {
  if (!connectorFrameworkEnabled(env)) return disabledError();
  if (typeof actor !== 'string' || !actor) return fail('connector.no_actor', '缺少归属账号');
  const read = listConnectorAccounts({ actor });
  if (!read.ok) return read;
  const byId = new Map(read.accounts.map((account) => [account.connectorId, account]));
  return {
    ok: true,
    connectors: listConnectorDefinitions().map((def) => describe(def, byId.get(def.id) || null, effectiveConnectorState(byId.get(def.id), nowMs(now)))),
  };
}

/**
 * 连接（授权状态机 unconnected/expired/revoked → connected）。
 * 本地日历：发一枚本机授权凭证（随机、不返回给调用方），密封落库；调用动作时解密校验。
 */
export function connect({ actor, connectorId, scopes = null, ttlMs = null, env = process.env, now = Date.now() } = {}) {
  if (!connectorFrameworkEnabled(env)) return disabledError();
  if (typeof actor !== 'string' || !actor) return fail('connector.no_actor', '缺少归属账号');
  const def = connectorDefinitionById(connectorId);
  if (!def) return fail('connector.unknown', '没有这个连接器：' + String(connectorId));
  const granted = Array.isArray(scopes) && scopes.length ? scopes : [...def.scope];
  if (granted.some((scope) => !CONNECTOR_SCOPES.includes(scope)) || granted.some((scope) => !def.scope.includes(scope))) {
    return fail('connector.invalid_scope', '请求的作用域不在这个连接器的声明里：' + granted.join(','));
  }
  const ttl = ttlOf(ttlMs);
  if (ttl === null) return fail('connector.invalid_ttl', '有效期需要 1000ms–365 天的整数毫秒');
  const token = randomBytes(32).toString('base64url');
  const saved = connectConnector({ actor, connectorId, authType: def.authType, scopes: granted, token, ttlMs: ttl, env, now });
  if (!saved.ok) return saved;
  return { ok: true, connector: describe(def, saved.account, 'connected') };
}

/** 撤销：状态转 revoked + 令牌清理；之后调用被拒（connector.revoked）。 */
export function revoke({ actor, connectorId, env = process.env, now = Date.now() } = {}) {
  if (!connectorFrameworkEnabled(env)) return disabledError();
  if (typeof actor !== 'string' || !actor) return fail('connector.no_actor', '缺少归属账号');
  const def = connectorDefinitionById(connectorId);
  if (!def) return fail('connector.unknown', '没有这个连接器：' + String(connectorId));
  const result = revokeConnector({ actor, connectorId, now });
  if (!result.ok) return result;
  const state = result.account ? effectiveConnectorState(result.account, nowMs(now)) : 'unconnected';
  return { ok: true, changed: result.changed === true, connector: describe(def, result.account, state) };
}

/** 显式过期迁移（定时任务/测试用）：connected → expired + 令牌清理。 */
export function expire({ actor, connectorId, env = process.env, now = Date.now() } = {}) {
  if (!connectorFrameworkEnabled(env)) return disabledError();
  if (typeof actor !== 'string' || !actor) return fail('connector.no_actor', '缺少归属账号');
  const def = connectorDefinitionById(connectorId);
  if (!def) return fail('connector.unknown', '没有这个连接器：' + String(connectorId));
  const result = expireConnector({ actor, connectorId, now });
  if (!result.ok) return result;
  const state = result.account ? effectiveConnectorState(result.account, nowMs(now)) : 'unconnected';
  return { ok: true, changed: result.changed === true, connector: describe(def, result.account, state) };
}

function executeAction(action, context) {
  // 外部连接器接入时在这里加 executor 前缀；未接入的执行器一律显式 unwired。
  if (action.executor.startsWith('local_calendar.')) return executeLocalCalendarAction(action.executor, context);
  return fail('connector.unwired', '连接器动作没有接入执行器：' + action.executor);
}

/**
 * 调用连接器动作（授权状态 + 作用域 + 凭证三重校验，然后执行）。
 * 返回 {ok:true, connector, ...actionResult} | {ok:false, code, message}。
 */
export function callConnectorAction({ actor, action: actionName, args = {}, env = process.env, now = Date.now(), signal = null } = {}) {
  if (!connectorFrameworkEnabled(env)) return disabledError();
  if (typeof actor !== 'string' || !actor) return fail('connector.no_actor', '缺少归属账号');
  if (signal && signal.aborted) return fail('connector.cancelled', '请求已取消');
  const hit = connectorActionByName(actionName);
  if (!hit) return fail('connector.unknown_action', '没有这个连接器动作：' + String(actionName));
  const { def, action } = hit;
  const read = readConnectorAccount({ actor, connectorId: def.id });
  if (!read.ok) return read;
  const at = nowMs(now);
  let state = effectiveConnectorState(read.account, at);
  if (state === 'expired' && read.account && read.account.state === 'connected') {
    // 惰性过期：真正调用时把状态落库并清令牌（只读状态查询不动库）。
    const expired = expireConnector({ actor, connectorId: def.id, now: at });
    if (!expired.ok) return expired;
    state = 'expired';
  }
  if (state === 'revoked') return fail('connector.revoked', '这个连接器已撤销授权，需要重新连接');
  if (state === 'expired') return fail('connector.expired', '这个连接器授权已过期，需要重新连接');
  if (state !== 'connected' || !read.account) return fail('connector.not_connected', '这个连接器还没连接');
  if (!read.account.scopes.includes(action.scope)) return fail('connector.scope_denied', '这次调用缺少作用域：' + action.scope);
  // 凭证必须真实存在且能解密（不是只看状态字段）：撤销/过期清理后这里立刻失败。
  const token = readConnectorToken({ actor, connectorId: def.id, env });
  if (!token.ok) return token;
  const executed = executeAction(action, { actor, args: args || {}, env, now: at, signal, connectorId: def.id, grant: token.token });
  if (!executed || typeof executed !== 'object') return fail('connector.bad_result', '连接器动作没有返回结果');
  return executed.ok === false ? executed : { ...executed, connector: { id: def.id, state } };
}

/** 授权变更留痕（管理台/账号注销审计用）。 */
export function connectorAudit({ actor, connectorId = null, limit = 20, env = process.env } = {}) {
  if (!connectorFrameworkEnabled(env)) return disabledError();
  if (typeof actor !== 'string' || !actor) return fail('connector.no_actor', '缺少归属账号');
  return listConnectorAudit({ actor, connectorId, limit });
}
