// 统一运行事件名表（E1 / ⑦，2026-12-11）【shared-contract，纯数据】。
// 为什么：聊天轮 / 计划执行 / 后台任务三条回路各自发事件，名字散在十几个文件里，新增一个没人知道、改一个前端悄悄失效。
// 这里是唯一的名表：每个事件属于哪条回路、什么意思、是不是结束事件、对应 Today 的哪个事件名（有取证的才写）。
// 测试（run-events.test.mjs）扫源码：代码里发出的事件名必须在这张表里，表里的也必须真有人发——两边对不上就红。
// DSH 的 G2（降级记录）/ G3（投递状态）新增事件时先在这里登记。
export const RUN_KINDS = Object.freeze(['chat', 'plan', 'agent']);

export const RUN_EVENTS = Object.freeze({
  // —— 一轮聊天的生命周期 ——
  'turn.started': { run: 'chat', phase: 'start', today: 'chat.run_started.v2', note: '开始生成（带模型名）' },
  'message.delta': { run: 'chat', phase: 'progress', note: '正文增量' },
  'turn.completed': { run: 'chat', phase: 'end', terminal: true, today: 'chat.run_completed.v2', note: '服务端确认完成（前端只认这个进完成态）' },
  'turn.failed': { run: 'chat', phase: 'end', terminal: true, today: 'chat.run_failed.v2', note: '失败（带 retryable）' },
  'turn.cancelled': { run: 'chat', phase: 'end', terminal: true, note: '用户停止' },
  'emotion.updated': { run: 'chat', phase: 'after', note: '本轮情绪' },
  'intent.route': { run: 'chat', phase: 'progress', note: '意图路由结果' },
  'route.failed': { run: 'chat', phase: 'progress', note: '路由失败回执' },
  'clarify.asks': { run: 'chat', phase: 'progress', note: '澄清问答卡' },
  'chat.claim': { run: 'chat', phase: 'progress', note: '质检：说了做了的声明' },
  'chat.guard': { run: 'chat', phase: 'progress', note: '质检：守卫命中' },
  'prompt.cache': { run: 'chat', phase: 'progress', note: '提示前缀缓存命中情况' },
  'suite.fallback': { run: 'chat', phase: 'progress', note: '官方联网工具回退' },
  // —— 工具 / 能力（三条回路共用）——
  'tool.started': { run: 'any', phase: 'progress', today: 'chat.tool_started.v2 / task.run.tool_started', note: '开始调工具' },
  'tool.result': { run: 'any', phase: 'progress', today: 'chat.tool_completed.v2 / task.run.tool_completed', note: '工具结果摘要' },
  'tool.refused': { run: 'any', phase: 'progress', note: '工具被拒（要确认）' },
  'capability.invoked': { run: 'any', phase: 'progress', note: '统一入口记账（进运行账本）' },
  'loop.round': { run: 'chat', phase: 'progress', today: 'task.run.agent_turn_completed', note: '工具循环一轮结束' },
  'loop.warn': { run: 'chat', phase: 'progress', note: '循环轻提示' },
  'loop.hard_stop': { run: 'chat', phase: 'progress', note: '到步数上限硬停' },
  // —— 计划执行 ——
  'plan.created': { run: 'plan', phase: 'start', note: '出计划' },
  'plan.step': { run: 'plan', phase: 'progress', note: '一步的结果（done/failed/skipped/stopped，可带 noop）' },
  'plan.done': { run: 'plan', phase: 'end', note: '计划跑完' },
  'plan.stopped': { run: 'plan', phase: 'end', note: '按用户说的停' },
  // —— 本轮带出的副作用 ——
  'memory.updated': { run: 'chat', phase: 'after', note: '记忆已更新回执' },
  'memory.admission': { run: 'chat', phase: 'after', note: '记忆候选' },
  'task.completed': { run: 'chat', phase: 'after', note: '聊天里标完成' },
  // —— 2026-12-14 工作闭环（Event/Reminder/Routine/Artifact）——
  'event.created': { run: 'chat', phase: 'after', note: '日程已建（Event 落库回执）' },
  'reminder.created': { run: 'chat', phase: 'after', note: '提醒已设（挂 Event.reminders）' },
  'routine.created': { run: 'chat', phase: 'after', note: '定时例程已建（Routine 落库回执）' },
  'artifact.created': { run: 'chat', phase: 'after', note: '产物已生成（docx/可视化页，含来源与缺口）' },
  'agent.auto_dispatch': { run: 'agent', phase: 'start', note: '自动派后台任务' },
  // —— 传输层（续传）——
  'heartbeat': { run: 'transport', phase: 'transport', note: 'SSE 保活帧，不进对话' },
  'run.unavailable': { run: 'transport', phase: 'end', terminal: true, note: '续看的运行不存在或已被挤掉' },
});

export const TERMINAL_EVENT_NAMES = Object.freeze(Object.keys(RUN_EVENTS).filter((k) => RUN_EVENTS[k].terminal));
export function isKnownRunEvent(name) { return Object.prototype.hasOwnProperty.call(RUN_EVENTS, name); }
