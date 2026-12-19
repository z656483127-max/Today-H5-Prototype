// Agent 底座第一期：现有能力登记（cc 2026-12-10）【L4】
// 定义仍以 lib/tools.js、agentTasks/tools.js 为准（参数说明不复制，直接引用），这里补上统一的
// 风险 / 确认 / 计费 / 超时 / 开关 / 主体；执行器由调用方注入（chat 用 lib/tools executeTool，后台任务用 defaultExecutorTools）。
// 漏登记有测试守着（runtime-registry.test.mjs：lib/tools.js 与后台执行者工具里出现的名字必须都在这里）。
// 定义由入口层（L5）注入：本层不跨级 import lib/tools 与 agentTasks（五层闸门：L4 只依赖 L3）。
import { createRegistry } from './registry.js';
import { toolDefinitions, runChatTool, agentToolRunners } from '../chat/toolDefs.js';
import { connectorCapabilities } from '../capabilities/connector/contract.js';
import { callConnectorAction } from '../capabilities/connector/service.js';

// 超时口径：统一入口的超时是外层保险，必须比执行器自己的超时更长（12-10 实测：web_search 内层 60s、外层曾设 20s → 2 次被提前掐断）。
// 风险口径：read 只读；self_write 只写他自己的数据（任务/记忆/文件/后台任务）；external 对外发出（发消息、付款，目前没有）
const META = {
  weather_get: { risk: 'read', timeoutMs: 30000 },
  date_calc: { risk: 'read', timeoutMs: 2000, surfaces: ['chat', 'agent'] },
  calc: { risk: 'read', timeoutMs: 2000, surfaces: ['chat', 'agent'] },
  news_search: { risk: 'read', timeoutMs: 30000 },
  memory_search: { risk: 'read', timeoutMs: 15000, surfaces: ['chat', 'agent'] },
  ask_user: { risk: 'read', timeoutMs: 5000, surfaces: ['chat', 'agent'] },
  task_create: { risk: 'self_write', timeoutMs: 10000 },
  task_complete: { risk: 'self_write', timeoutMs: 10000, idempotent: true }, // 完成同一条两次结果相同
  task_cancel: { risk: 'self_write', timeoutMs: 10000 },
  task_reschedule: { risk: 'self_write', timeoutMs: 10000 },
  // 2026-12-19：写入口（日程/例程/产物/记忆改删）此前漏登记 → 默认被当成 read。
  // 只修风险/幂等元数据，不改执行器、不改变确认策略（confirm 仍是 external_only；审批 UI 另做）。
  event_create: { risk: 'self_write', idempotent: false },
  routine_create: { risk: 'self_write', idempotent: false },
  artifact_generate: { risk: 'self_write', idempotent: false },
  update_memory: { risk: 'self_write', idempotent: false },
  forget_memory: { risk: 'self_write', idempotent: false },
  generate_document: { risk: 'self_write', timeoutMs: 120000, cost: { unit: 'call', price: 0, dailyCap: 30 } },
  generate_visual_page: { risk: 'self_write', timeoutMs: 120000, cost: { unit: 'call', price: 0, dailyCap: 30 } },
  agent_task_create: { risk: 'self_write', timeoutMs: 10000, cost: { unit: 'call', price: 0, dailyCap: 20 } },
  agent_task_list: { risk: 'read', timeoutMs: 5000 },
  agent_task_message: { risk: 'self_write', timeoutMs: 5000 },
  agent_task_stop: { risk: 'self_write', timeoutMs: 5000 },
  // 后台执行者
  web_search: { risk: 'read', timeoutMs: 65000, surfaces: ['agent'], cost: { unit: 'call', price: 0, dailyCap: 200 }, flag: null },
  web_fetch: { risk: 'read', timeoutMs: 30000, surfaces: ['agent'], cost: { unit: 'call', price: 0, dailyCap: 200 }, flag: null },
  finish: { risk: 'read', timeoutMs: 5000, surfaces: ['agent'] },
};
// 不走工具调用、但同样是花钱的外部能力：只登记用于计费与留痕（kind=suite/internal，不进模型工具列表）
const SUITE = [
  { name: 'ds_web_tools', kind: 'suite', description: 'DeepSeek 官方联网搜索/读链接（服务端工具轮次）', flag: 'TOMORROW_SUITE_WEB_TOOLS', enabled: (e) => e.TOMORROW_SUITE_WEB_TOOLS !== '0', timeoutMs: 120000, cost: { unit: 'call', price: 0, dailyCap: null } },
  { name: 'ds_files', kind: 'internal', description: 'DeepSeek 官方 Files API（附件/读进记忆主路）', flag: 'TOMORROW_DS_FILES', enabled: (e) => e.TOMORROW_DS_FILES !== '0', timeoutMs: 60000, cost: { unit: 'call', price: 0, dailyCap: null } },
  { name: 'ds_ocr', kind: 'internal', description: 'DeepSeek OCR（图片/扫描 PDF 兜底，按页计费）', flag: 'TOMORROW_OCR_ENABLED', enabled: (e) => e.TOMORROW_OCR_ENABLED !== '0', timeoutMs: 180000, cost: { unit: 'page', price: 0, dailyCap: null } },
];
const EMPTY_SCHEMA = { type: 'object', properties: {}, additionalProperties: true };

function fromDefinition(def, kind, defaultSurfaces) {
  const f = def.function;
  const m = META[f.name] || {};
  return {
    name: f.name, kind, description: f.description, schema: f.parameters || EMPTY_SCHEMA,
    surfaces: m.surfaces || defaultSurfaces,
    risk: m.risk || 'read', confirm: m.confirm || 'external_only',
    // 重复执行是否安全（基座补全 #5）：未声明时只读=安全、写=不安全
    idempotent: typeof m.idempotent === 'boolean' ? m.idempotent : (m.risk || 'read') === 'read',
    cost: m.cost || { unit: 'call', price: 0, dailyCap: null },
    timeoutMs: m.timeoutMs || 20000, flag: m.flag === undefined ? null : m.flag,
  };
}

/**
 * 现有能力的完整注册表（每次新建，测试与运行时各自持有）。
 * defs：{ chatTools:[...TOOLS,...MEMORY_TOOLS,...AGENT_TOOLS], skillTools: skillToolDefinitions(), executorTools: EXECUTOR_TOOLS }
 */
export function buildCatalog({ chatTools = [], skillTools = [], executorTools = [] } = {}) {
  const reg = createRegistry();
  const seen = new Set();
  const add = (cap) => { if (seen.has(cap.name)) return; seen.add(cap.name); reg.register(cap); };
  // skills 也被 lib/tools.js 拼进 TOOLS；若只按 chatTools 先登记，会以默认 read 落入注册表，
  // 后面 skillTools 循环因重名被跳过 → 技能写任务/产物却被标成只读。先按名字补正。
  const skillNames = new Set((skillTools || []).map((d) => d && d.function && d.function.name).filter(Boolean));
  for (const d of chatTools) {
    const cap = fromDefinition(d, 'tool', ['chat']);
    if (skillNames.has(cap.name)) { cap.risk = 'self_write'; cap.idempotent = false; }
    add(cap);
  }
  for (const d of skillTools) add({ ...fromDefinition(d, 'skill', ['chat']), risk: 'self_write', idempotent: false });
  for (const d of executorTools) {
    if (seen.has(d.function.name)) { // 主控和后台共用名字（memory_search / ask_user）：同一条能力、两个主体
      continue;
    }
    add(fromDefinition(d, 'tool', ['agent']));
  }
  for (const s of SUITE) add({ ...s, surfaces: ['chat', 'agent'], schema: EMPTY_SCHEMA, risk: 'read', confirm: 'never', idempotent: true });
  // G2 连接器层（2026-12-11）：连接器声明的动作自动登记成能力（kind=connector，risk/idempotent 来自声明）；
  // 开关 TOMORROW_CONNECTORS_V1 默认关（enabled 过滤，不进模型工具列表）；执行器统一走连接器服务
  // （授权状态机 + 作用域 + 密文令牌三重校验，撤销后调用显式被拒）。
  for (const connectorCap of connectorCapabilities()) {
    const action = connectorCap.action;
    add({
      ...connectorCap,
      run: (args, ctx = {}) => callConnectorAction({
        actor: ctx.actor, action, args, env: ctx.env, now: Date.now(), signal: ctx.signal,
      }),
    });
  }
  return reg;
}

// 运行时用：进程内建一次的完整注册表 + 聊天工具执行器（定义来自 L2 chat/toolDefs）
let defaultCatalog = null;
export function defaultCatalogOnce() { return (defaultCatalog ||= buildCatalog(toolDefinitions())); }
export { runChatTool, agentToolRunners };
