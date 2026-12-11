// 连接器契约（G2 · 能力层 · 2026-12-11）【shared-contract】
//
// 对齐 Today「连接器 → 技能 → 卡片」三层里缺的连接器层。本文件只做声明、校验与纯状态机：
//   · 登记：每个连接器 = 名称 / 作用域（scopes）/ 需要的授权类型（authType）/ 暴露的动作；
//           动作自带 risk（read / self_write / external）与 idempotent，投影进 runtime/catalog.js。
//   · 授权状态机：unconnected（没有行）→ connected → expired / revoked；connect 可从任意状态重连。
//   · 先只接 0 家外部：唯一内置样例是「本地日历」（authType=local，不碰网络）。
// 本文件不读写存储、不发网络；凭证加解密与落库在 server/store/connectors.js（L3），
// 编排在 ./service.js（L3），聊天能力注册表在 runtime/catalog.js（L3）。
//
// 外部连接器接入方式（后续线）：registerConnector({ id, name, scope, authType, actions }) 登记声明；
// 执行器由 service 按 action.executor 注入（未注入 = 显式 connector.unwired，不静默空成功）。

export const CONNECTOR_FRAMEWORK_FLAG = 'TOMORROW_CONNECTORS_V1';

/** 框架总开关：默认关。关时 connect/call/revoke 一律显式 connectors.disabled，且不写任何存储。 */
export function connectorFrameworkEnabled(env = process.env) {
  return env.TOMORROW_CONNECTORS_V1 === '1';
}

/** Today 状态词表对齐：active=connected、reauthorization_required=expired、disconnected=unconnected，另加 revoked。 */
export const CONNECTOR_STATES = Object.freeze(['unconnected', 'connected', 'expired', 'revoked']);
/** 授权类型：none（无需授权）/ local（本机授权凭证）/ oauth2 / api_key。先只实现 local 样例。 */
export const AUTH_TYPES = Object.freeze(['none', 'local', 'oauth2', 'api_key']);
/** 作用域词表（加性扩展：新连接器声明的 scope 必须在这里）。 */
export const CONNECTOR_SCOPES = Object.freeze(['calendar:read', 'calendar:write']);
export const CONNECTOR_RISKS = Object.freeze(['read', 'self_write', 'external']);

const NAME_RE = /^[a-z][a-z0-9_]{1,63}$/;
const ID_RE = /^[a-z][a-z0-9_]{1,47}$/;

/** 授权状态机（纯函数）：返回迁移后的状态；非法事件/非法边返回 null（调用方显式拒绝）。 */
export function transitionConnector(state, event) {
  const from = CONNECTOR_STATES.includes(state) ? state : 'unconnected';
  if (event === 'connect') return 'connected';
  if (event === 'expire') return from === 'connected' ? 'expired' : null;
  if (event === 'revoke') return (from === 'connected' || from === 'expired' || from === 'revoked') ? 'revoked' : null;
  return null;
}

/** 惰性过期：已连但 expiresAt 已过 = expired（读路径不改库，写路径由 service 落迁移 + 清令牌）。 */
export function effectiveConnectorState(account, nowMs = Date.now()) {
  if (!account) return 'unconnected';
  const state = CONNECTOR_STATES.includes(account.state) ? account.state : 'unconnected';
  if (state !== 'connected') return state;
  const expiresAt = Date.parse(account.expiresAt || '');
  if (Number.isFinite(expiresAt) && expiresAt <= Number(nowMs)) return 'expired';
  return 'connected';
}

export function connectorStateUsable(state) {
  return state === 'connected';
}

// ---- 内置样例连接器：本地日历（0 家外部）------------------------------------
// 动作参数 schema 走 runtime/registry 的 JSON Schema 子集（type/required/additionalProperties）；
// local_calendar.add 不标幂等（每次加一条是新的写入），list 只读幂等。
export const CONNECTOR_DEFINITIONS = Object.freeze([
  Object.freeze({
    id: 'local_calendar',
    name: '本地日历',
    authType: 'local',
    scope: Object.freeze(['calendar:read', 'calendar:write']),
    description: '本机日历（Today 日历数据），不联网；用来跑通连接→调用→撤销全链路',
    actions: Object.freeze([
      Object.freeze({
        name: 'local_calendar_list',
        label: '看本地日历',
        description: '列出本地日历里已记的日程（只读，最多返回 limit 条）',
        risk: 'read',
        idempotent: true,
        scope: 'calendar:read',
        timeoutMs: 5000,
        executor: 'local_calendar.list',
        schema: Object.freeze({
          type: 'object',
          properties: { limit: { type: 'integer', description: '最多返回几条（默认 20，1–100）' } },
          additionalProperties: false,
        }),
      }),
      Object.freeze({
        name: 'local_calendar_add',
        label: '加一条日程',
        description: '往本地日历加一条日程（用户自己的数据，可删除）',
        risk: 'self_write',
        idempotent: false,
        scope: 'calendar:write',
        timeoutMs: 5000,
        executor: 'local_calendar.add',
        schema: Object.freeze({
          type: 'object',
          properties: {
            title: { type: 'string', description: '日程标题（必填，≤200 字）' },
            startAt: { type: 'string', description: '开始时间（ISO 8601，必填）' },
            endAt: { type: 'string', description: '结束时间（ISO 8601，可空）' },
            allDay: { type: 'boolean', description: '是否全天' },
          },
          required: Object.freeze(['title', 'startAt']),
          additionalProperties: false,
        }),
      }),
    ]),
  }),
]);

const registered = new Map();

/** 校验一条连接器声明；返回错误数组（空 = 合法）。 */
export function validateConnectorDefinition(def) {
  const errs = [];
  if (!def || typeof def !== 'object') return ['not an object'];
  if (typeof def.id !== 'string' || !ID_RE.test(def.id)) errs.push('id');
  if (typeof def.name !== 'string' || !def.name.trim() || def.name.length > 40) errs.push('name');
  if (!AUTH_TYPES.includes(def.authType)) errs.push('authType');
  if (!Array.isArray(def.scope) || !def.scope.length || def.scope.some((s) => !CONNECTOR_SCOPES.includes(s))) errs.push('scope');
  if (typeof def.description !== 'string' || !def.description.trim()) errs.push('description');
  if (!Array.isArray(def.actions) || !def.actions.length) errs.push('actions');
  const seen = new Set();
  for (const action of Array.isArray(def.actions) ? def.actions : []) {
    if (!action || typeof action !== 'object') { errs.push('action'); continue; }
    if (typeof action.name !== 'string' || !NAME_RE.test(action.name)) errs.push('action.name');
    if (seen.has(action.name)) errs.push('action.duplicate:' + action.name);
    seen.add(action.name);
    if (!CONNECTOR_RISKS.includes(action.risk)) errs.push('action.risk:' + action.name);
    if (typeof action.idempotent !== 'boolean') errs.push('action.idempotent:' + action.name);
    if (!CONNECTOR_SCOPES.includes(action.scope) || !def.scope.includes(action.scope)) errs.push('action.scope:' + action.name);
    if (!action.schema || action.schema.type !== 'object') errs.push('action.schema:' + action.name);
    if (typeof action.description !== 'string' || !action.description.trim()) errs.push('action.description:' + action.name);
    if (!(Number.isInteger(action.timeoutMs) && action.timeoutMs > 0)) errs.push('action.timeoutMs:' + action.name);
    if (typeof action.executor !== 'string' || !action.executor.trim()) errs.push('action.executor:' + action.name);
  }
  return errs;
}

/** 登记一个外部连接器声明（重复 id 显式 TypeError；同名动作冲突也拒绝）。 */
export function registerConnector(def) {
  const errs = validateConnectorDefinition(def);
  if (errs.length) throw new TypeError('registerConnector(' + String(def && def.id) + '): ' + errs.join(','));
  const taken = new Set(allActions().map((a) => a.name));
  for (const action of def.actions) if (taken.has(action.name)) throw new TypeError('registerConnector: 动作名已被占用 ' + action.name);
  if (connectorDefinitionById(def.id)) throw new TypeError('registerConnector: 连接器已登记 ' + def.id);
  registered.set(def.id, Object.freeze({ ...def, scope: Object.freeze([...def.scope]), actions: Object.freeze(def.actions.map((a) => Object.freeze({ ...a }))) }));
  return registered.get(def.id);
}

/** 测试隔离用：清掉测试登记的外部连接器（内置样例永远在）。 */
export function resetRegisteredConnectors() {
  registered.clear();
}

export function listConnectorDefinitions() {
  return [...CONNECTOR_DEFINITIONS, ...registered.values()];
}

export function connectorDefinitionById(id) {
  return listConnectorDefinitions().find((d) => d.id === id) || null;
}

/** 全部动作（含所属连接器与动作定义）。 */
export function allActions() {
  return listConnectorDefinitions().flatMap((def) => def.actions.map((action) => ({ def, action })));
}

export function connectorActionByName(name) {
  const hit = allActions().find((x) => x.action.name === name);
  return hit || null;
}

/** 某个连接器暴露的动作名（管理台/文档用）。 */
export function connectorActionNames(connectorId) {
  const def = connectorDefinitionById(connectorId);
  return def ? def.actions.map((a) => a.name) : [];
}

/**
 * 投影到 runtime/catalog.js 的能力登记（动作自动登记，带 risk / idempotent）。
 * 开关关时由 capability.enabled(env) 过滤，不进口的模型工具列表。
 */
export function connectorCapabilities() {
  return allActions().map(({ def, action }) => ({
    name: action.name,
    kind: 'connector',
    description: action.description,
    schema: action.schema,
    surfaces: ['chat'],
    risk: action.risk,
    confirm: action.risk === 'external' ? 'external_only' : 'never',
    idempotent: action.idempotent,
    cost: { unit: 'call', price: 0, dailyCap: null },
    timeoutMs: action.timeoutMs,
    flag: CONNECTOR_FRAMEWORK_FLAG,
    enabled: (env) => connectorFrameworkEnabled(env),
    connectorId: def.id,
    action: action.name,
  }));
}
