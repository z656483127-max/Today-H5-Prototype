// Shared immutable skill declarations and pure catalog projection, no execution or I/O.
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
