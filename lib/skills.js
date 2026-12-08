// 技能（Skills）——一组可被模型直接调用的能力包（内测版）。
//
// 对标 today 的「技能」：不是零散的查询工具，而是带目标、带输出结构的「技能包」——
// 用户用一句自然语言说需求（“帮我整理一份会议纪要：…”），模型选技能、填参数，
// 执行器产出结构化结果（议题/结论/待办、周报正文、待办清单、表格…）。
//
// 分层边界（五层架构 L1 基础能力层）：
// - 本文件只声明「技能清单」并做参数校验/分发：id、名称、说明、参数、触发语、执行器 id。
// - 真正执行在 server/tomorrow/skills/engine.js（L2）；文档渲染 / 任务写入等下层能力
//   由调用方经 ctx 注入（generateDocument / createTask），本层不 import 任何 L3/L4 模块。
// - lib/tools.js 把 skillToolDefinitions() 拼进 TOOLS，模型以 skill_<id> 调用。

/** 单技能输入上限（字符数）。超过则拒绝并提示分段，不静默截断。 */
export const SKILL_INPUT_MAX = 20000;

import {SKILLS,listSkills} from '../server/tomorrow/contracts/skillsCatalog.js';
export {SKILLS,listSkills};
const BY_ID = new Map(SKILLS.map((skill) => [skill.id, skill]));
const BY_TOOL = new Map(SKILLS.map((skill) => [skill.toolName, skill]));

export function findSkill(id) {
  return BY_ID.get(String(id || '')) || null;
}

export function findSkillByTool(name) {
  const key = String(name || '');
  return BY_TOOL.get(key) || BY_ID.get(key) || null;
}

/** OpenAI 工具定义：模型以 skill_<id> 调用。 */
export function skillToolDefinitions() {
  return SKILLS.map((skill) => ({
    type: 'function',
    function: {
      name: skill.toolName,
      description: skill.name + '：' + skill.description + ' 触发：' + skill.whenToUse,
      parameters: skill.params,
    },
  }));
}

export function skillToolNames() {
  return SKILLS.map((skill) => skill.toolName);
}

function requiredParams(skill) {
  const required = skill && skill.params && skill.params.required;
  return Array.isArray(required) ? required : [];
}

function normalizeArgs(args) {
  return args && typeof args === 'object' && !Array.isArray(args) ? args : {};
}

function validateInput(skill, args) {
  const properties = (skill.params && skill.params.properties) || {};
  for (const key of requiredParams(skill)) {
    const value = args[key];
    if (typeof value !== 'string' || !value.trim()) {
      const label = (properties[key] && properties[key].description) || key;
      return { ok: false, code: 'skill.invalid_input', text: '「' + skill.name + '」还缺内容：' + label.replace(/（必填）$/, '') + '。补充后我再执行。' };
    }
    if (Array.from(value).length > SKILL_INPUT_MAX) {
      return { ok: false, code: 'skill.input_too_long', text: '「' + skill.name + '」的输入太长（上限 ' + SKILL_INPUT_MAX + ' 字），请分段再试。' };
    }
  }
  return null;
}

function normalizeResult(skill, result) {
  if (!result || typeof result !== 'object') {
    return { ok: false, code: 'skill.empty_result', text: '技能「' + skill.name + '」没有返回结果。' };
  }
  const text = typeof result.text === 'string' ? result.text.trim() : '';
  if (!text) {
    return { ok: false, code: result.code || 'skill.empty_result', text: '技能「' + skill.name + '」没有返回内容。' };
  }
  return {
    ok: result.ok !== false,
    ...(result.code ? { code: result.code } : {}),
    text,
    data: { skill: skill.id, ...(result.data && typeof result.data === 'object' ? result.data : {}) },
  };
}

/**
 * 执行一个技能（供 lib/tools.js 与 HTTP 入口共用）。
 * ctx.runSkill 存在时优先使用（由 server 层注入，便于测试/替换）；
 * 否则按 L1→L2 单级依赖加载 server/tomorrow/skills/engine.js（与 askUser 的注入策略一致）。
 */
export async function executeSkill(toolNameOrId, args, ctx) {
  const skill = findSkillByTool(toolNameOrId);
  if (!skill) return { ok: false, code: 'skill.unknown', text: '未知技能：' + String(toolNameOrId || '') };
  const input = normalizeArgs(args);
  const invalid = validateInput(skill, input);
  if (invalid) return invalid;
  try {
    const result = ctx && typeof ctx.runSkill === 'function'
      ? await ctx.runSkill(skill, input, ctx)
      : await (await import('../server/tomorrow/skills/engine.js')).runSkill(skill, input, ctx || {});
    return normalizeResult(skill, result);
  } catch (error) {
    return {
      ok: false,
      code: 'skill.executor_error',
      text: '技能「' + skill.name + '」执行失败：' + String((error && error.message) || error).slice(0, 200),
    };
  }
}
