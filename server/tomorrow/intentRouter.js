// A-K7 规则意图路由（2026-12-04，纯函数、零依赖）：
// 聊天输入先判意图——task → tasks.create（任务服务）；memory → memory.append（记忆服务，
// 复用既有轮后抽取/候选管线 admitChatMemory，不新建业务逻辑）；document → documents.generate
// （generate_document 工具 → L5 注入的 generateDocument 执行器接 documents 服务）；
// 其余 → chat.plain（普通聊天）。判断不了（只有时间没说事 / 多类意图冲突）→ ask 先反问，绝不硬走。
// 路由结果可解释：decision/reasonCode/reason 随 SSE intent.route 事件原样透出。
// 与 dueTime/conditionEngine 同策略：纯判定、零依赖，作为跨层共享契约（shared-contract）。
//
// A-K8 handoff 回执（2026-12-05，OpenBot 四不变量参考，见 docs/deliveries/oss-distill-plan-20261205.md）：
//   ① 结构化 ask：decision/reasonCode/reason/asks 即既有结构化提问口径（任务/边界/好答案），不变。
//   ② 部署端盖戳：routeIntentStamped(text, meta)——meta 只能由部署端（chat/reply.js）传入
//      { turnId, conversationId, hop, maxHops, via, nowMs }；输出附 routeId + handoff
//      { target, hop, maxHops, stampedAt, via, status }，模型不可自定这些字段。
//   ③ depth 防环：hop > maxHops → 拒绝（ak7-hop-limit-exceeded）；目标已在本链 via →
//      拒绝（ak7-handoff-loop）。超限/回环一律显式拒绝，不截断、不硬走、不静默。
//   ④ 失败 hop 显式回执：拒绝即回执对象（ok:false + decision:'route_failed' + routeId +
//      handoff.status:'refused'）；聊天链路必须把它“说出口”（reply.js 转规则模式文案 +
//      route.failed 事件），绝不静默。
//   契约不回归：不传 meta 时输出与 A-K7 完全一致（同 shape、同确定性）。
const SAFE = (text) => String(text ?? '').trim().slice(0, 500);

// 文档：产出动词 + 文档制品词（跟随前端 wantsDoc 与系统提示「产出类请求」口径，但去掉「要」等
// 易把“明天要交报告”误判成生成请求的弱动词）。
const ARTIFACT = '(?:PPT|ppt|幻灯片|演示文稿|演示|文档|报告|周报|月报|季报|日报|总结|纪要|表格|Excel|excel|PDF|pdf|Word|word|简历|清单|方案|企划书|白皮书|简报)';
const DOC_VERB = '(?:帮我|给我|请|麻烦|生成|做|写|出|整|弄|准备|产|搞|来|导出|转成)';
const DOC_RE = new RegExp(DOC_VERB + '[^。！？!?\\n，,]{0,8}' + ARTIFACT, 'u');
// 可视化页（12-10 对照 Today：要网页/可视化就真生成一张页，不再出固定样板）：产出动词 + 页面词 → 同走文档路由，formatHint=page（generate_visual_page）
const PAGE_RE = new RegExp(DOC_VERB + '[^。！？!?\\n，,]{0,12}(?:可视化|网页|页面|时间线|图表|看板|仪表盘|对比图|一张图)', 'u');
// 整句只有制品词（“文档”“PPT”）也按文档请求处理——与前端 wantsDoc 第二分支一致。
const ARTIFACT_ONLY_RE = /^(?:PPT|ppt|文档|表格|Excel|PDF|pdf|报告|周报|月报|简历|清单|简报)\s*[：:，,]?\s*$/u;

// 任务：显式建任务动词（沿用 reply.js 既有 explicitTask 口径）；或“时间词 + 动作动词”且不是疑问句。
// 动作词只收具体动作（开会/提交/买/取/体检…），不收“做/写”（留给文档规则，避免“明天写周报”双命中）。
const TASK_EXPLICIT_RE = /(?:建个?任务|加个?任务|新建任务|创建任务|建个?提醒|加个?提醒|提醒我|(?:加|建|记|列|做|整)(?:个|一个)?待办|帮我记(?![住牢得])|记一下|别忘了|别忘)/u;
// 2026-12-12「给内容」类动词（拆成/列成/写成/拟/整理成/汇总成）：这些是"要一份内容"，
// 不是"建任务"——即使句中有时间词（下周/明天），也不该判 plan（演示翻车："帮我把…拆成待办步骤"被判建任务）。
const CONTENT_VERB_RE = /(?:拆成|拆解|拆一下|列成|列出|分成|写成|拟一?[份个]|整理成|汇总成|梳理成|生成一?[份个]?清单)/u;
const TIME_RE = /(?:明天|后天|大后天|今晚|明早|明晚|上午|中午|下午|傍晚|晚上|凌晨|半夜|[0-9０-９一二三四五六七八九十]{1,2}\s*[点时半]|周[一二三四五六日天]|下周|这周|周末|下个?月|月底|月末|年初|年底|年前|放假|过节|圣诞|元旦|国庆|春节)/u;
const ACTION_RE = /(?:开会|会议|有会|提醒|提交|上交|报销|缴费|付钱|付款|转账|预约|体检|健身|上课|考试|面试|值班|出差|汇报|述职|答辩|完成|截止|上线|搬家|收房|过户|办证|办手续|报名|充值|签到|买|订|寄|约|送|取快递|取钱|取件|取报告|取药|取货|还钱|还款|还书|还信用卡|还房贷|还车贷|还债|还愿|接孩子|接娃|接机|接站|接货|接人|接单|接活|(?<!直)接|(?<!出)发(?!工资|薪|奖金|年终|补贴|福利|烧|热|胖|呆|愁|火|霉|抖|炎|现|生|明|展|达|育|音|型|芽|财)|交报告|交方案|交材料|交作业|交费|交钱|交表|交房|交车|交款|交税|交保险|交话费|交电费|交水费|交燃气|交物业|交稿|交论文|(?<!社)(?<!外)交(?!通|往|流|易))/u;
// 疑问口径（cc 2026-12-06 DSH 复测）：输入框分流与聊天建任务工具共用这一条——两层各有词表时「明天有没有会」前端走聊天、服务端却判任务。
// 句尾语气（吗/么/嘛/呢/吧/不/没/是吧/对吧…）+ 句中正反问（是不是/有没有/要不要/会不会/能不能/X不X/X没X）+ 疑问代词。
// 显式命令（提醒我/叫醒我…）在两层都先判，所以「能不能提醒我明天开会？」仍是建提醒。
const QUESTION_RE = /(?:[？?]|吗|么|嘛|呢|吧|不|没|没有|是吧|对吧|对不对|好吗|行吗)\s*[。！!～~…]*$|什么|啥|怎么|如何|为什么|哪|几点|几号|多少|有没有|要不要|是不是|会不会|能不能|可不可以|好不好|行不行|对不对|([\u4e00-\u9fff])[不没]\1/u;
const TASK_QUESTION_RE = QUESTION_RE;
// 否定的提醒用语（别提醒我/不用叫我/以后别催我）是禁忌偏好，不是命令：判命令前先把这段剥掉，免得「提醒我」子串穿透成建任务。
const NEGATED_COMMAND_RE = /(?:别|不要|不用|甭|不必|无需|没必要)(?:再|老|总|每天)?(?:提醒|叫|喊|催)(?:醒)?(?:我|一下)?/gu;
const stripNegated = (s) => s.replace(NEGATED_COMMAND_RE, '');
// 裸「叫我/喊我」只在「时间 + 句尾叫我」时算闹钟式提醒（「明早8点叫我」）；「妈妈叫我回家」「叫我小王」不算。
const CALL_ME_RE = /(?:叫|喊)(?:醒)?我(?:一下|一声|起床|起来)?[。！!～~]*$/u;

// 记忆：自述事实（“我养了…”“我喜欢…”）或偏好/禁忌指令（“别推荐…”“别再提…”“以后别…”）。
// “记住：X”与 memoryExtract 模板同口径 → fact；“别推荐/别再提/以后别” → taboo。
const MEMORY_STATEMENT_RE = /(?:我(?:家|们家)?(?:养了?|养)|我(?:是|住在?)|我(?:很|特别|比较|最|挺|还蛮|就)?(?:喜欢|爱(?:吃|喝|看|听)?|讨厌|怕|烦)|我(?:不|别)(?:喜欢|爱|吃|喝)|我(?:对[^，。！？,!?]{1,8})?过敏|我忌口|我吃素|我(?:老家|籍贯|家乡)在)/u;
const MEMORY_KEEP_RE = /记住[：:，,]?\s*/u;
const MEMORY_TABOO_RE = /(?:别再提|不要再提|别推荐|不要推荐|别(?:给我|跟我)?(?:推|推送|发)|不要(?:给我|跟我)?(?:推|推送|发)|以后(?:都|也)?(?:别|不要|不用|少)(?:推荐|推|推送|发|提|打扰|提醒)|别(?:打扰|提醒)我)/u;

// 整句只有时间 → 反问（歧义不硬走）。必须整句匹配，避免把“早上好”“我不干了，下周去新公司报到”误判为纯时间。
const TIME_ONLY_RE = /^(?:请(?:你|帮我)?|帮我|麻烦(?:你)?)?(?:在)?(?:明天|后天|大后天|今晚|明早|明晚|(?:今天|明天)?(?:上午|中午|下午|傍晚|晚上|凌晨|早上)?\s*[0-9０-９一二三四五六七八九十]{1,2}\s*[点时半](?:\s*[0-9０-９一二三四五六七八九十]{1,2}\s*分?)?|周[一二三四五六日天]|下周|这周|周末|下个?月|月底|月末)\s*(?:的?时候|前|之前|以前)?[。！？!?]?$/u;

const INTENT_PHRASE = { task: '建个提醒/待办', memory: '记进备忘', document: '生成一份文档' };

function formatOf(text) {
  if (PAGE_RE.test(text) && !/PPT|ppt|幻灯片|表格|Excel|excel|PDF|pdf|Word|word|文档/.test(text)) return 'page';
  if (/PPT|ppt|幻灯片|演示文稿|演示/.test(text)) return 'pptx';
  if (/表格|Excel|excel/.test(text)) return 'xlsx';
  if (/PDF|pdf/.test(text)) return 'pdf';
  return 'docx';
}

const RECALL_QUESTION_RE = /(?:上次|之前|以前|刚才|你答应|答应过|我(?:跟你)?说过|我让你|我叫你|让你记)[^。！!]{0,24}(?:[？?]|吗|来着|什么|哪些|几点|哪天|多少)[？?。]?$/u;
const base = (extra) => ({ ok: true, decision: 'route', confidence: 'high', asks: [], formatHint: null, memoryKind: null, ...extra });

function routeTask(s) {
  if (explicitCommand(s)) {
    return base({ intent: 'task', target: 'tasks.create', reasonCode: 'ak7-task-explicit',
      reason: '命中规则 ak7-task-explicit（显式建任务/提醒/待办用语）→ 路由任务服务 tasks.create' });
  }
  return base({ intent: 'task', target: 'tasks.create', reasonCode: 'ak7-task-time-action',
    reason: '命中规则 ak7-task-time-action（时间词+动作动词，且不是疑问句）→ 路由任务服务 tasks.create' });
}

function routeMemory(s) {
  if (MEMORY_TABOO_RE.test(s)) {
    return base({ intent: 'memory', target: 'memory.append', reasonCode: 'ak7-memory-taboo', memoryKind: 'taboo',
      reason: '命中规则 ak7-memory-taboo（别推荐/别再提/以后别…偏好禁忌）→ 路由记忆服务 memory.append（轮后候选管线，待确认落库）' });
  }
  return base({ intent: 'memory', target: 'memory.append', reasonCode: 'ak7-memory-statement', memoryKind: 'fact',
    reason: '命中规则 ak7-memory-statement（自述事实/“记住：”模板）→ 路由记忆服务 memory.append（轮后候选管线，待确认落库）' });
}

function routeDocument(s) {
  const code = ARTIFACT_ONLY_RE.test(s) ? 'ak7-document-artifact-only' : 'ak7-document-generate';
  return base({ intent: 'document', target: 'documents.generate', reasonCode: code, formatHint: formatOf(s),
    reason: '命中规则 ' + code + '（产出动词+文档制品词）→ 路由文档服务 documents.generate（generate_document 工具）' });
}

function ask(s, hits, code, confidence = 'high') {
  const question = hits.length > 1
    ? '这句我拿不准是要「' + INTENT_PHRASE[hits[0]] + '」还是「' + INTENT_PHRASE[hits[1]] + '」——你回一个词，我就照做。'
    : '这句话只说了时间、没说让我做什么：是要建提醒/待办，还是就记下这件事？';
  const reason = hits.length > 1
    ? '歧义：同时命中 ' + hits.map((h) => INTENT_PHRASE[h]).join(' 与 ') + ' 两类意图，不硬走——先反问'
    : '歧义：只有时间没有动作，判断不了——先反问，不硬走';
  return { ok: true, intent: 'chat', decision: 'ask', target: null, reasonCode: code, reason, confidence, asks: [question], formatHint: null, memoryKind: null };
}

function chatFallback() {
  return base({ intent: 'chat', target: 'chat.plain', reasonCode: 'ak7-chat-fallback',
    reason: '未命中任务/记忆/文档规则，且不是纯时间歧义 → 普通聊天' });
}

export function routeIntent(text) {
  const s = SAFE(text);
  if (!s) return chatFallback();
  // 回忆型提问（cc 2026-12-07 R1 记忆基准）：「我上次让你提醒我什么来着？」「你答应每周五几点提醒我写周报？」是在问以前的事，
  // 不是新建提醒，也不是要文档——此前前者直接判成建任务（会反向建出一条任务），后者反问「文档还是提醒」。
  if (RECALL_QUESTION_RE.test(s)) return base({ intent: 'chat', target: 'chat.plain', reasonCode: 'ak7-chat-recall',
    reason: '命中规则 ak7-chat-recall（问以前说过/答应过的事）→ 普通聊天（按记忆与原话回答）' });
  const doc = DOC_RE.test(s) || ARTIFACT_ONLY_RE.test(s) || PAGE_RE.test(s);
  // 输入框与聊天层单一判断（DSH 2026-12-08 P0-4）：聊天层"要不要 task_create"直接采用输入框同一个判定
  // composerRoute 的 plan 结果——同一句话绝不出现"输入框判聊天、聊天层却开 task_create 反向建任务"的
  // 口径分叉（P0 复现：「帮我记一件事。」输入框 chat、聊天层 task）。PLAN_ACTION 长尾（吃饭/聚餐/视频…）
  // 也随之对齐：输入框判 plan 的句子，聊天兜底同样按任务意图走。
  // 要的是一张页（「做个可视化页面看看这周的安排」）：页不会是提醒，「安排」这类词不再撞成任务去反问
  const task = !(PAGE_RE.test(s) && !TASK_EXPLICIT_RE.test(s)) && composerRoute(s).route === 'plan';
  const memory = MEMORY_STATEMENT_RE.test(s) || MEMORY_KEEP_RE.test(s) || MEMORY_TABOO_RE.test(s);
  // 「帮我记一下，我喜欢猫」：输入框按记忆规则走 chat，但聊天层仍要保留"建提醒还是记进备忘"的结构化反问
  // （显式"帮我记"+自述事实 = 两可；这是反问而非开工具，不违反单一判断）。
  if (!doc && !task && explicitCommand(s) && memory) return ask(s, ['task', 'memory'], 'ak7-ask-conflict');
  const hits = [doc && 'document', task && 'task', memory && 'memory'].filter(Boolean);
  if (hits.length > 1) return ask(s, hits, 'ak7-ask-conflict');
  if (hits.length === 1) {
    if (doc) return routeDocument(s);
    if (task) return routeTask(s);
    return routeMemory(s);
  }
  if (TIME_ONLY_RE.test(s)) return ask(s, [], 'ak7-ask-time-only', 'low');
  return chatFallback();
}

// —— A-K8 handoff 回执（OpenBot 四不变量）：部署端盖戳 + depth 防环 + 显式失败回执 ——
// 路由跳数上限（对齐 OpenBot BOT_HANDOFF_MAX_DEPTH：封顶是必选项不是打磨项）。
// hop 从 0 起计数（第 1 跳 = 0）；hop > maxHops 时拒绝，默认上限 3（最多 4 跳链）。
export const ROUTE_HANDOFF_LIMIT = 3;

// FNV-1a 32bit（纯函数、零依赖）：routeId 只做本轮回执关联，不是安全凭据。
function digest(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

// routeId：部署端坐标（conversationId/turnId/hop）+ 路由目标的确定性编号。
// 同一轮的 intent.route 事件、tool.result 回执与失败回执用同一个 routeId 关联。
export function routeIdOf(meta, target = null) {
  const hop = Number.isInteger(meta && meta.hop) ? meta.hop : 0;
  const seed = [
    meta && meta.conversationId ? String(meta.conversationId) : '',
    meta && meta.turnId ? String(meta.turnId) : '',
    String(hop),
    target ? String(target) : '',
  ].join('|');
  return 'rt-' + digest(seed);
}

function normalizeRouteMeta(meta) {
  const m = meta && typeof meta === 'object' ? meta : {};
  const hop = Number.isInteger(m.hop) ? m.hop : 0;
  return {
    turnId: m.turnId === undefined || m.turnId === null ? null : String(m.turnId).slice(0, 64),
    conversationId: m.conversationId === undefined || m.conversationId === null ? null : String(m.conversationId).slice(0, 64),
    hop,
    maxHops: Number.isInteger(m.maxHops) ? m.maxHops : ROUTE_HANDOFF_LIMIT,
    via: Array.isArray(m.via) ? m.via.map((v) => String(v)).filter(Boolean).slice(0, 32) : [],
    nowMs: Number.isFinite(m.nowMs) ? m.nowMs : null,
  };
}

// ④ 失败 hop 显式回执：拒绝即回执对象（ok:false + decision:'route_failed' + routeId + handoff.status:'refused'）。
// 调用方（reply.js）必须把 reason 说出口并透出 route.failed 事件——绝不静默。
function refuseHandoff(meta, code, reason) {
  return {
    ok: false, intent: null, decision: 'route_failed', target: null, reasonCode: code, reason,
    confidence: 'high', asks: [], formatHint: null, memoryKind: null,
    routeId: routeIdOf(meta, null),
    handoff: { target: null, hop: meta.hop, maxHops: meta.maxHops, stampedAt: meta.nowMs, via: meta.via, status: 'refused' },
  };
}

// ② 部署端盖戳：判定结果附 routeId + handoff（路由目标/时间戳/hop 计数），模型不可自定。
function stampHandoff(decision, meta) {
  return {
    ...decision,
    routeId: routeIdOf(meta, decision.target),
    handoff: { target: decision.target || null, hop: meta.hop, maxHops: meta.maxHops, stampedAt: meta.nowMs, via: meta.via, status: 'stamped' },
  };
}

// A-K8 版路由入口：不传 meta = A-K7 原行为（shape/确定性不回退）；传 meta = 部署端盖戳 +
// depth 防环 + 显式失败回执。routeIntent 是纯判定（零依赖），盖戳字段全部来自部署端 meta。
export function routeIntentStamped(text, meta) {
  const s = SAFE(text);
  if (meta === undefined || meta === null) return routeIntent(s);
  const norm = normalizeRouteMeta(meta);
  // ③ depth 防环（超限拒绝而非截断）：链深超过部署端上限 → 显式失败回执。
  if (norm.hop > norm.maxHops) {
    return refuseHandoff(norm, 'ak7-hop-limit-exceeded',
      '路由链深 hop=' + norm.hop + ' 已超过部署端上限 maxHops=' + norm.maxHops +
      '：超限拒绝，停止继续路由（防 A→B→…→A 死循环），绝不静默。');
  }
  const result = routeIntent(s);
  // ③ depth 防环（回环断言）：目标已在本链出现过 → 拒绝，不形成回跳死循环。
  if (result.target && norm.via.includes(result.target)) {
    return refuseHandoff(norm, 'ak7-handoff-loop',
      '路由目标 ' + result.target + ' 已在本链出现过（via: ' + norm.via.join('→') +
      '）：按防环断言拒绝，不再回跳形成死循环。');
  }
  return stampHandoff(result, norm);
}

// —— 显式 handoff（OpenAI 循环规则 b：工具轮决定交接 → 换 agent → 重跑）——
// 目标集 = 路由层既有服务目标（四个）；模型只能“请求”交接到其中之一，盖戳字段（hop/via/maxHops/routeId/时间戳）
// 一律部署端给：调用方传入的是「交接后」的 meta（hop = 当前 hop + 1，via = 本链已走过的目标含当前目标）。
// 复用四不变量：hop > maxHops → ak7-hop-limit-exceeded；目标已在 via → ak7-handoff-loop；未知目标 → 显式拒绝；
// 拒绝一律回执对象（decision:'route_failed'），绝不静默、不截断。
export const HANDOFF_TARGETS = Object.freeze(['tasks.create', 'memory.append', 'documents.generate', 'chat.plain']);
const INTENT_OF_TARGET = Object.freeze({ 'tasks.create': 'task', 'memory.append': 'memory', 'documents.generate': 'document', 'chat.plain': 'chat' });

export function routeHandoffRequest(target, meta) {
  const norm = normalizeRouteMeta(meta);
  if (norm.hop > norm.maxHops) {
    return refuseHandoff(norm, 'ak7-hop-limit-exceeded',
      '路由链深 hop=' + norm.hop + ' 已超过部署端上限 maxHops=' + norm.maxHops +
      '：超限拒绝，停止继续路由（防 A→B→…→A 死循环），绝不静默。');
  }
  const t = typeof target === 'string' ? target : '';
  if (!HANDOFF_TARGETS.includes(t)) {
    return refuseHandoff(norm, 'ak7-handoff-unknown-target', '交接目标「' + String(target ?? '').slice(0, 40) + '」不在可交接目标集内：拒绝，不硬走。');
  }
  if (norm.via.includes(t)) {
    return refuseHandoff(norm, 'ak7-handoff-loop',
      '路由目标 ' + t + ' 已在本链出现过（via: ' + norm.via.join('→') + '）：按防环断言拒绝，不再回跳形成死循环。');
  }
  return stampHandoff({
    ok: true, intent: INTENT_OF_TARGET[t], decision: 'handoff', target: t, reasonCode: 'ak7-handoff-accepted',
    reason: '工具轮请求交接 → ' + t + '（部署端校验通过：未超 hop 上限、未回环）',
    confidence: 'high', asks: [], formatHint: null, memoryKind: null,
  }, norm);
}

// —— 输入框分流（cc 2026-12-06，DSH 代码审计 ②：前端 wantsPlan 边界重放近半错判）——
// 意图判断收归服务端单一口径：前端只问"这句进任务草案（plan）还是进聊天（chat）"，不再自带词表。
// plan = 用户要建一件待办/提醒（走 /plan 确认卡）；其余一律 chat（文档工具、记忆候选、反问澄清、取消改期的诚实说明都在聊天里）。
// 判定顺序（先挡住"像任务其实不是"的，再认"真要办"的）：
//   ① 显式提醒/建任务命令（提醒我/叫我起/别忘了/建个提醒/加个待办…）→ plan——最强信号，压过文档词（"提醒我交方案"）与问句（"能不能提醒我…？"）；
//   ② 取消/改期、致谢、替问代拟、聊聊、问我、情绪、提问、文档、自述 → chat；
//   ③ 时间词 + 具体动作 → plan；否则 chat。
const PLAN_COMMAND_RE = /(?:提醒我|提醒一下|叫我起|喊我起|叫醒我|定个闹钟|别忘了?|^(?:请|麻烦你?)?记得|建个?(?:任务|提醒|待办)|加个?(?:任务|提醒|待办)|新建任务|创建任务|记个待办)/u;
const COMPOSER_CHAT_RULES = [
  // 长尾（cc 2026-12-06 第 10 项）：「明天可能去不了」「明天不用提醒我了」是告知/撤回，不是建任务
  ['composer-cancel', /(?:取消|删(?:掉|除|了)|撤(?:销|掉|了|回)|不(?:想|用|打算)?去了?|不办了|不用了|改到|改成|推迟|挪到|提前到|[去来做办开赶到]不了|不(?:用|要|必)(?:再)?提醒)/u],
  ['composer-thanks', /(?:谢谢|多谢|感谢|(?:上次|之前|昨天|刚才|刚刚)你帮我)/u],
  ['composer-delegate', /^(?:请|麻烦你?)?(?:你)?帮我(?:问问?|查(?:一下|查)?|看看|看一下|写|拟|起草|润色|改改|翻译|想(?:想|个|一下|一想)?|分析|总结|算(?:算|一下)?|搜|找|挑|选|推荐|解释)/u],
  ['composer-talk', /^(?:我们|咱们|咱|我|你)?(?:先)?(?:聊聊|聊一聊|说说|讲讲|谈谈|唠唠)/u],
  ['composer-ask-me', /(?:问我|问你|问几个)/u],
  ['composer-organize', null],
  ['composer-done', null],
  ['composer-remark', /(?:天气(?:真|好|不错|挺|太)|适合[^，。！？]{0,6}(?:走走|逛逛|出去|出门|散步))/u], // DSH R4：「今天天气真好，适合出去走走」是感叹
  ['composer-emotion', /(?:紧张|好累|好烦|累死|心情|开心|难过|郁闷|无聊|焦虑|害怕|担心|崩溃|委屈)/u],
  ['composer-question', QUESTION_RE],
  ['composer-bye', /^(?:一会儿?|待会儿?|等会儿?|回头|明天|晚上|下周|周[一二三四五六日天])见[。！!~～]*$/u], // 「回头见」是道别
  ['composer-choice', /[^，。！？,!?]{2,}还是[^，。！？,!?]{2,}[^吧了，。！？,!?]$/u], // 「上午开会还是下午开会」是在拿主意
  ['composer-document', null],
  ['composer-memory', new RegExp(MEMORY_STATEMENT_RE.source + '|' + MEMORY_TABOO_RE.source, 'u')],
];
// 口语时间（长尾）：下班（顺路）/一会儿/待会/过两天/回头/礼拜X——只在输入框分流用，不动共享 TIME_RE
const PLAN_TIME_RE = new RegExp(TIME_RE.source + '|今天|今早|早上|下班前|下班后|上班前|午饭后|睡前|下班(?!了)|一会儿?|待会儿?|等会儿?|过两天|过几天|(?:这|下个?)?礼拜[一二三四五六日天]?', 'u');
const PLAN_ACTION_RE = new RegExp(ACTION_RE.source + '|吃饭|聚餐|起床|复查|看病|看牙|拿药|去|回|带|见|拜访|打电话|回电话|回复|收衣服|办卡|办理|安排|评审|复盘|讨论|对接|碰头|上[^，。！？\\s]{0,4}课' +
  '|视频|开个会|开[^，。！？\\s了]{1,4}会|复诊|练车|练琴|驾校|洗车|加油|遛狗|签(?:合同|约|字|协议)|保养|年检|关(?:空调|灯|窗|门|电|火|煤气|水)|陪|写完|写好|定下来|把[^，。！？]{1,8}(?:取|吃|交|写|定|发)', 'u');

// 显式命令：去掉否定段后命中提醒/建任务用语，或「时间 + 句尾叫我」。两层共用（聊天层另认 待办/帮我记/记一下）。
// DSH R4 日常 100 句（12-07）：「明早出门前记得关空调」——时间 + 句中「记得」是叮嘱，不是回忆（「我记得/你还记得吗」除外）
const REMIND_SELF_RE = /(?<![我你他她还都])记得(?!吗|不|清|住)[^，。？?]{1,12}[。！!]?$/u;
function planCommand(s) {
  const t = stripNegated(s);
  return PLAN_COMMAND_RE.test(t) || (PLAN_TIME_RE.test(t) && (CALL_ME_RE.test(t) || (REMIND_SELF_RE.test(t) && !QUESTION_RE.test(t))));
}
function explicitCommand(s) {
  return planCommand(s) || TASK_EXPLICIT_RE.test(stripNegated(s));
}
// 办完了的陈述（cc 2026-12-06 全链审计·更新刀）：「房租交了」「今天的会开完了」「交了房租」是在告诉你一件事办完了，
// 不是让你再建一件——此前「明天的报告交了」因为「时间+交」被判成建任务，反向建出一条「的报告交了」。
// 聊天层据此开 task_complete（按名字在未完成任务里对上才标完成，对不上不动）。
const DONE_VERB = '(?:交|办|弄|搞|做|写|买|还|付|缴|寄|取|开|考|面|去|见|打|发|看|吃|订|约|报|签|填|改|收|洗|修|处理|完成|结束|回|接|扔|喝|拿|上|打印)';
const DONE_TAIL_RE = new RegExp(DONE_VERB + '(?:完|好|过|定|妥|掉|回来|到|出来)?了(?:吧|啊|哈|呀)?[。！!~～…]*$', 'u');
const DONE_HEAD_RE = new RegExp('^(?:我|我们)?(?:已经|刚|刚刚|今天|昨天|早就|都)?' + DONE_VERB + '(?:完|好|过)?了[^，,。？?！!]{1,12}[。！!]?$', 'u');
const DONE_SET_RE = /(?:给[^，。？?]{1,8}(?:回|打|发|寄|转)(?:了|过)?[^，。？?了]{0,4}了|把[^，。？?]{1,10}(?:交|发|寄|还|付|给|送|办|弄|做|改|打印|扔|喝|吃|取|拿|接)[^，。？?]{0,8}了|搞定了|弄好了|办妥了|处理好了|完事了|结束了|已经(?:交|办|做|弄|搞|完成|处理|还|付)[^，。？?]{0,10})[。！!~～]*$/u;
const NOT_DONE_RE = /要|快(?!递)|准备|打算|将|就要|该|想|得|没|还没|别|不/u;
// 未来时间作状语（后面不跟「的」）：「明天早上把药吃了」「月底之前把论文交了」是要办，不是办完；
// 「明天的报告交了」（时间修饰名词）仍是办完——与 12-06 全链审计口径一致。
const FUTURE_ADV_RE = /(?:明天|后天|大后天|明早|明晚|下周|下礼拜|下个?月|月底|月末|年底|过两天|过几天|回头|一会儿?|待会儿?|周[一二三四五六日天]|礼拜[一二三四五六日天])(?!的)/u;
const DONE_REASSURE_RE = /[，,]\s*(?:放心吧?|别担心了?|你放心|不用担心)[。！!~～]*$/u;
export function doneStatement(text) {
  const s = SAFE(text).replace(DONE_REASSURE_RE, '');
  if (FUTURE_ADV_RE.test(s)) return false;
  if (!s || s.length > 40 || QUESTION_RE.test(s) || NOT_DONE_RE.test(s.replace(/已经|了$/gu, ''))) return false;
  return DONE_TAIL_RE.test(s) || DONE_HEAD_RE.test(s) || DONE_SET_RE.test(s) || pastReport(s);
}
// 12-09 交叉验证：「我今天去跑步了，跑了5公里」是汇报做过的事，曾因「今天+跑步」被当成要建任务。
// 首个分句以「…了」收尾、整句没有将来/意图词 → 是在说已经发生的事，走聊天。
const PAST_FIRST_CLAUSE_RE = /^(?:我|我们)?(?:今天|昨天|前天|刚才|刚刚|刚|早上|上午|中午|下午|晚上|今早|昨晚)?[^，,。？?！!]{1,14}了[，,。！!]/u;
const INTENT_WORD_RE = /要|想|打算|准备|计划|提醒|记得|别忘|待会|一会|回头|帮我|得去|该去|需要/u;
function pastReport(s) {
  return PAST_FIRST_CLAUSE_RE.test(s) && !INTENT_WORD_RE.test(s) && !FUTURE_ADV_RE.test(s);
}

// Q2（cc 2026-12-07，按 Today）：改动已有任务的说法——取消 / 改时间。只用来给聊天开工具，模型仍须在清单里唯一对上才调。
const CHANGE_RE = /取消|删掉|删了|不去了|不用去了|不办了|不做了|不开了|不参加了|不(?:打算|准备|想)(?:去|参加|开|办)了?|改到|改成|挪到|推到|推迟|延后|往后推|提前到|换到/u;
export function changeStatement(text) {
  const s = SAFE(text);
  return !!s && s.length <= 60 && CHANGE_RE.test(s);
}

// 整理当天/当周已有的事（快捷入口原句「帮我整理今天的任务。」）→ 聊天：聊天已带「按轻重排」的任务上下文，能直接排给你看。
// 不走 plan：生产整理器是规则版，会把这句话本身建成一条叫「整理今天的任务」的新任务（交叉验证实测，人工智障）。
const ORGANIZE_RE = /^(?:请|麻烦你?)?(?:你)?帮我(?:整理|梳理|理(?:一下|理|一理)|排(?:一下|个|排)?|安排(?:一下)?|规划(?:一下)?)[^，。！？,!?]{0,12}(?:任务|待办|事情?|安排|日程|计划|行程)/u;

function composerChatReason(s) {
  if (planCommand(s)) return null;
  for (const [code, re] of COMPOSER_CHAT_RULES) {
    if (code === 'composer-document' || code === 'composer-memory' || code === 'composer-question') continue; // 这三类 routeIntent 自有口径
    if (code === 'composer-organize' ? ORGANIZE_RE.test(s) : code === 'composer-done' ? doneStatement(s) : re.test(s)) return code;
  }
  return null;
}

export function composerRoute(text) {
  const s = SAFE(text);
  if (!s) return { route: 'chat', reasonCode: 'composer-empty' };
  if (RECALL_QUESTION_RE.test(s)) return { route: 'chat', reasonCode: 'composer-recall' }; // 问以前的事，先于「提醒我」
  if (planCommand(s)) return { route: 'plan', reasonCode: 'composer-command' };
  for (const [code, re] of COMPOSER_CHAT_RULES) {
    const hit = code === 'composer-document' ? (DOC_RE.test(s) || ARTIFACT_ONLY_RE.test(s)) : code === 'composer-organize' ? ORGANIZE_RE.test(s) : code === 'composer-done' ? doneStatement(s) : re.test(s);
    if (hit) return { route: 'chat', reasonCode: code };
  }
  // 2026-12-12：命中「给内容」动词且不是显式建任务 → 不判 plan（演示翻车修复）
  if (CONTENT_VERB_RE.test(s) && !TASK_EXPLICIT_RE.test(s)) return { route: 'chat', reasonCode: 'composer-content' };
  if (PLAN_TIME_RE.test(s) && PLAN_ACTION_RE.test(s)) return { route: 'plan', reasonCode: 'composer-time-action' };
  return { route: 'chat', reasonCode: 'composer-chat' };
}
