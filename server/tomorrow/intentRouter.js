// A-K7 规则意图路由（2026-12-04，纯函数、零依赖）：
// 聊天输入先判意图——task → tasks.create（任务服务）；memory → memory.append（记忆服务，
// 复用既有轮后抽取/候选管线 admitChatMemory，不新建业务逻辑）；document → documents.generate
// （generate_document 工具 → L5 注入的 generateDocument 执行器接 documents 服务）；
// 其余 → chat.plain（普通聊天）。判断不了（只有时间没说事 / 多类意图冲突）→ ask 先反问，绝不硬走。
// 路由结果可解释：decision/reasonCode/reason 随 SSE intent.route 事件原样透出。
// 与 dueTime/conditionEngine 同策略：纯判定、零依赖，作为跨层共享契约（shared-contract）。
const SAFE = (text) => String(text ?? '').trim().slice(0, 500);

// 文档：产出动词 + 文档制品词（跟随前端 wantsDoc 与系统提示「产出类请求」口径，但去掉「要」等
// 易把“明天要交报告”误判成生成请求的弱动词）。
const ARTIFACT = '(?:PPT|ppt|幻灯片|演示文稿|演示|文档|报告|周报|月报|季报|日报|总结|纪要|表格|Excel|excel|PDF|pdf|Word|word|简历|清单|方案|企划书|白皮书|简报)';
const DOC_VERB = '(?:帮我|给我|请|麻烦|生成|做|写|出|整|弄|准备|产|搞|来|导出|转成)';
const DOC_RE = new RegExp(DOC_VERB + '[^。！？!?\\n，,]{0,8}' + ARTIFACT, 'u');
// 整句只有制品词（“文档”“PPT”）也按文档请求处理——与前端 wantsDoc 第二分支一致。
const ARTIFACT_ONLY_RE = /^(?:PPT|ppt|文档|表格|Excel|PDF|pdf|报告|周报|月报|简历|清单|简报)\s*[：:，,]?\s*$/u;

// 任务：显式建任务动词（沿用 reply.js 既有 explicitTask 口径）；或“时间词 + 动作动词”且不是疑问句。
// 动作词只收具体动作（开会/提交/买/取/体检…），不收“做/写”（留给文档规则，避免“明天写周报”双命中）。
const TASK_EXPLICIT_RE = /(?:建个?任务|加个?任务|新建任务|创建任务|建个?提醒|加个?提醒|提醒我|待办|帮我记|记一下|别忘了|别忘)/u;
const TIME_RE = /(?:明天|后天|大后天|今晚|明早|明晚|上午|中午|下午|傍晚|晚上|凌晨|半夜|[0-9０-９一二三四五六七八九十]{1,2}\s*[点时半]|周[一二三四五六日天]|下周|这周|周末|下个?月|月底|月末|年初|年底|年前|放假|过节|圣诞|元旦|国庆|春节)/u;
const ACTION_RE = /(?:开会|会议|有会|提醒|提交|上交|报销|缴费|付钱|付款|转账|预约|体检|健身|上课|考试|面试|值班|出差|汇报|述职|答辩|完成|截止|上线|搬家|收房|过户|办证|办手续|报名|充值|签到|买|订|寄|约|送|取快递|取钱|取件|取报告|取药|取货|还钱|还款|还书|还信用卡|还房贷|还车贷|还债|还愿|接孩子|接娃|接机|接站|接货|接人|接单|接活|(?<!直)接|(?<!出)发|交报告|交方案|交材料|交作业|交费|交钱|交表|交房|交车|交款|交税|交保险|交话费|交电费|交水费|交燃气|交物业|交稿|交论文|(?<!社)(?<!外)交(?!通|往|流|易))/u;
const TASK_QUESTION_RE = /(?:吗|？|\?|什么|怎么|如何|为什么|好不好|要不要|行不行|多少|几点|几号)/u;

// 记忆：自述事实（“我养了…”“我喜欢…”）或偏好/禁忌指令（“别推荐…”“别再提…”“以后别…”）。
// “记住：X”与 memoryExtract 模板同口径 → fact；“别推荐/别再提/以后别” → taboo。
const MEMORY_STATEMENT_RE = /(?:我(?:家|们家)?(?:养了?|养)|我(?:是|住在?)|我(?:很|特别|比较|最|挺|还蛮|就)?(?:喜欢|爱(?:吃|喝|看|听)?|讨厌|怕|烦)|我(?:不|别)(?:喜欢|爱|吃|喝)|我(?:对(?:海鲜|花粉|猫毛|尘螨)?)?过敏|我忌口|我吃素|我(?:老家|籍贯|家乡)在)/u;
const MEMORY_KEEP_RE = /记住[：:，,]?\s*/u;
const MEMORY_TABOO_RE = /(?:别再提|不要再提|别推荐|不要推荐|别(?:给我|跟我)?(?:推|推送|发)|不要(?:给我|跟我)?(?:推|推送|发)|以后(?:都|也)?(?:别|不要|不用|少)(?:推荐|推|推送|发|提|打扰|提醒)|别(?:打扰|提醒)我)/u;

// 整句只有时间 → 反问（歧义不硬走）。必须整句匹配，避免把“早上好”“我不干了，下周去新公司报到”误判为纯时间。
const TIME_ONLY_RE = /^(?:请(?:你|帮我)?|帮我|麻烦(?:你)?)?(?:在)?(?:明天|后天|大后天|今晚|明早|明晚|(?:今天|明天)?(?:上午|中午|下午|傍晚|晚上|凌晨|早上)?\s*[0-9０-９一二三四五六七八九十]{1,2}\s*[点时半](?:\s*[0-9０-９一二三四五六七八九十]{1,2}\s*分?)?|周[一二三四五六日天]|下周|这周|周末|下个?月|月底|月末)\s*(?:的?时候|前|之前|以前)?[。！？!?]?$/u;

const INTENT_PHRASE = { task: '建个提醒/待办', memory: '记进备忘', document: '生成一份文档' };

function formatOf(text) {
  if (/PPT|ppt|幻灯片|演示文稿|演示/.test(text)) return 'pptx';
  if (/表格|Excel|excel/.test(text)) return 'xlsx';
  if (/PDF|pdf/.test(text)) return 'pdf';
  return 'docx';
}

const base = (extra) => ({ ok: true, decision: 'route', confidence: 'high', asks: [], formatHint: null, memoryKind: null, ...extra });

function routeTask(s) {
  if (TASK_EXPLICIT_RE.test(s)) {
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
  const doc = DOC_RE.test(s) || ARTIFACT_ONLY_RE.test(s);
  const task = TASK_EXPLICIT_RE.test(s) || (TIME_RE.test(s) && ACTION_RE.test(s) && !TASK_QUESTION_RE.test(s));
  const memory = MEMORY_STATEMENT_RE.test(s) || MEMORY_KEEP_RE.test(s) || MEMORY_TABOO_RE.test(s);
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
