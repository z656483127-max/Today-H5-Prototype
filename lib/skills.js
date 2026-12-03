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

export const SKILLS = Object.freeze([
  {
    id: 'meeting_minutes',
    toolName: 'skill_meeting_minutes',
    name: '会议纪要整理',
    category: '办公',
    description: '把一段会议记录整理成结构化纪要：议题与讨论、结论、待办（负责人/时间没提到就标“待定”，不编造）。',
    whenToUse: '用户说「帮我整理会议纪要」「这段会议记录归纳一下」「把刚才的讨论变成结论和待办」时使用。',
    executor: 'meeting_minutes',
    examples: ['帮我整理一份会议纪要：今天和设计过了新版首页，结论是下周一先上灰度…'],
    params: {
      type: 'object',
      properties: {
        transcript: { type: 'string', description: '会议记录/语音转写原文（必填）' },
        title: { type: 'string', description: '会议标题，可空' },
        attendees: { type: 'string', description: '参会人，可空（如“张三、李四”）' },
      },
      required: ['transcript'],
      additionalProperties: false,
    },
  },
  {
    id: 'weekly_report',
    toolName: 'skill_weekly_report',
    name: '周报生成',
    category: '办公',
    description: '把这周做的事整理成一份可以直接发送的周报正文：本周完成、进行中、风险与需要支持、下周计划。',
    whenToUse: '用户说「帮我写周报」「把这周做的事整理成周报」「生成一份工作汇报」时使用。',
    executor: 'weekly_report',
    examples: ['帮我写份周报：这周完成了登录改版，正在做首页性能，卡在接口联调…'],
    params: {
      type: 'object',
      properties: {
        points: { type: 'string', description: '这周做的事/要点原文（必填）' },
        audience: { type: 'string', description: '给谁看，如“直属上级”“团队”，可空' },
      },
      required: ['points'],
      additionalProperties: false,
    },
  },
  {
    id: 'todo_breakdown',
    toolName: 'skill_todo_breakdown',
    name: '待办拆解',
    category: '效率',
    description: '把一件事拆成 3-5 个可以立即执行的步骤（动词开头、带完成标准），需要时可直接写进待办。',
    whenToUse: '用户说「这件事怎么拆」「帮我拆成待办」「第一步该做什么」时使用。',
    executor: 'todo_breakdown',
    examples: ['帮我把“准备下周产品评审”拆成待办步骤'],
    params: {
      type: 'object',
      properties: {
        task: { type: 'string', description: '要拆解的一件事（必填）' },
        deadline: { type: 'string', description: '截止时间/节点，可空' },
        createTasks: { type: 'boolean', description: '是否把拆出的步骤直接写进用户待办（默认 false，只在用户明确说“加进待办”时传 true）' },
      },
      required: ['task'],
      additionalProperties: false,
    },
  },
  {
    id: 'data_table',
    toolName: 'skill_data_table',
    name: '数据表格生成',
    category: '办公',
    description: '把描述的数据整理成 Markdown 表格，并生成可下载的 Excel（xlsx）文件。',
    whenToUse: '用户说「把数据整理成表格」「生成一个 Excel」「把这些数据列成表」时使用。',
    executor: 'data_table',
    examples: ['把这三个渠道的转化数据整理成表格：A 渠道 1200 访问 36 单…'],
    params: {
      type: 'object',
      properties: {
        description: { type: 'string', description: '数据描述/原始数据（必填）' },
        title: { type: 'string', description: '表格标题，可空' },
      },
      required: ['description'],
      additionalProperties: false,
    },
  },
  {
    id: 'message_draft',
    toolName: 'skill_message_draft',
    name: '邮件/消息草稿',
    category: '沟通',
    description: '按用户意图写一份可直接发送的邮件或消息草稿，语气可指定。',
    whenToUse: '用户说「帮我写封邮件」「起草一条消息」「怎么回复他比较好」时使用。',
    executor: 'message_draft',
    examples: ['帮我写封邮件请假：下周三请一天假，手头工作已经交接给小李'],
    params: {
      type: 'object',
      properties: {
        intent: { type: 'string', description: '想表达的意思/要达成的目的（必填）' },
        channel: { type: 'string', enum: ['email', 'message'], description: '邮件还是即时消息，默认 email' },
        tone: { type: 'string', description: '语气，如“正式”“简短”“友好”，可空' },
        recipient: { type: 'string', description: '收件人/称呼对象，可空' },
      },
      required: ['intent'],
      additionalProperties: false,
    },
  },
  {
    id: 'daily_review',
    toolName: 'skill_daily_review',
    name: '每日复盘',
    category: '反思',
    description: '读用户当天的任务与记忆，生成今天做了哪些、推进到哪、卡在哪、明天先做哪一件的复盘要点。',
    whenToUse: '用户说「帮我复盘今天」「今天做了什么」「总结一下今天」时使用。',
    executor: 'daily_review',
    examples: ['帮我复盘一下今天'],
    params: {
      type: 'object',
      properties: {
        focus: { type: 'string', description: '想重点复盘的角度，可空（如“时间花在哪了”）' },
      },
      required: [],
      additionalProperties: false,
    },
  },
]);

const BY_ID = new Map(SKILLS.map((skill) => [skill.id, skill]));
const BY_TOOL = new Map(SKILLS.map((skill) => [skill.toolName, skill]));

export function findSkill(id) {
  return BY_ID.get(String(id || '')) || null;
}

export function findSkillByTool(name) {
  const key = String(name || '');
  return BY_TOOL.get(key) || BY_ID.get(key) || null;
}

function skillSummary(skill) {
  return {
    object: 'skill',
    id: skill.id,
    name: skill.name,
    category: skill.category,
    description: skill.description,
    whenToUse: skill.whenToUse,
    examples: [...skill.examples],
    params: skill.params,
    toolName: skill.toolName,
    executor: skill.executor,
    source: 'builtin',
    version: '1.0.0',
    enabled: true,
  };
}

/** 技能清单（给 GET /api/tomorrow/skills 与前端“我能做这些”用）。 */
export function listSkills() {
  return SKILLS.map(skillSummary);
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
