import { dateCalc, calc, calcStatement } from './calc.js';

export { calcStatement };
import { executeSkill, findSkillByTool, skillToolDefinitions, skillToolNames } from './skills.js';

export const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'weather_get',
      description: '查询当前城市（天津）的实时天气与今明两天预报',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'news_search',
      description: '获取今天值得关注的科技/生活资讯标题（最多 6 条）',
      parameters: { type: 'object', properties: { topic: { type: 'string', description: '主题关键词，可空' } }, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'generate_document',
      description: '把 Markdown 内容渲染成可下载文档（pptx 演示 / xlsx 表格 / pdf 文档 / docx 报告），生成后返回文件信息供前端下载',
      parameters: {
        type: 'object',
        properties: {
          format: { type: 'string', enum: ['pptx', 'xlsx', 'pdf', 'docx'], description: '文档格式' },
          title: { type: 'string', description: '文档标题' },
          docId: { type: 'string', description: '要改的已有文档 id（带它=给该文档加新版本；不带=按标题新建/归并）' },
          markdown: { type: 'string', description: 'Markdown 正文（标题/段落/列表/表格）' },
        },
        required: ['format', 'title', 'markdown'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'generate_visual_page',
      description: '按用户要求生成一个可视化 H5 页面（数字卡片 / 表格 / 分节报告，手机可看、深浅色自适应），返回链接供用户点开。用户要 PPT 演示/幻灯片时也可以用它做网页版（不要手写代码）',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '页面标题' },
          markdown: { type: 'string', description: '页面正文 Markdown：用 # / ## 分节、- 列点、| a | b | 表格；关键数字写成「- 45 项 | 记忆链验收」，会自动变成顶部数字卡' },
          subtitle: { type: 'string', description: '副标题，可空' },
        },
        required: ['title', 'markdown'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'ask_user',
      description: '信息不足时向用户结构化提问（给出 2-10 个选项，也可让用户自由回答）。'
        + '支持一次提 1-3 个问题：questions:[{title,type,options}]（type=select 单选/multi 多选/text 自由输入/time 时间；'
        + 'select/multi 给 2-10 个选项字符串；text/time 不给选项）。也接受旧参数 question/options 单问。',
      parameters: {
        type: 'object',
        properties: {
          question: { type: 'string', description: '要问的问题（旧参数，单问）' },
          options: { type: 'array', items: { type: 'string' }, description: '选项（旧参数，2-6 个）' },
          allowFreeText: { type: 'boolean', description: '是否允许自由文本回答，默认 true' },
          questions: {
            type: 'array',
            description: '问题列表，1-3 个',
            minItems: 1,
            maxItems: 3,
            items: {
              type: 'object',
              properties: {
                title: { type: 'string', description: '问题文案' },
                type: { type: 'string', enum: ['select', 'multi', 'text', 'time'], description: 'select=单选 multi=多选 text=自由输入 time=时间' },
                options: { type: 'array', items: { type: 'string' }, description: 'select/multi 必填 2-10 个；text/time 不填' },
              },
              required: ['title', 'type'],
              additionalProperties: false,
            },
          },
          skipLabel: { type: 'string', description: '跳过按钮文案，默认「跳过」' },
          collects: { type: 'string', description: '收集类别：object/content/cadence/time/timezone/condition' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'task_create',
      description: '为用户创建一个"到点要做的事"：提醒我 / 跟进 / 安排 / 到点 / 截止这类。'
        + '只有明确要"记住这件事、到点提醒、按时完成"时才用；'
        + '要产出物（文档 / PPT / 表格 / 页面 / 可视化 / 报告）不要用本工具，用 generate_document 或 generate_visual_page。'
        + '调用成功即真正建好并出现在任务页，不需要用户再确认；回执直接说已建好。',
      parameters: {
        type: 'object',
        properties: { title: { type: 'string', description: '任务标题' }, dueAt: { type: 'string', description: '截止时间 ISO，可选' } },
        required: ['title'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'task_complete',
      description: '他说某件事已经办完了（交了/去过了/搞定了/做完了）时，把任务清单里对应的那件标成完成。name 填任务清单里的名字；对不上清单就别调用。',
      parameters: {
        type: 'object',
        properties: { name: { type: 'string', description: '任务清单里那件事的名字，如「交房租」' } },
        required: ['name'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'task_cancel',
      description: '他明确说不做了/取消/删掉某件任务或某条日程提醒（面试取消了、那个提醒不要了、刚才那个提醒删了吧）时调用：先在任务清单里对，对不上再到未来的日程提醒里对。name 填任务名或提醒标题；对不上或拿不准是哪件就先问，别调用。他明确说了取消就直接调用（不用让他自己去任务页点）；只是犹豫（「要不算了吧？」）才先确认一句。取消后不能恢复，回执时说一句。',
      parameters: {
        type: 'object',
        properties: { name: { type: 'string', description: '任务清单里那件事的名字' } },
        required: ['name'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'task_reschedule',
      description: '他要把某件任务或某条日程提醒改到别的时间（改到后天/推到下午三点/改成11点）时调用：改的是原来那条，不要另建一条。name 填任务名或提醒标题；dueAt 填新的时间（ISO 8601，带时区，按系统给的"现在"推算）；他没说具体到哪天哪个时间就先问，别猜。',
      parameters: {
        type: 'object',
        properties: { name: { type: 'string', description: '任务清单里那件事的名字' }, dueAt: { type: 'string', description: '新的到期时间 ISO 8601，如 2026-12-09T15:00:00+08:00' } },
        required: ['name', 'dueAt'],
        additionalProperties: false,
      },
    },
  },
  // 2026-12-14 工作闭环（后端优先·工作与生成）：日程/提醒、定时例程、产物生成（结构化，不靠模型手写 HTML）
  {
    type: 'function',
    function: {
      name: 'event_create',
      description: '为用户建一条日程/一次性提醒（「明天9点上课」「明天8点半提醒我上课」）。start 用 ISO 8601 带时区（+08:00）；'
        + '用户说「提醒我/叫我」时 reminders 传 [{minutesBefore:0}]（准点）或提前分钟数；纯日程不传 reminders。建好即落库，回执直接说已记到日程。',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '日程标题（如 上课/开会）' },
          start: { type: 'string', description: '开始时间 ISO 8601，如 2026-12-15T09:00:00+08:00' },
          end: { type: 'string', description: '结束时间 ISO 8601，可选' },
          allDay: { type: 'boolean', description: '是否全天，可选' },
          location: { type: 'string', description: '地点，可选' },
          reminders: { type: 'array', items: { type: 'object', properties: { minutesBefore: { type: 'integer', minimum: 0 } }, required: ['minutesBefore'], additionalProperties: false }, description: '提前 N 分钟提醒（0=准点），可选' },
        },
        required: ['title', 'start'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'routine_create',
      description: '为用户建一条定时例程（「以后每天9点提醒我上课」「每周一9点提醒我开周会」）。schedule：{type:"daily",at:"HH:mm"} 或 {type:"weekly",at:"HH:mm",days:[0-6]} 或 {type:"monthly",at:"HH:mm",day:1-31}；'
        + '提醒类传 action:{type:"message",text:"上课提醒"}。建好即落库（只建 1 条例程，不建 N 条任务），回执说已建定时任务。',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '例程标题（如 上课）' },
          schedule: { type: 'object', description: '时间表对象：{type:"daily",at:"09:00"} / {type:"weekly",at:"09:00",days:[1]} / {type:"monthly",at:"09:00",day:5}' },
          action: { type: 'object', description: '到点动作：{type:"message",text:"...提醒"}（默认 message）' },
        },
        required: ['title', 'schedule'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'artifact_generate',
      description: '把用户的数据生成一份结构化产物（文档 docx 或可视化 H5 页）。kind=document 时 template 用 proposal/weekly/review/plan；'
        + 'kind=visual 时 template 用 project-status/timeline/compare/data-report/retro。服务端只从真实来源（任务/日程/记忆/项目）取内容，'
        + '缺数据会标「待补充」并返回 gaps——不要自己编数字或手写 HTML。可带 projectId/taskId 把产物挂到项目/任务。',
      parameters: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['document', 'visual'], description: 'document=可下载文档；visual=可视化页面' },
          template: { type: 'string', description: '模板：proposal/weekly/review/plan 或 project-status/timeline/compare/data-report/retro' },
          title: { type: 'string', description: '产物标题' },
          projectId: { type: 'string', description: '挂到项目（可选）' },
          taskId: { type: 'string', description: '挂到任务（可选）' },
          userNotes: { type: 'string', description: '用户补充说明（可选）' },
          requestKey: { type: 'string', description: '幂等键（可选；重复同请求不重复建）' },
        },
        required: ['kind', 'template', 'title'],
        additionalProperties: false,
      },
    },
  },
  // 技能（Skills，内测）：一键能力包。声明在 lib/skills.js（L1），执行器在 server 层经 ctx 注入。
  ...skillToolDefinitions(),
];

// B3（cc 2026-12-08，对齐 Today L3-09「索引有预算上限，条目多了会省略，这时我靠检索去找」）：只读的记忆查询工具。
// 不放进 TOOLS（普通轮的请求形状不变）；只在记忆放不下（索引有省略 / 原话走检索档）时由 chat/context 额外提供。
export const MEMORY_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'memory_search',
      description: '查他的记忆和他以前说过的原话（只读、只查他本人的）。系统给你的记忆索引有省略、或你需要的细节不在上面时调用；' +
        'query 用他问的事情的关键词（人名、地点、物品、事件），可以换几种说法用空格隔开；' +
        '也可以不写 query，改给 topic（主题名，先用 list_memory_topics 看有哪些主题；如 topic="居住生活"）按主题把本人该主题的生效记忆读出来（最多 10 条/4000B）。' +
        '先看画像/上文/记忆索引：已经有答案就直接回答，不要再查；同一工具+同一参数不要重复调用（重复只会复用上次结果，不会得到新东西）。' +
        '结果带日期原文，按最新的说法答；查不到就说没听他提过，别编；查到了能答就直接答。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '要查的关键词，如「成都 出差 回来」' },
          topic: { type: 'string', description: '可选：按主题读（先 list_memory_topics 看主题名）；给了 topic 时 query 可留空' },
          limit: { type: 'integer', description: '可选：topic 模式下最多读几条（1–10，默认 10）' },
        },
        required: [],
        additionalProperties: false,
      },
    },
  },
  // 2026-12-14 语义补偿 T1.2：主题目录工具（对齐 XAgent list_memory_topics）——模型找不到词面时先看目录，再按主题读。
  {
    type: 'function',
    function: {
      name: 'list_memory_topics',
      description: '列出他的记忆主题和每个主题的条数（只读、本人）。当系统给的【记忆主题目录】被截断、或你要确认有哪些主题可查时调用；' +
        '目录不是命中保证——看到相关主题后，用 memory_search 并带上 topic（如 topic="居住生活"）去读该主题下的事实。',
      parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
    },
  },
  // 批次 C（2026-12-13，对齐 xagent update/forget 工具）：模型可以自己修正/遗忘记忆，但必须逐字引用原文。
  {
    type: 'function',
    function: {
      name: 'update_memory',
      description: '更正一条记忆（改动它的说法）。只在他明确说这条记错了/要改成…/纠正一下时用。' +
        'quote 必须逐字引用这条记忆的原文（或他说过的那句原话），不许改写——系统会逐字核对，对不上就拒绝。' +
        'factId 用记忆索引里给出的编号；不确定是哪条就先调 memory_search 找。改成什么写 text。',
      parameters: {
        type: 'object',
        properties: {
          factId: { type: 'string', description: '要更正的那条记忆的编号' },
          quote: { type: 'string', description: '逐字引用这条记忆的原文（不许改写）' },
          text: { type: 'string', description: '更正后的说法（≤300 字）' },
          version: { type: 'integer', description: '可选：他知道的版本号（对不上会拒绝，防覆盖别人的更新）' },
        },
        required: ['factId', 'quote', 'text'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'forget_memory',
      description: '忘掉/删掉一条记忆。只在他明确说别再提这件事/把这条忘掉/删掉这条记忆时用。' +
        'quote 必须逐字引用这条记忆的原文，系统逐字核对，对不上就拒绝。删了就没了，不确定就问清楚再删。',
      parameters: {
        type: 'object',
        properties: {
          factId: { type: 'string', description: '要忘掉的那条记忆的编号' },
          quote: { type: 'string', description: '逐字引用这条记忆的原文（不许改写）' },
        },
        required: ['factId', 'quote'],
        additionalProperties: false,
      },
    },
  },
];

// 后台任务（cc 2026-12-08，AGENT-ROLES §9；对齐 Today Agent / AgentList / SendMessageToAgent / StopAgent）：
// 主控把要花时间的事（查资料、调研对比、整理一份东西）派给任务执行者在后台做，结果自动发回这个对话。
// 不放进 TOOLS（普通轮请求形状不变）；开关 TOMORROW_AGENT_TASKS 开着、且这轮像是要派活或有在跑的任务时由 chat/context 额外提供。
export const AGENT_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'agent_task_create',
      description: '派一个后台任务：需要联网查资料、多方对比、读好几个网页、整理成一份结果这类要花几分钟的事，交给后台去做，做完结果自动发到这个对话。' +
        '一两句话就能答的、你已经知道的、只是要建个提醒的（用 task_create）都别派。brief 必须自包含：执行者看不到这段对话，要把他要什么、范围、地点/时间、偏好、要的产出形式都写进去。' +
        '派完照实告诉他「已经派出去了，查完会发到这里」，别假装已经有结果。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '任务名，10 字左右，如「杭州周末亲子去处」' },
          kind: { type: 'string', enum: ['research', 'generic'], description: 'research：要联网调研、给出处；generic：其它' },
          brief: { type: 'string', description: '自包含的任务说明（他要什么、范围、条件、产出形式）' },
        },
        required: ['name', 'kind', 'brief'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'agent_task_list',
      description: '看后台任务的进度和结果（他问「查好了吗 / 那个任务怎么样了」时用）。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    function: {
      name: 'agent_task_message',
      description: '给还在跑的后台任务补充要求（他中途改主意或加条件时用）；任务停下来「等你回答」时，用它把他的回答原话交给任务，任务会接着做。name 填任务名；已经结束的任务补充不了，要就重新派。',
      parameters: {
        type: 'object',
        properties: { name: { type: 'string', description: '任务名' }, text: { type: 'string', description: '补充的要求' } },
        required: ['name', 'text'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'agent_task_stop',
      description: '停掉一个后台任务。只有他明确说不要了/停掉时才调用。',
      parameters: { type: 'object', properties: { name: { type: 'string', description: '任务名' } }, required: ['name'], additionalProperties: false },
    },
  },
];

// 基座补全 #6（2026-12-11）：确定性计算工具。不放进 TOOLS（普通轮请求形状不变）；
// 开关 TOMORROW_CALC_TOOLS=1 且这句话像要算日期/算数时（lib/calc.js calcStatement）由 chat/context 额外提供。
export const CALC_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'date_calc',
      description: '日期推算（按北京时间日历日，代码算，不要心算）：某天加减几天/几周/几个月、「下周三/下下周五」是几号、两个日期相差几天、某天星期几。' +
        '「下周X」= weekday X + week_offset 1；「下下周X」= week_offset 2；「三天后」= add_days 3；「还有几天到 12 月 25 日」= to 2026-12-25。',
      parameters: {
        type: 'object',
        properties: {
          from: { type: 'string', description: '起点 YYYY-MM-DD，不填=今天' },
          add_days: { type: 'integer' }, add_weeks: { type: 'integer' }, add_months: { type: 'integer' },
          weekday: { type: 'integer', description: '1-7，周一到周日' },
          week_offset: { type: 'integer', description: '配合 weekday：0 本周，1 下周，2 下下周，-1 上周' },
          to: { type: 'string', description: '另一个日期 YYYY-MM-DD：算相差几天' },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'calc',
      description: '精确计算算式（代码算，不要心算）：四则运算、百分比、乘方、括号。用于算钱、分摊、折扣、单价、增长率等。',
      parameters: {
        type: 'object',
        properties: { expression: { type: 'string', description: '算式，如「(268+132)*0.85/3」「1200*15%」' } },
        required: ['expression'],
        additionalProperties: false,
      },
    },
  },
];

export const TOOL_RISK = {
  'date_calc': 'low', 'calc': 'low',
  'memory_search': 'low',
  'agent_task_create': 'low', 'agent_task_list': 'low', 'agent_task_message': 'low', 'agent_task_stop': 'low',
  'weather_get': 'low', 'news_search': 'low', 'task_create': 'low', 'task_complete': 'low', 'task_cancel': 'low', 'task_reschedule': 'low', 'generate_document': 'low', 'ask_user': 'low',
  ...Object.fromEntries(skillToolNames().map((name) => [name, 'low'])),
};

// TM0-03：有副作用（写本地/外部状态）的工具。legacy 聊天路径不得直接执行，
// 必须经统一 Proposal/Approval/Executor（TM3 接入前先封闭该旁路）。
export // 内测简化（2026-12-03）：task_create 是用户自己数据域里的低风险写入（写 store.tasks），
// 之前被列进 SIDE_EFFECT_TOOLS 走 Proposal/Approval 链（TM3 未接入）→ 每次建任务都被拒，
// 用户听成「建任务通道锁着」。内测期开放直接执行；真正对外的写操作（发消息等）不在此列。
const SIDE_EFFECT_TOOLS = new Set([]);
export function isSideEffectTool(name) { return SIDE_EFFECT_TOOLS.has(name); }

// Phase1.5B（task-51）：createTask 响应里的“任务本体已落库”证据（与 app/api/chat/route.js、skills/engine.js 同口径）。
// 正常成功是 ok:true + task；若任务已写入但截止时间/收尾失败，route 会返回 ok:false + created:true + task{id,taskId,...}
// （或只带 task.id / task.taskId / 顶层 taskId）。这类“部分成功”绝不能当“没建成”处理，否则会诱导再次建任务。
function createdTaskEvidence(r) {
  if (!r || typeof r !== 'object') return null;
  const rawTask = r.task && typeof r.task === 'object' ? r.task : null;
  const rawId = [rawTask && rawTask.id, rawTask && rawTask.taskId, r.taskId].find((v) => typeof v === 'string' && v.trim());
  if (r.created !== true && r.partial !== true && !rawId) return null;
  const id = rawId ? rawId.trim() : null;
  // 证据可能只带 task.id 或只带 task.taskId / 顶层 taskId：统一补齐 id/taskId，供 taskId/workInfo 等下游直接读。
  const task = rawTask ? { ...rawTask, ...(rawTask.id ? {} : id ? { id } : {}), ...(rawTask.taskId ? {} : id ? { taskId: id } : {}) }
    : id ? { id, taskId: id } : null;
  return { task, id };
}

// 把 createTask 的失败原因整理成“缺了什么信息”的短句：去掉已在文案里出现过的“任务已创建，但…”前缀与句末标点。
function partialCreateReason(message) {
  return String(message || '').replace(/\s+/g, ' ').trim()
    .replace(/^(?:任务已创建|已创建任务|已创建|已经创建)[，,：:；;]?\s*(?:但|不过)?\s*/u, '')
    .replace(/[。.!！]+$/u, '')
    .slice(0, 140);
}

export async function executeTool(name, args, ctx) {
  // 技能（Skills）优先路由：skill_<id> 由 lib/skills.js 做参数校验并分发；
  // 执行器（LLM/文档/待办）在 server 层，因此这里只传 ctx，不跨层 import。
  const skill = findSkillByTool(name);
  if (skill || /^skill_/.test(String(name || ''))) return executeSkill(name, args, ctx);
  const { getWeather, weatherText, getNews, runWebResearch, materialResearchPlanFor, appendReferenceList, appendSourceGapNote } = await import('./sources.js');
  switch (name) {
    case 'date_calc':
      return dateCalc(args || {}, { nowMs: ctx && Number.isFinite(ctx.nowMs) ? ctx.nowMs : Date.now() });
    case 'calc':
      return calc(args || {});
    case 'weather_get': {
      const w = await getWeather();
      return { ok: w.ok, text: weatherText(w), data: w };
    }
    case 'news_search': {
      const n = await getNews();
      if (!n.ok) return { ok: false, code: n.code, text: '资讯源暂时不可用，未取得新闻标题。', data: n };
      return { ok: true, text: n.items.map((x, i) => `${i + 1}. ${x}`).join('\n'), data: n };
    }
    // R8 材料研究前置（2026-12-15）：真实多源联网研究（DeepSeek 官方 web_search 多 query + 官方 Fetch/直连读正文）。
    // 不是普通聊天工具（不放进 TOOLS）：只由 chat/reply 的研究前置阶段经统一入口 invoke('ds_web_tools') 调用，
    // 这样运行账里会留下 ds_web_tools 步骤；runtime 关闭时直接 executeTool 也走同一实现。
    // 参数：{ plan } 或 { text, nowMs, formatHint }；可取消信号由 reply 放在 ctx.__researchSignal。
    case 'ds_web_tools': {
      const a = args && typeof args === 'object' ? args : {};
      let plan = a.plan && typeof a.plan === 'object' ? a.plan : null;
      if (!plan) {
        const text = typeof a.text === 'string' ? a.text : '';
        plan = text ? materialResearchPlanFor(text, { nowMs: Number.isFinite(Number(a.nowMs)) ? Number(a.nowMs) : Date.now(), formatHint: a.formatHint || null }) : null;
      }
      if (!plan) return { ok: false, code: 'research.no_plan', text: '这轮不需要联网研究', data: null };
      const signal = (ctx && (ctx.__researchSignal || ctx.signal)) || null;
      const research = await runWebResearch({ plan, actor: (ctx && ctx.actor) || null, signal, env: process.env, nowMs: plan.nowMs });
      const summary = research.ok
        ? '联网研究完成：检索 ' + research.queries.length + ' 组词、' + research.sources.length + ' 条来源（' + research.topicLabel + '直接相关 ' + research.primaryCount + ' 条；已读正文 ' + research.readCount + ' 条）'
        : '联网研究未取得可用来源：' + String((research.gaps && research.gaps[0]) || research.code || 'research.no_sources').slice(0, 160);
      return { ok: research.ok === true, code: research.ok ? null : (research.code || 'research.no_sources'), text: summary, data: research };
    }
    case 'task_create': {
      // 优先写正式任务存储（ctx.createTask → owner 域 store，任务页能读到）；
      // 无 ctx 时回落 legacy store（本地脚本/单测场景）。
      if (ctx && typeof ctx.createTask === 'function') {
        const r = await ctx.createTask(args);
        if (r && r.ok && r.task && r.partial !== true) {
          return {
            ok: true,
            text: `已创建任务：${r.task.title || args.title || '未命名任务'}（在任务页能看到）`,
            data: r.task,
            // 只给模型（回填），不进用户可见回执：工具已真实落库，禁止再沿历史说「草案/点确认/没法建」。
            hint: '已经真实创建并可在任务页看到。回执直接说「已经建好/记下了，在任务页能看到」；不要说草案、点确认、没法建或让他去任务页建。',
          };
        }
        // Phase1.5B（task-51）：任务已落库、但部分信息（如截止时间）没写入 / 收尾失败。只调用这一次 createTask，
        // 不再重试或走别的写入口；严格不说“没建成”，明确“已创建但不完整、去任务页核对/补写、不要重复创建”。
        // 注意这里保留 ok:true + partial:true：reply.js 的 runTools 只把 ok:true 的 task_create 计入 tasksMade，
        // 否则收尾的 taskUnbackedClaim 会把模型正常的“已创建”回执误更正成“没把待办记上/要我现在重新记一次吗”。
        const created = createdTaskEvidence(r);
        if (created) {
          const task = created.task || null;
          const title = (task && (task.title || task.name)) || args.title || '未命名任务';
          const why = partialCreateReason(r.message);
          return {
            ok: true,
            created: true,
            partial: true,
            text: `任务已创建：「${title}」（在任务页能看到），但部分信息（如截止时间）没有写入${why ? '：' + why : ''}。请到任务页核对或补写，不要重复创建（不用再建一次）。`,
            data: task,
            hint: '任务已经真实创建（任务页里有这条），只是部分信息（如截止时间）没写入；绝对不要再次调用 task_create 或其它写入入口重复创建。回执要如实说：任务已创建，但部分信息（如截止时间）没有写入，请去任务页核对或补写，不要重复创建。',
          };
        }
        return { ok: false, code: 'task.create_failed', text: '任务没建成：' + ((r && r.message) || '任务存储不可用') };
      }
      const mod = await import('./store.js');
      const store = (ctx && ctx.store) || mod.load();
      const task = { id: mod.uid('task'), title: args.title || '未命名任务', status: 'queued', dueAt: args.dueAt || null, createdAt: mod.now(), source: 'tool' };
      store.tasks = Array.isArray(store.tasks) ? store.tasks : [];
      store.tasks.unshift(task);
      store.tasks = store.tasks.slice(0, 100);
      try { mod.save(store); } catch (_) { /* 持久化失败不阻断回复，但如实告知由上层处理 */ }
      return { ok: true, text: `已创建任务：${task.title}（在任务页能看到）`, data: task, hint: '已经真实创建。回执直接说已建好；不要说草案、点确认或没法建。' };
    }
    case 'memory_search': {
      // 执行器在 server 层（chat/context 注入 ctx.searchMemory，绑定本人），不跨层 import
      if (!ctx || typeof ctx.searchMemory !== 'function') return { ok: false, code: 'memory.search_unavailable', text: '当前环境没接入记忆查询' };
      if (!args || (typeof args.query !== 'string' || !args.query.trim()) && (typeof args.topic !== 'string' || !args.topic.trim())) {
        return { ok: false, code: 'memory.invalid_input', text: '要给 query（关键词）或 topic（主题名，可先 list_memory_topics）' };
      }
      const r = await ctx.searchMemory(args || {});
      if (r && r.ok) return { ok: true, text: r.text || '没查到相关的记忆或原话。', data: { count: r.count || 0, ...(r.mode === 'topic' ? { mode: 'topic', topic: r.topic, total: r.total, truncated: r.truncated === true, bytes: r.bytes } : {}), ...(r.concept ? { concept: r.concept } : {}) } };
      return { ok: false, code: (r && r.code) || 'memory.search_failed', text: '记忆查询暂时不可用' };
    }
    case 'list_memory_topics': {
      if (!ctx || typeof ctx.listMemoryTopics !== 'function') return { ok: false, code: 'memory.tools_unavailable', text: '当前环境没接入记忆主题目录' };
      const r = ctx.listMemoryTopics(args || {});
      if (r && r.ok) return { ok: true, text: r.text || '目前还没有主题目录。', data: { count: r.count || 0, total: r.total || 0, topics: r.topics || [], untopiced: r.untopiced || 0 } };
      return { ok: false, code: (r && r.code) || 'memory.topics_failed', text: '记忆主题目录暂时不可用' };
    }
    // 批次 C：模型写记忆（逐字 quote + 版本 CAS，执行器在 L2 memory/memoryTools，由 chat/context 绑定本人）
    case 'update_memory':
    case 'forget_memory': {
      const svc = ctx && (name === 'update_memory' ? ctx.memoryUpdate : ctx.memoryForget);
      if (typeof svc !== 'function') return { ok: false, code: 'memory.tools_unavailable', text: '当前环境没接入记忆修正' };
      const r = await svc(args || {});
      if (r && r.ok) {
        if (name === 'update_memory') {
          return { ok: true, text: '已更正为：' + String(r.fact && r.fact.text || ''), data: { factId: r.fact && r.fact.factId, version: r.version, previous: r.previous } };
        }
        return { ok: true, text: '已忘掉这条：' + String(r.text || ''), data: { factId: r.factId } };
      }
      const code = (r && r.code) || 'memory.write_failed';
      const human = code === 'memory.quote_mismatch' ? '你引用的原文和这条记忆对不上，没改'
        : code === 'memory.version_conflict' ? '这条记忆刚被更新过，没覆盖'
        : code === 'memory.immutable_inferred' || code === 'memory.immutable_denied' || code === 'memory.immutable_taboo' ? '这条是推断/否定/禁忌，得他本人确认才能改'
        : '没改成（' + code + '）';
      return { ok: false, code, text: human };
    }
    // 后台任务：执行器在 server 层（application/agentTasks，由聊天入口绑定本人与本对话后注入 ctx.agentTasks），不跨层 import
    case 'agent_task_create':
    case 'agent_task_list':
    case 'agent_task_message':
    case 'agent_task_stop': {
      const svc = ctx && ctx.agentTasks;
      if (!svc || typeof svc.create !== 'function') return { ok: false, code: 'agent_tasks.unavailable', text: '当前环境没接入后台任务' };
      const a = args || {};
      if (name === 'agent_task_create') {
        const r = await svc.create({ name: a.name, kind: a.kind, brief: a.brief });
        if (r && r.ok) return { ok: true, text: '已派出后台任务「' + r.task.name + '」，做完结果会自动发到这个对话（一般几分钟）。', data: { taskId: r.task.taskId, name: r.task.name, status: r.task.status } };
        return { ok: false, code: (r && r.code) || 'agent_tasks.create_failed', text: '没派成：' + ((r && r.message) || '后台任务暂时不可用') };
      }
      if (name === 'agent_task_list') {
        const r = await svc.list({});
        if (!r || !r.ok) return { ok: false, code: (r && r.code) || 'agent_tasks.list_failed', text: '后台任务列表暂时读不到' };
        const label = { queued: '排队中', planning: '在想怎么做', running: '进行中', pending_user_answer: '等你回答', succeeded: '已完成', failed: '失败', cancelled: '已停止' };
        const lines = r.items.slice(0, 8).map((t) => '- 「' + t.name + '」' + label[t.status] +
          (t.status === 'running' && t.steps.length ? '（刚才：' + t.steps[t.steps.length - 1].text.slice(0, 60) + '）' : '') +
          (t.status === 'pending_user_answer' && t.question ? '：问他「' + t.question.text.slice(0, 80) + '」' : '') +
          (t.status === 'succeeded' && t.result ? '：' + t.result.summary.slice(0, 200) : '') + (t.status === 'failed' && t.error ? '：' + t.error.message : ''));
        return { ok: true, text: lines.length ? lines.join('\n') : '现在没有后台任务。', data: { count: r.items.length } };
      }
      if (name === 'agent_task_message') {
        const r = await svc.message({ name: a.name, text: a.text });
        if (r && r.ok && r.resumed) return { ok: true, text: '已把他的回答交给「' + r.task.name + '」，它接着做了，做完结果发到这里。' };
        if (r && r.ok) return { ok: true, text: '已把补充要求交给「' + r.task.name + '」，它下一步就会按这个调整。' };
        return { ok: false, code: (r && r.code) || 'agent_tasks.message_failed', text: (r && r.message) || '没交上' };
      }
      const r = await svc.stop({ name: a.name });
      if (r && r.ok) return { ok: true, text: '已停掉「' + r.task.name + '」。' };
      return { ok: false, code: (r && r.code) || 'agent_tasks.stop_failed', text: (r && r.message) || '没停成' };
    }
    case 'task_complete': {
      // 执行器在 server 层（按名字对未完成任务 → 处置状态机），由调用方注入；不跨层 import
      if (!ctx || typeof ctx.completeTask !== 'function') return { ok: false, code: 'task.complete_unavailable', text: '当前环境没接入标完成' };
      const r = await ctx.completeTask(args || {});
      if (r && r.ok) return { ok: true, text: '已把「' + r.name + '」标成完成（任务页能撤回）', data: { taskId: r.taskId, name: r.name } };
      return { ok: false, code: (r && r.code) || 'task.complete_failed', text: (r && r.message) || '没标成', hint: r && r.hint, data: { candidates: (r && r.candidates) || [] } };
    }
    case 'task_cancel': {
      if (!ctx || typeof ctx.cancelTask !== 'function') return { ok: false, code: 'task.cancel_unavailable', text: '当前环境没接入取消任务' };
      const r = await ctx.cancelTask(args || {});
      if (r && r.ok && r.kind === 'event') return { ok: true, text: '已把日程提醒「' + r.name + '」（' + (r.when || '') + '）删掉，到点不会再响', data: { eventId: r.eventId, name: r.name, kind: 'event' }, hint: '日程里这条已真实删除；回执直接说删掉了，不要再让他自己去日程里删' };
      if (r && r.ok) return { ok: true, text: '已把「' + r.name + '」取消（取消后不能恢复，要再做得重新建）', data: { taskId: r.taskId, name: r.name } };
      return { ok: false, code: (r && r.code) || 'task.cancel_failed', text: (r && r.message) || '没取消成', hint: r && r.hint, data: { candidates: (r && r.candidates) || [] } };
    }
    case 'task_reschedule': {
      if (!ctx || typeof ctx.rescheduleTask !== 'function') return { ok: false, code: 'task.reschedule_unavailable', text: '当前环境没接入改时间' };
      const r = await ctx.rescheduleTask(args || {});
      if (r && r.ok && r.kind === 'event') return { ok: true, text: '已把日程提醒「' + r.name + '」改到 ' + (r.when || String(args.dueAt)) + '，原来的时间不会再响', data: { eventId: r.eventId, name: r.name, dueAt: r.dueAt, kind: 'event' }, hint: '是改了原来那条，不是新建；回执说改好了，不要说旧的还会响' };
      if (r && r.ok) return { ok: true, text: '已把「' + r.name + '」改到 ' + (r.when || String(args.dueAt)) + '（还要改直接跟我说）', data: { taskId: r.taskId, name: r.name, dueAt: r.dueAt } };
      return { ok: false, code: (r && r.code) || 'task.reschedule_failed', text: (r && r.message) || '没改成', hint: r && r.hint, data: { candidates: (r && r.candidates) || [] } };
    }
    case 'generate_document': {
      // 文档渲染属 L4（documents service），本层（L1）不得直接 import——由调用方注入执行器。
      if (!ctx || typeof ctx.generateDocument !== 'function') {
        return { ok: false, code: 'documents.unavailable', text: '当前环境未接入文档生成能力' };
      }
      // R8：材料研究前置有真实来源时，兜底把「参考来源（真实 URL）」补进正文（模型已列全则原样不动）；
      // 研究失败/零来源时，补「来源说明」如实标来源缺失（不伪造参考来源）。
      let docArgs = args;
      try {
        const refSources = Array.isArray(ctx.__researchSources) ? ctx.__researchSources : [];
        const researchState = ctx.__researchState && typeof ctx.__researchState === 'object' ? ctx.__researchState : null;
        if (args && typeof args === 'object' && (refSources.length || researchState)) {
          let md = args.markdown;
          if (refSources.length) md = appendReferenceList(md, refSources);
          else if (researchState && researchState.attempted === true) md = appendSourceGapNote(md, { ok: false, gaps: researchState.gaps || [] });
          if (md !== args.markdown) docArgs = { ...args, markdown: md };
        }
      } catch { docArgs = args; }
      const r = await ctx.generateDocument(docArgs);
      if (!r || !r.ok) return { ok: false, code: (r && r.code) || 'documents.render_failed', text: (r && r.message) || '文档生成失败' };
      return {
        ok: true,
        text: '文档已生成：' + r.filename + '（' + r.mime + '，' + r.buffer.length + ' 字节）。可下载查看。',
        hint: '下载卡会由系统自动附在你这条回复下面，你不用写链接，也不要说没法下载。',
        // 12-10 盘点 P0-3：下载链接曾在这里被丢掉，用户拿不到文件——带上 downloadUrl/previewUrl，聊天层据此发下载卡
        data: { filename: r.filename, mime: r.mime, size: r.buffer.length, hash: r.hash || null, downloadUrl: r.downloadUrl || null, previewUrl: r.previewUrl || null, ...(r.docId ? { docId: r.docId } : {}), ...(r.docVersion ? { docVersion: r.docVersion } : {}) },
      };
    }
    case 'generate_visual_page': {
      // 可视化页渲染属 L4/L5，由调用方注入执行器（与 generate_document 同策略）
      if (!ctx || typeof ctx.generateVisual !== 'function') {
        return { ok: false, code: 'visual.unavailable', text: '当前环境未接入可视化页面生成能力' };
      }
      let visualArgs = args;
      try {
        const refSources = Array.isArray(ctx.__researchSources) ? ctx.__researchSources : [];
        const researchState = ctx.__researchState && typeof ctx.__researchState === 'object' ? ctx.__researchState : null;
        if (args && typeof args === 'object' && (refSources.length || researchState)) {
          let next = args;
          if (refSources.length) {
            const md = appendReferenceList(args.markdown, refSources);
            if (md !== args.markdown) next = { ...next, markdown: md };
            // QA：真实联网研究得到的页面，页脚不能再写「数据来自你给的对话内容」——按实际来源写脚注。
            const note = '数据来自本轮联网公开来源（' + refSources.length + ' 条，见文末参考来源）';
            if (next.sourceNote !== note) next = { ...next, sourceNote: note };
          } else if (researchState && researchState.attempted === true) {
            const md = appendSourceGapNote(args.markdown, { ok: false, gaps: researchState.gaps || [] });
            if (md !== args.markdown) next = { ...next, markdown: md };
            const note = '本轮未取得公开来源，内容仅依据用户原话';
            if (next.sourceNote !== note) next = { ...next, sourceNote: note };
          }
          visualArgs = next;
        }
      } catch { visualArgs = args; }
      const r = await ctx.generateVisual(visualArgs);
      if (!r || !r.ok) return { ok: false, code: (r && r.code) || 'visual.render_failed', text: (r && r.message) || '页面生成失败' };
      return {
        ok: true,
        text: '可视化页面已生成：' + (r.filename || '可视化页面') + '。',
        hint: '页面卡会由系统自动附在你这条回复下面，你不用写链接，说一句页面里有什么、点开就能看即可。',
        data: { filename: r.filename, url: r.url, size: r.size },
      };
    }
    // 2026-12-14 工作闭环：日程/提醒、定时例程、结构化产物（执行器由调用方注入：server 层 application/generate）
    case 'event_create': {
      if (!ctx || typeof ctx.createEvent !== 'function') return { ok: false, code: 'event.unavailable', text: '当前环境没接入日程创建' };
      const r = await ctx.createEvent(args || {});
      // 统一成功返回形状为 { event }（与 reply.js runTools 的 event.created 回执判读对齐）：
      // 早期直接返回 event 实体对象，导致 result.data.event 恒假 → event.created/reminder.created 永不发。
      // duplicate=true 时透传幂等标记：调用方据此不重复发「created」事件/回执。
      if (r && r.ok) return { ok: true, text: r.text || '已记到日程。', data: { event: r.event || null, ...(r.duplicate === true ? { duplicate: true } : {}) }, hint: '日程已真实落库（日程页能看到）；回执直接说已记到日程，不要说没法记或让他自己去建。' };
      return { ok: false, code: (r && r.code) || 'event.create_failed', text: (r && r.message) || '日程没记上，稍后再试' };
    }
    case 'routine_create': {
      if (!ctx || typeof ctx.createRoutine !== 'function') return { ok: false, code: 'routine.unavailable', text: '当前环境没接入定时任务' };
      const r = await ctx.createRoutine(args || {});
      // 同上：统一为 { routine }，并透传幂等 duplicate 标记（不重复发 routine.created/回执）。
      if (r && r.ok) return { ok: true, text: r.text || '已建定时任务。', data: { routine: r.routine || null, ...(r.duplicate === true ? { duplicate: true } : {}) }, hint: '例程已真实落库（例程/任务里能看到）；回执直接说已建定时任务，不要说没法建。' };
      return { ok: false, code: (r && r.code) || 'routine.create_failed', text: (r && r.message) || '定时任务没建成，稍后再试' };
    }
    case 'artifact_generate': {
      if (!ctx || typeof ctx.generateWorkArtifact !== 'function') return { ok: false, code: 'artifact.unavailable', text: '当前环境没接入产物生成' };
      const r = await ctx.generateWorkArtifact(args || {});
      if (r && r.ok) {
        const gapNote = Array.isArray(r.gaps) && r.gaps.length ? '（有 ' + r.gaps.length + ' 处待补充，已在产物里标出）' : '';
        return {
          ok: true,
          text: '已生成「' + (r.title || args.title || '产物') + '」：' + r.filename + '。' + gapNote + '可下载/打开查看。',
          hint: '产物已真实生成并落库，下载/预览卡由系统自动附在回复下面；不要自己写链接，也不要说没法生成。',
          data: { hash: r.hash, title: r.title, template: r.template, filename: r.filename, downloadUrl: r.downloadUrl, previewUrl: r.previewUrl, ...(r.docId ? { docId: r.docId, docVersion: r.docVersion } : {}), gaps: r.gaps || [] },
        };
      }
      return { ok: false, code: (r && r.code) || 'artifact.failed', text: (r && r.message) || '产物没生成成功', data: { gaps: (r && r.gaps) || [] } };
    }
    case 'ask_user': {
      const { normalizeAskInput } = await import('../server/tomorrow/contracts/askCardV2.js');
      const { buildAskUser } = await import('../server/tomorrow/application/askUser.js');
      /* 11b QA 卡 v2（工具路径）：QA_CARD_V2=1 时走 v2 规范化（1-3 题/2-10 选项/time），
         并由调用方注入的 recordAsk 落 pending 记录、带回服务端 askId；开关关/无注入 = 旧行为逐字不变。 */
      const v2on = !!(ctx && typeof ctx.qaCardV2 === 'function' && ctx.qaCardV2());
      if (v2on && Array.isArray(args.questions)) {
        const r = normalizeAskInput(args);
        if (!r.ok) return { ok: false, code: r.code || 'ask_user.invalid_input', text: r.error || '提问参数无效' };
        let askId = null;
        if (ctx && typeof ctx.recordAsk === 'function') {
          try {
            const rec = await ctx.recordAsk(r.ask);
            if (rec && rec.ok && rec.askId) askId = rec.askId;
          } catch { /* 记录失败不阻断提问展示，askId 缺省 null（前端退回旧选项卡） */ }
        }
        return {
          ok: true,
          text: '已向用户提问：' + r.ask.questions.map((q) => q.title).join('、'),
          data: { ...r.ask, askId },
        };
      }
      const r = buildAskUser({
        question: args.question, options: args.options, allowFreeText: args.allowFreeText !== false,
      });
      if (!r.ok) return { ok: false, code: r.code || 'ask_user.invalid_input', text: r.error || '提问参数无效' };
      return { ok: true, text: '已向用户提问：' + r.ask.question, data: r.ask };
    }
    default:
      return { ok: false, text: `未知工具 ${name}` };
  }
}
