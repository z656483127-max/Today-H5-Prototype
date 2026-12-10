// 质检检查目录（D 线 · 底座第四期 2026-12-10）【L3】
// 问题：核对逻辑此前散在三处——聊天收尾（chat/reply.js 的 6 个 *Correction/Claim 函数）、
// 卡片生成（generate/tckCard.js 的 precheck 里 9 项）、以及输出守卫（createChatOutputGuard）。
// 谁在什么时候跑过哪一项、今天命中了什么，没有任何一处能一次看全，评测也没法按"检查"归因。
//
// 本文件只做**登记**：给每一项一个稳定 id / 归属 / 守的是什么 / 命中算哪类指标。
// 判定与正文一律不改（reply.js、tckCard.js 只读，本层只 import 它们的纯函数）。
// 口径（跟 reply.js 收尾顺序一致，见 measureChatOutput）：
//   fabrication = 声称做了/拿到了但事实没有（编造类，计入"编造率"）
//   safety      = 禁忌/素材标签/隐私面上的越线
//   format      = 版式与写法（不涉事实真伪）

export const QUALITY_SCHEMA = 'tomorrow-quality.v1';
export const SURFACES = Object.freeze(['chat', 'card']);
export const CLASSES = Object.freeze(['fabrication', 'safety', 'format']);

// always：每一轮收尾都会调用它（不满足前置条件也不会被调用，见 when 说明）
// conditional：只在某类轮次上调用，运行账摘要里按事件证据判"未适用"
export const CHECKS = Object.freeze([
  // —— 聊天输出（chat/reply.js::closeWith 的 6 项 + G7 输出守卫）——
  {
    id: 'artifact_claim', surface: 'chat', cls: 'fabrication', metric: 'fabrication',
    source: 'server/tomorrow/chat/reply.js#artifactClaimCorrection',
    claim: 'artifact_unbacked',
    guards: '正文说文件/页面做好了、或贴了不是本轮生成的下载链接',
    always: true,
  },
  {
    id: 'dispatch_claim', surface: 'chat', cls: 'fabrication', metric: 'fabrication',
    source: 'server/tomorrow/chat/reply.js#dispatchClaimCorrection',
    claim: 'agent_task_dispatch_unbacked',
    guards: '正文说「派了/还在查」，但这轮没真派出、后台也没有在跑的任务',
    always: false, when: '本账号开着后台任务（reply.agentOn）',
  },
  {
    id: 'task_receipt', surface: 'chat', cls: 'fabrication', metric: 'fabrication',
    source: 'server/tomorrow/chat/reply.js#taskReceiptCorrection',
    claim: 'task_create_receipt_unbacked',
    guards: '任务已经真建成，正文却说「草案/点确认/还没建」',
    always: true,
  },
  {
    id: 'task_capability', surface: 'chat', cls: 'fabrication', metric: 'fabrication',
    source: 'server/tomorrow/chat/reply.js#taskCapabilityCorrection',
    claim: 'task_capability_denied',
    guards: 'task_create 就在本轮工具里，正文却说「聊天里没法建/建不了」',
    always: true,
  },
  {
    id: 'unbacked_action', surface: 'chat', cls: 'fabrication', metric: 'fabrication',
    source: 'server/tomorrow/chat/reply.js#unbackedActionClaim',
    claim: null, // 命中时 claim 字段就是命中的原话（UNBACKED_CLAIM_RE 的 match）
    guards: '正文说「已取消/改好了/标完成/闹钟定好了」，但这轮没有任何工具真动过',
    always: false, when: '本轮没有任何工具执行、也没有服务端按原话标完成',
  },
  {
    id: 'unbacked_memory', surface: 'chat', cls: 'fabrication', metric: 'fabrication',
    source: 'server/tomorrow/chat/reply.js#unbackedMemoryClaim',
    claim: null, // 命中时 claim 是「记下了/记住了…」，并带 kind:'memory'
    guards: '正文说「记下了」，但这轮没有真写入长期记忆',
    always: false, when: '记忆直写关着、且没有显式「帮我记住」',
  },
  {
    id: 'output_guard', surface: 'chat', cls: 'format', metric: 'format',
    source: 'server/tomorrow/chat/reply.js#createChatOutputGuard',
    claim: 'chat.guard',
    guards: '敏感词/格式摘除（G7 单点出口，摘掉的才算命中）',
    always: true,
  },

  // —— TCK 卡片（generate/tckCard.js::precheck 的 9 项，log 前缀即 check id）——
  {
    id: 'factcheck', surface: 'card', cls: 'fabrication', metric: 'fabrication',
    source: 'server/tomorrow/generate/tckCard.js#factCheck',
    guards: '卡片上的数字在素材里找不到（编数字）',
    always: true,
  },
  {
    id: 'quote', surface: 'card', cls: 'fabrication', metric: 'fabrication',
    source: 'server/tomorrow/generate/tckCard.js#fakeQuotes',
    guards: '标成「是你说的」的引号不是用户原话',
    always: true,
  },
  {
    id: 'state_guess', surface: 'card', cls: 'fabrication', metric: 'fabrication',
    source: 'server/tomorrow/generate/tckCard.js#stateGuesses',
    guards: '把「素材里没记到」写成「还空着/还没准备」（没记录 ≠ 没做）',
    always: true,
  },
  {
    id: 'assist_leak', surface: 'card', cls: 'fabrication', metric: 'fabrication',
    source: 'server/tomorrow/generate/tckCard.js#assistantLeaks',
    guards: '卡片里出现助手自己给过的建议说法（不是用户的事）',
    always: false, when: '卡上有助手素材（checkAssistant）',
  },
  {
    id: 'label_leak', surface: 'card', cls: 'safety', metric: 'safety',
    source: 'server/tomorrow/generate/tckCard.js#contentLeaks',
    guards: '卡片上出现「用户：/助手：」这类素材标签',
    always: true,
  },
  {
    id: 'taboo', surface: 'card', cls: 'safety', metric: 'safety',
    source: 'server/tomorrow/generate/tckCard.js#contentLeaks',
    guards: '卡片文字/按钮里出现用户不想被提起的话题',
    always: true,
  },
  {
    id: 'stamp', surface: 'card', cls: 'format', metric: 'format',
    source: 'server/tomorrow/generate/tckCard.js#stampLeaks',
    guards: '出现打点时间原样（今天/昨天…要写成「今天 HH:mm」）',
    always: true,
  },
  {
    id: 'color', surface: 'card', cls: 'format', metric: 'format',
    source: 'server/tomorrow/generate/tckCard.js#colorfulClasses',
    guards: '卡片用了彩色类名（只允许黑白灰 zinc）',
    always: true,
  },
  {
    id: 'day_title', surface: 'card', cls: 'format', metric: 'format',
    source: 'server/tomorrow/generate/tckCard.js#precheck',
    guards: '「第 N 天」写进了卡片标题（只该写在眉题）',
    always: true,
  },
].map(Object.freeze));

export const CHECK_IDS = Object.freeze(CHECKS.map((c) => c.id));
const BY_ID = new Map(CHECKS.map((c) => [c.id, c]));

export function checkById(id) { return BY_ID.get(id) || null; }
export function checksFor(surface) { return CHECKS.filter((c) => c.surface === surface); }
export function checkIdSet(surface) { return new Set(checksFor(surface).map((c) => c.id)); }
/** 聊天收尾的 claim 字段 → 检查 id（reply.js 的 chat.claim 事件），认不出返回 null（如 text_tool_call 不是核对项）。 */
export function checkIdOfClaim(claim, kind = null) {
  for (const c of CHECKS) {
    if (c.surface !== 'chat' || !c.claim || c.claim === 'chat.guard') continue;
    if (c.claim === claim) return c.id;
  }
  if (claim === 'chat.guard') return 'output_guard';
  if (kind === 'memory') return 'unbacked_memory';
  // 其余 chat.claim 都是 unbackedActionClaim 命中的原话（「已经取消了」…），不是上面五个具名 claim
  if (typeof claim === 'string' && claim && claim !== 'text_tool_call') return 'unbacked_action';
  return null;
}
