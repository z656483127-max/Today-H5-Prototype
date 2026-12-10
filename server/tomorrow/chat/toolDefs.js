// 工具定义与执行器的出口（cc 2026-12-10，底座第一期）【L2】：把 L1 的 lib/tools、lib/skills 与后台执行者工具定义交给 L3 注册表，
// 按五层闸门只做相邻层转交，不加逻辑。
import { TOOLS, MEMORY_TOOLS, AGENT_TOOLS, CALC_TOOLS, executeTool } from '../../../lib/tools.js';
import { skillToolDefinitions } from '../../../lib/skills.js';
import { EXECUTOR_TOOLS, defaultExecutorTools } from '../agentTasks/tools.js';

export function toolDefinitions() {
  return { chatTools: [...TOOLS, ...MEMORY_TOOLS, ...AGENT_TOOLS, ...CALC_TOOLS], skillTools: skillToolDefinitions(), executorTools: EXECUTOR_TOOLS };
}
export function runChatTool(name, args, ctx) { return executeTool(name, args, ctx); }
/** 后台执行者工具的默认实现（web_search / web_fetch / memory_search） */
export function agentToolRunners({ actor, env }) { return defaultExecutorTools({ actor, env }); }
