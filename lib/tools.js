export const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'weather_get',
      description: '查询当前城市（上海）的实时天气与今明两天预报',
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
      name: 'task_create',
      description: '为用户创建一个待办任务（当用户表达"帮我做/提醒我/跟进"等意图时使用）',
      parameters: {
        type: 'object',
        properties: { title: { type: 'string', description: '任务标题' }, dueAt: { type: 'string', description: '截止时间 ISO，可选' } },
        required: ['title'],
        additionalProperties: false,
      },
    },
  },
];

export const TOOL_RISK = { 'weather_get': 'low', 'news_search': 'low', 'task_create': 'low' };

// TM0-03：有副作用（写本地/外部状态）的工具。legacy 聊天路径不得直接执行，
// 必须经统一 Proposal/Approval/Executor（TM3 接入前先封闭该旁路）。
export const SIDE_EFFECT_TOOLS = new Set(['task_create']);
export function isSideEffectTool(name) { return SIDE_EFFECT_TOOLS.has(name); }

export async function executeTool(name, args, ctx) {
  const { getWeather, weatherText, getNews } = await import('./sources.js');
  switch (name) {
    case 'weather_get': {
      const w = await getWeather();
      return { ok: w.ok, text: weatherText(w), data: w };
    }
    case 'news_search': {
      const n = await getNews();
      if (!n.ok) return { ok: false, code: n.code, text: '资讯源暂时不可用，未取得新闻标题。', data: n };
      return { ok: true, text: n.items.map((x, i) => `${i + 1}. ${x}`).join('\n'), data: n };
    }
    case 'task_create': {
      const { uid, now } = await import('./store.js');
      const task = { id: uid('task'), title: args.title || '未命名任务', status: 'queued', dueAt: args.dueAt || null, createdAt: now(), source: 'tool' };
      ctx.store.tasks.unshift(task);
      ctx.store.tasks = ctx.store.tasks.slice(0, 100);
      return { ok: true, text: `已创建任务：${task.title}`, data: task };
    }
    default:
      return { ok: false, text: `未知工具 ${name}` };
  }
}
