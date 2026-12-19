// 调度内核·作业登记表（cc 2026-12-08，AGENT-ROLES §6）【shared-contract，纯数据零依赖】
// 全局唯一清单：后台/定时/按需的每一种「会调模型或改用户数据」的工作都在这里登记，并与
//   入口文件（entry：代码里必须经 runJob('<kind>') 进入，archtest 静态核对，防断点）、
//   角色（role：judge/roleModel.js 的角色 id，决定模型与计量）、
//   车道（lane：同一人同一车道串行，不同车道并行）、优先级（同车道内先高后低）、
//   开关（flag：env 名，值 '0' 即不跑）、写权限（writes：只能写这些范围；只有主控能对用户说话/改任务日历）
// 一一关联。新增后台工作 = 先在这里登记，再在入口经 runJob 调用。
export const LANES = Object.freeze({
  memory: { label: '记忆', concurrency: 1, globalConcurrency: 4 },
  proactive: { label: '主动', concurrency: 1, globalConcurrency: 4 },
  content: { label: '内容产出', concurrency: 1, globalConcurrency: 2 },
  ops: { label: '运维', concurrency: 1, globalConcurrency: 2 },
  task: { label: '后台任务', concurrency: 2, globalConcurrency: 3 }, // 任务执行者：每人同时最多跑 2 个，全局 3 个（每个最长 10 分钟）
  inline: { label: '即时', concurrency: Infinity, globalConcurrency: Infinity }, // 只登记审计/开关/超时，不排队（调用方在等结果）
});

export const WRITE_SCOPES = Object.freeze({
  memory: '记忆库（事实/标签/失效/画像）',
  episodes: '原话检索注',
  candidates: '待确认候选',
  push: '推送投递（对用户说话）',
  tasks: '任务/日历',
  cards: '卡片与简报产物',
  agent_tasks: '后台任务记录（过程/结果；交回主控，不直接对用户说话）',
  relations: '关系图谱（他身边的人与关系叫法）',
  reports: '复盘报告快照（周报/月报，我的页「本周复盘」）',
  none: '只读',
});

// model：这种作业会不会调模型（会才过预算闸；推送巡检现在是规则判断，预算不够也不能漏提醒）
export const JOBS = Object.freeze({
  'memory.extract':   { label: '候选抽取',         role: 'memory_steward', task: 'extract',   lane: 'inline',    priority: 50, model: true,  flag: null,                        writes: ['candidates'],         entry: ['server/tomorrow/chat/admission.js'] },
  'memory.maintain':  { label: '记忆维护',         role: 'memory_steward', task: 'maintain',  lane: 'memory',    priority: 60, model: true,  flag: null,                        writes: ['memory', 'episodes', 'relations'], entry: ['server/tomorrow/chat/admission.js'] },
  'memory.reconcile': { label: '过时对账(分开调用)', role: 'memory_steward', task: 'maintain',  lane: 'memory',    priority: 60, model: true,  flag: 'TOMORROW_MEMORY_SUPERSEDE', writes: ['memory'],             entry: ['server/tomorrow/chat/admission.js', 'server/tomorrow/application/memorySummary.js'] },
  'memory.gloss':     { label: '检索注(分开调用)', role: 'memory_steward', task: 'maintain',  lane: 'memory',    priority: 40, model: true,  flag: 'TOMORROW_MEMORY_GLOSS',     writes: ['episodes'],           entry: ['server/tomorrow/chat/admission.js'] },
  'memory.profile':   { label: '画像重写',         role: 'memory_steward', task: 'profile',   lane: 'memory',    priority: 30, model: true,  flag: 'TOMORROW_MEMORY_SUMMARY',   writes: ['memory'],             entry: ['server/tomorrow/memory/summaryService.js'] },
  'memory.diary':     { label: '日记',             role: 'memory_steward', task: 'profile',   lane: 'memory',    priority: 25, model: true,  flag: 'TOMORROW_MEMORY_DIARY',     writes: ['memory'],             entry: ['server/tomorrow/memory/diaryService.js'] },
  'memory.file':      { label: '文件读进记忆',     role: 'memory_steward', task: 'extract',   lane: 'memory',    priority: 45, model: true,  flag: 'TOMORROW_MEMORY_FILES',     writes: ['memory', 'candidates'], entry: ['server/tomorrow/application/memoryFiles.js'] },
  'memory.nightly':   { label: '夜间整理',         role: 'memory_steward', task: 'nightly',   lane: 'memory',    priority: 20, model: false, flag: null,                        writes: ['memory', 'relations'], entry: ['app/api/tomorrow/nightly/run/route.js'] },
  'proactive.push':   { label: '推送巡检',         role: 'chat',           task: 'proactive', lane: 'proactive', priority: 90, model: false, flag: null,                        writes: ['push'],               entry: ['app/api/tomorrow/push/tick/route.js'] },
  'proactive.shadow': { label: '主动开口影子判断', role: 'chat',           task: 'proactive', lane: 'proactive', priority: 30, model: true,  flag: null,                        writes: ['none'],               entry: ['server/tomorrow/application/proactiveShadow.js'] },
  'proactive.voice':  { label: '到点提醒主控补一句', role: 'chat',         task: 'proactive', lane: 'inline',    priority: 80, model: true,  flag: null,                        writes: ['push'],               entry: ['server/tomorrow/application/reminderVoice.js'] },
  'content.brief':    { label: '早晚简报',         role: 'chat',           task: 'content',   lane: 'inline',    priority: 50, model: false, flag: null,                        writes: ['cards'],              entry: ['server/tomorrow/application/briefJobs.js'] },
  'content.cards':    { label: '今日卡预生成',     role: 'chat',           task: 'content',   lane: 'content',   priority: 40, model: true,  flag: null,                        writes: ['cards'],              entry: ['server/tomorrow/application/tckPregen.js', 'server/tck/pregenerate.mjs'] },
  'content.tck':      { label: '今日卡(打开时生成)', role: 'chat',         task: 'content',   lane: 'inline',    priority: 70, model: true,  flag: null,                        writes: ['cards'],              entry: ['app/api/tomorrow/tck/generate/route.js'] },
  'content.insight':  { label: '洞察页(打开时生成)', role: 'chat',         task: 'content',   lane: 'inline',    priority: 70, model: true,  flag: null,                        writes: ['none'],
    entry: ['app/api/tomorrow/patterns/route.js', 'app/api/tomorrow/four-self/route.js', 'app/api/tomorrow/risk-watch/route.js', 'app/api/tomorrow/power-pressure/route.js', 'app/api/tomorrow/x9/ideas/route.js',
      'server/tomorrow/application/layoutProfile.js'] },
  // P1 复盘/统计（2026-12-12）：周报/月报「打开时生成」——用户在我的页点开/数据变 stale 时按需生成一次，规则版兜底不依赖模型。
  // 归 content.tck 同款 inline 车道（调用方在等结果、不排后台），写权限只到复盘报告快照。
  'content.review':   { label: '周报/月报(打开时生成)', role: 'chat',      task: 'content',   lane: 'inline',    priority: 70, model: true,  flag: null,                        writes: ['reports'],            entry: ['server/tomorrow/review/reportService.js'] },
  'task.run':         { label: '后台任务执行',     role: 'task_agent',     task: 'run',       lane: 'task',      priority: 50, model: true,  flag: null,                        writes: ['agent_tasks'],        entry: ['server/tomorrow/application/agentTasks.js'] },
  'verify.check':     { label: '检查员抽查(只记录)', role: 'verifier',      task: 'check',     lane: 'task',      priority: 20, model: true,  flag: null,                        writes: ['none'],               entry: ['server/tomorrow/application/agentTasks.js'] },
  'ops.routines':     { label: '例程驱动',         role: null,             task: null,        lane: 'inline',    priority: 50, model: false, flag: null,                        writes: ['tasks'],              entry: ['server/tomorrow/routines/driver.js'] },
});

// 作业开关全集：内核按这里读 env（env-registry 门禁静态解析动态键用；登记了 flag 却不在这里 = archtest 失败，不会被静默忽略）
export function jobFlag(kind) {
  const f = jobSpec(kind).flag;
  return ['TOMORROW_MEMORY_SUPERSEDE', 'TOMORROW_MEMORY_GLOSS', 'TOMORROW_MEMORY_SUMMARY', 'TOMORROW_MEMORY_DIARY', 'TOMORROW_MEMORY_FILES'].includes(f) ? f : null;
}

export function jobSpec(kind) {
  const spec = JOBS[kind];
  if (!spec) throw new Error('unregistered kernel job: ' + kind);
  return spec;
}
