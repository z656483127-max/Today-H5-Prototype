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
import { parseWorkTime } from './workTime.js';
import { noRecordTurn } from './memory/autoCommit.js';

const SAFE = (text) => String(text ?? '').trim().slice(0, 500);

// 文档：产出动词 + 文档制品词（跟随前端 wantsDoc 与系统提示「产出类请求」口径，但去掉「要」等
// 易把“明天要交报告”误判成生成请求的弱动词）。
const ARTIFACT = '(?:PPT|ppt|幻灯片|演示文稿|演示|文档|报告|周报|月报|季报|日报|总结|纪要|表格|Excel|excel|PDF|pdf|Word|word|简历|清单|方案|企划书|白皮书|简报)';
const DOC_VERB = '(?:帮我|给我|请|麻烦|生成|做|写|出|整|弄|准备|产|搞|来|导出|转成)';
const DOC_RE = new RegExp(DOC_VERB + '[^。！？!?\\n，,]{0,8}' + ARTIFACT, 'u');
// 可视化页（12-10 对照 Today：要网页/可视化就真生成一张页，不再出固定样板）：产出动词 + 页面词 → 同走文档路由，formatHint=page（generate_visual_page）
const PAGE_RE = new RegExp(DOC_VERB + '[^。！？!?\\n，,]{0,12}(?:可视化|网页|页面|时间线|图表|看板|仪表盘|对比图|一张图)', 'u');
// 2026-12-17 审计 F8：「做一份今天的出行攻略 / 做个今天的行程安排」是要一份内容，不是建日程/任务。
// 只认「真产出动词 + 攻略/行程(安排|表|单)/旅行计划…」（不收「帮我」这类壳，免得「帮我看看攻略」误判）；
// 显式提醒/待办、疑问句、完成陈述在 guideRequest() 里排除。「帮我订明天的机票」不在此列（订票是到点动作）。
const GUIDE_NOUN = '(?:攻略|行程(?:安排|表|单|规划)?|(?:旅行|旅游|出行|出游|自驾|度假)(?:计划|规划|方案|清单)|路线规划|游玩路线)';
const GUIDE_VERB = '(?:做|写|出|列|整理|规划|生成|准备|弄|搞|排|拟|定)';
const GUIDE_RE = new RegExp(GUIDE_VERB + '[^。！？!?\\n，,]{0,8}' + GUIDE_NOUN + '|' + GUIDE_NOUN + '[^。！？!?\\n，,]{0,4}(?:帮我|给我|你)?(?:做|写|列|出)(?:一下|下|一份|个|出来)?$', 'u');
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
// 显式存储意图词（与 application/explicitMemory.js KEEP_RE 同口径）：记一下/记一笔/记下来/存下来/写下来…
// 手册：碳基的存储意图不可被覆盖 → 这些说法直接走 Memory 直写，不再反问「建提醒还是记进备忘」。
const MEMORY_KEEP_CMD_RE = /(?:记住|记一下|记一笔|记下来|记下|存下来|存一下|写下来)/u;
const MEMORY_TABOO_RE = /(?:别再提|不要再提|别推荐|不要推荐|别(?:给我|跟我)?(?:推|推送|发)|不要(?:给我|跟我)?(?:推|推送|发)|以后(?:都|也)?(?:别|不要|不用|少)(?:推荐|推|推送|发|提|打扰|提醒)|别(?:打扰|提醒)我)/u;

// 显式禁忌指令（「别再提X / 以后别提醒我X」）：2026-12-14 工作闭环起由主控确定性自动生效（记忆 taboo + 屏蔽规则），
// 不进待确认队列；回忆/质疑句（「你还记得…吗」）不算。纯函数供 chat 层与 admission 共用。
export function explicitTabooIntent(text) {
  const s = SAFE(text);
  if (!s) return false;
  if (/(?:还|是否|是不是)记得/.test(s)) return false;
  return MEMORY_TABOO_RE.test(s);
}

// 整句只有时间 → 反问（歧义不硬走）。必须整句匹配，避免把“早上好”“我不干了，下周去新公司报到”误判为纯时间。
const TIME_ONLY_RE = /^(?:请(?:你|帮我)?|帮我|麻烦(?:你)?)?(?:在)?(?:明天|后天|大后天|今晚|明早|明晚|(?:今天|明天)?(?:上午|中午|下午|傍晚|晚上|凌晨|早上)?\s*[0-9０-９一二三四五六七八九十]{1,2}\s*[点时半](?:\s*[0-9０-９一二三四五六七八九十]{1,2}\s*分?)?|周[一二三四五六日天]|下周|这周|周末|下个?月|月底|月末)\s*(?:的?时候|前|之前|以前)?[。！？!?]?$/u;

const INTENT_PHRASE = { task: '建个提醒/待办', memory: '记进备忘', document: '生成一份文档' };

// 2026-12-14 工作闭环（对齐 3.0 手册 / Today）：一次性时间+事件 → Event；每天/每周/… → Routine；显式「提醒我」→ Event(reminders)。
// 与 workTime.js（shared-contract 纯函数）共用同一套时间解析，路由可解释、不猜。
const EVENT_VERB_RE = /(?:上课|开会|开周会|开例会|会议|吃饭|聚餐|聚会|约饭|约见|见面|拜访|看病|复诊|体检|出差|面试|培训|讲座|婚礼|生日|看电影|健身|游泳|上班|值班|家长会|接机|送机|接站|送站|考试|答辩|汇报|路演|团建|年会|活动|课程|补课|试讲|分享会|看房|搬家|入住|剪彩|出游|旅游|出行|爬山|徒步|露营|逛街|跑步|散步|打球|看展|演出|音乐会|话剧|比赛|钓鱼|野餐|骑行|赏花|接人|送人|取报告|复查|保养|提车|探亲|相亲|约会)/u;
// 截止/待办类动作（交报告/提交/缴费/还款…）仍是 Task，不被一次性时间规则抢走（「明天要交报告」= 到点动作）
const TODO_DEADLINE_RE = /(?:交报告|交材料|交作业|交方案|交水电费|交费|交钱|交表|交税|交保险|交稿|交论文|提交|上交|截止|上线|完成|还钱|还款|缴费|付钱|付款|报销|转账|续费|充值|报名|预约|挂号|取快递|取件|取东西)/u;
// 显式「建任务/加待办」命令压过一次性事件规则（「建个任务：明天开会」仍是任务）
const TASK_NOUN_RE = /(?:建|加|新建|创建|记|列|做|整)(?:个|一个)?(?:任务|待办)/u;
// 复合/查询请求（查天气再说提醒、查一下再写成报告）与取消/改期/否定陈述：不抢跑为 Event/Routine，
// 仍交既有 task/document/chat 链路（「复合请求不抢跑」审计口径）。`提醒我…` 被查/取消词修饰时也不进提醒路由。
const SKIP_WORK_RE = /(?:查一下|查查|查天气|搜一下|搜索|帮我查|对比一下|研究一下)/u;
const SKIP_EVENT_RE = /(?:取消|删(?:掉|除|了)|撤销|改到|改成|推迟|挪到|提前到|不去了|不想去|不用了|不办了|不用提醒|别提醒)/u;
// 询问/回忆/情绪陈述不是「要建日程」：疑问句（除非显式提醒命令）、过去时、情绪/叹息句都留给聊天/既有链路。
const SKIP_EVENT_STATEMENT_RE = /(?:昨天|前天|上周|上次|之前|刚才|刚刚|去年)|(?:好无聊|好累|好紧张|好烦|开心|难过|紧张|心情|唉)|又要.{0,8}了/u;

function guideRequest(s) {
  // 「帮我排一下/规划一下明天的行程」是整理已有安排（ORGANIZE_RE → 聊天直接排），不在此改判
  return GUIDE_RE.test(s) && !ORGANIZE_RE.test(s) && !TASK_EXPLICIT_RE.test(s) && !QUESTION_RE.test(s) && !doneStatement(s);
}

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

// 12-19（收敛 T1，DSH 验收 V4.1）：只说要一个「容器」（PDF/Word/PPT/文档/表格/文件），没说内容、也没指代前文 →
// 先问内容，不拿当天上下文硬生成（曾把「确诊高血压」写进可下载文件）。周报/简历/方案这类自带内容类型的不在此列。
const ARTIFACT_CONTAINER = '(?:PDF|pdf|Word|word|docx|PPT|ppt|幻灯片|演示文稿|文档|文件|表格|Excel|excel)';
const EMPTY_ARTIFACT_SHELL_RE = new RegExp('(?:帮我|给我|替我|请你?|麻烦你?|你)?(?:生成|做|写|出|整|弄|准备|搞|来|导出)?(?:一个|一份|一张|个|份|张|一下|下)?\\s*' + ARTIFACT_CONTAINER + '(?:吧|呗|啊|呀|嘛)?', 'gu');
export function emptyArtifactRequest(text) {
  const s = SAFE(text);
  if (!s || !new RegExp(ARTIFACT_CONTAINER, 'u').test(s)) return false;
  const rest = s.replace(EMPTY_ARTIFACT_SHELL_RE, '').replace(/[\s，,。.！!？?~～…：:]/gu, '');
  return rest.length === 0;
}

function routeDocument(s) {
  if (emptyArtifactRequest(s)) {
    return { ok: true, intent: 'chat', decision: 'ask', target: null, reasonCode: 'ak7-ask-artifact-content',
      reason: '命中规则 ak7-ask-artifact-content（只说了要 PDF/文档，没给内容也没指代前文 → 先问内容，不硬生成）',
      confidence: 'high', asks: ['要做成什么内容？把要放进去的文字、要点或主题发我就行；要转前面聊过的内容，说「把上面的做成 PDF」。'], formatHint: formatOf(s), memoryKind: null };
  }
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
  const doc = DOC_RE.test(s) || ARTIFACT_ONLY_RE.test(s) || PAGE_RE.test(s) || guideRequest(s);
  // 输入框与聊天层单一判断（DSH 2026-12-08 P0-4）：聊天层"要不要 task_create"直接采用输入框同一个判定
  // composerRoute 的 plan 结果——同一句话绝不出现"输入框判聊天、聊天层却开 task_create 反向建任务"的
  // 口径分叉（P0 复现：「帮我记一件事。」输入框 chat、聊天层 task）。PLAN_ACTION 长尾（吃饭/聚餐/视频…）
  // 也随之对齐：输入框判 plan 的句子，聊天兜底同样按任务意图走。
  // 要的是一张页（「做个可视化页面看看这周的安排」）：页不会是提醒，「安排」这类词不再撞成任务去反问
  const task = !(PAGE_RE.test(s) && !TASK_EXPLICIT_RE.test(s)) && composerRoute(s).route === 'plan';
  const memory = MEMORY_STATEMENT_RE.test(s) || MEMORY_KEEP_RE.test(s) || MEMORY_TABOO_RE.test(s);
  /* 2026-12-14 工作闭环：Routine（每天/每周/…+时间）与 Event（一次性时间+事件 / 显式提醒我）优先于「一刀切建任务」。
     记一下/记住（memory）与文档产出（doc）仍优先；待办/截止类动作（交报告/提交/缴费）仍走 Task。 */
  // 2026-12-19 DSH 验收 V1.6：「别记这个：我今天面试挂了」被建成全天日程。
  // 明说别记/忘掉（与记忆直写同一判定 noRecordTurn）→ 这句不建任何日程/例程；
  // 办完了/已发生的陈述（doneStatement「今天的会开完了」、pastOutcome「我今天面试挂了」）是在告诉你结果，不是让你排进日程。
  const workSkip = SKIP_WORK_RE.test(s) || SKIP_EVENT_RE.test(s) || SKIP_EVENT_STATEMENT_RE.test(s)
    || (QUESTION_RE.test(s) && !explicitCommand(s)) || noRecordTurn(s) || doneStatement(s) || pastOutcome(s);
  let work = null;
  if (!doc && !memory && !TASK_NOUN_RE.test(s)) work = parseWorkTime(s, { nowMs: Date.now() });
  if (!doc && !memory && !TASK_NOUN_RE.test(s) && work) {
    // 第二轮：过去时陈述（昨天/前天/上周…）→ 不建任务/日程，确定性说明「已经过去」（疑问/回忆句除外，仍走 chat）
    if (work.reason === 'past' && !QUESTION_RE.test(s)) {
      return base({ intent: 'chat', target: 'chat.plain', reasonCode: 'ak7-past-time',
        reason: '命中规则 ak7-past-time（昨天/前天/上周…已经是过去的时间 → 不新建任务/日程，直接说明已过去）' });
    }
    // 第二轮：不支持的周期（每两周/每N天/每小时）→ 明确回执/追问，绝不误建 Event/Task
    if (work.reason === 'unsupported_recurrence') {
      return base({ intent: 'routine', target: 'routines.create', reasonCode: 'ak7-routine-unsupported',
        reason: '命中规则 ak7-routine-unsupported（' + String(work.label || '该周期') + ' 暂不支持 → 明确说明并给替代说法，不误建日程/任务）' });
    }
    // 第二轮：有钟点/提醒但缺日期（「9点到10点开会」「9点半提醒我」）→ 先问哪天，不猜、不落到 task
    if (work.reason === 'no_date' && (work.hasRange || (work.hasReminderWord && work.hasClock && /(?:提醒我|叫我(?:一下|一声|起床|起来)?)/.test(s)))) {
      const hint = work.hasRange ? '哪天、几点到几点' : '哪天';
      return base({
        ok: true, intent: 'chat', decision: 'ask', target: null, reasonCode: 'ak7-ask-date',
        reason: '命中规则 ak7-ask-date（有时间/提醒但缺日期 → 先问' + hint + '，不猜、不建任务）',
        confidence: 'high', asks: ['没说是' + hint + '——比如「明天9点到10点开会」「明天8点半提醒我」。'], formatHint: null, memoryKind: null,
      });
    }
    if (!workSkip && work && work.ok && work.kind === 'routine') {
      return base({ intent: 'routine', target: 'routines.create', reasonCode: 'ak7-routine-create',
        reason: '命中规则 ak7-routine-create（每天/每周/每月 + 时间 → 建定时任务例程，不建 N 条任务）' });
    }
    if (!workSkip && work && work.ok && work.kind === 'event') {
      // 12-19（收敛 T1 / B13，意图对齐 A08 3/3 复现）：「我想周末去爬山」是愿望，不是排日程指令——先问要不要记到日程，
      // 不直接建（越界写是红线）。带「提醒我/记到日程/建…」等显式指令的照旧直接建。
      if (WISH_EVENT_RE.test(s) && !work.hasReminderWord && !explicitCommand(s)) {
        return { ok: true, intent: 'chat', decision: 'ask', target: null, reasonCode: 'ak7-ask-wish-event',
          reason: '命中规则 ak7-ask-wish-event（愿望/想法 + 时间 → 先问要不要记到日程，不直接建）', confidence: 'high',
          asks: ['要把这件事记到日程里吗？要的话我按你说的时间记上。'], formatHint: null, memoryKind: null };
      }
      // 12-19（收敛 T3）：说了提醒却没说提醒什么（「明天提醒我」→ 标题只剩「提醒」）→ 先问提醒什么，不建空标题提醒。
      if (work.hasReminderWord && GENERIC_EVENT_TITLE_RE.test(String(work.title || '')) && !/(?:叫|喊)(?:我|醒)/u.test(s)) {
        return { ok: true, intent: 'chat', decision: 'ask', target: null, reasonCode: 'ak7-ask-reminder-what',
          reason: '命中规则 ak7-ask-reminder-what（有时间有「提醒我」但没说提醒什么 → 先问，不建空标题提醒）', confidence: 'high',
          asks: ['提醒你什么事？说一句就好，比如「交电费」。'], formatHint: null, memoryKind: null };
      }
      // 12-19（收敛 T3）：说的时刻今天已经过了（「今天下午3点提醒我开会」在 19:50 说）→ 不建过去的提醒，先问。相对时长不在此列。
      // 只对说了具体钟点的（「3点」「15:00」）判过去；「今晚/下午」这类时段默认钟点不算（说话时可能正处在这个时段里）。
      if (!work.relativeMs && work.allDay !== true && EXPLICIT_CLOCK_RE.test(s) && Number.isFinite(Date.parse(work.start)) && Date.parse(work.start) < Date.now() - 60000) {
        return { ok: true, intent: 'chat', decision: 'ask', target: null, reasonCode: 'ak7-ask-past-time',
          reason: '命中规则 ak7-ask-past-time（说的时刻已经过了 → 不建过去的日程/提醒，先问是不是改到明天）', confidence: 'high',
          asks: ['这个时间今天已经过了——是明天同一时间，还是换个时间？'], formatHint: null, memoryKind: null };
      }
      if (work.hasReminderWord) {
        return base({ intent: 'event', target: 'events.create', reasonCode: 'ak7-event-reminder',
          reason: '命中规则 ak7-event-reminder（提醒我 + 可解析时间 → 建日程并挂提醒）' });
      }
      if (EVENT_VERB_RE.test(s) && !TODO_DEADLINE_RE.test(s)) {
        return base({ intent: 'event', target: 'events.create', reasonCode: 'ak7-event-time',
          reason: '命中规则 ak7-event-time（一次性时间 + 事件动作 → 建日程，不建任务）' });
      }
    }
  }
  // 「帮我记一下，我喜欢猫」：输入框按记忆规则走 chat，但聊天层仍要保留"建提醒还是记进备忘"的结构化反问
  // （显式"帮我记"+自述事实 = 两可；这是反问而非开工具，不违反单一判断）。
  if (!doc && !task && explicitCommand(s) && memory && !MEMORY_KEEP_CMD_RE.test(s)) return ask(s, ['task', 'memory'], 'ak7-ask-conflict');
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

// 2026-12-14 工作闭环：文档/页面意图 → 结构化产物模板（纯规则；不匹配走旧工具链，返回 null）。
// 2026-12-14 第七轮 P1-A「活材料」（A3）：**模板降级为显式可选脚手架**。
//   常见关键词（提案/周报/方案/评审/复盘/可视化）不再被这里截胡进固定模板：
//   「做一份客户提案」「写本周周报」「做个方案」「做个评审」「把今天的安排做成可视化页」→ 返回 null，
//   由 reply.js 走 **模型 + 真实来源**（generate_document / generate_visual_page）自由成文。
//   只有用户**显式要求某个模板/脚手架**才命中规则模板（例如「用提案模板生成一份提案文档」「按周报模板写」
//   「套固定模板做可视化」「模板：提案」「用时间线模板做一张页」）；任务面板 / `POST /api/tomorrow/artifacts`
//   显式传 template 的固定模板管线不受影响（那是用户主动选的脚手架）。
export const EXPLICIT_TEMPLATE_MARK = /(?:模板|脚手架|固定版式|固定格式)/u;
// 显式用法：用/按/套/走/照/采用/指定…模板（中间最多隔 12 字，如「按我们公司的周报模板」）。
const TEMPLATE_USE_RE = /(?:用|按|按照|依照|照|套|套用|套着|走|使用|采用|选|指定|选择).{0,12}(?:模板|脚手架|固定版式|固定格式)/u;
// 「模板：提案」「模板生成」「模板版」这类显式构造；或「提案模板 / 可视化模板 / 周报脚手架」。
const TEMPLATE_NAMED_RE = /(?:模板|脚手架)\s*[：:]\s*(?:提案|周报|月报|评审|复盘|方案|计划|可视化|项目状态|时间线|对比|数据报告|retro|proposal|weekly|review|plan|project-status|timeline|compare|data-report)/iu;
const TEMPLATE_AS_FORM_RE = /(?:模板|脚手架)(?:生成|来|做|版|形式|样式)/u;
const TEMPLATE_FAMILY_RE = /(?:提案|周报|月报|评审|复盘|方案|计划|可视化|项目状态|时间线|对比|数据报告|proposal|weekly|review|plan|project-status|timeline|compare|data-report)\s*(?:模板|脚手架)/iu;

export function explicitTemplateSpec(text, formatHint = null) {
  const s = String(text || '');
  if (!s || !EXPLICIT_TEMPLATE_MARK.test(s)) return null;
  // 必须显式表达「用/按/套…模板」「模板：XX」「模板生成/版」。
  // 「帮我写一份周报模板」是“要一份模板文件”而不是“套周报模板”——不命中规则模板，走默认模型材料（V2 红队探针）。
  const explicit = TEMPLATE_USE_RE.test(s) || TEMPLATE_NAMED_RE.test(s) || TEMPLATE_AS_FORM_RE.test(s);
  if (!explicit) return null;
  // 显式“写/做/生成 一份 XX模板”是把模板本身当交付物（不是套模板）→ 让模型写，不进固定模板管线。
  if (/(?:写|做|生成|出|整|弄|拟|起草)(?:一份|一个|个|份)?[^，。！？]{0,8}模板/u.test(s) && !TEMPLATE_USE_RE.test(s)) return null;
  const isVisual = formatHint === 'page' || /(?:可视化|报告页|页面|看板|时间线|仪表盘|一张图|项目状态|项目进展)/.test(s);
  if (isVisual) {
    let template = 'project-status';
    if (/时间线|日程|安排/.test(s)) template = 'timeline';
    else if (/复盘|retro/i.test(s)) template = 'retro';
    else if (/对比|compare/i.test(s)) template = 'compare';
    else if (/数据报告|数据|周报|月报|指标|data-report/i.test(s)) template = 'data-report';
    return { kind: 'visual', template };
  }
  if (formatHint && formatHint !== 'docx') return null; // pptx/xlsx/pdf 仍走模型 generate_document 工具链
  let template = null;
  if (/提案|proposal/i.test(s)) template = 'proposal';
  else if (/周报|月报|周总结|本周总结|weekly/i.test(s)) template = 'weekly';
  else if (/评审|复盘|review/i.test(s)) template = 'review';
  else if (/方案|计划|规划|plan/i.test(s)) template = 'plan';
  return template ? { kind: 'document', template } : null;
}

export function workArtifactSpec(text, formatHint = null, options = null) {
  // 调用方可显式传 template（结构化脚手架参数，如测试/内部工具）；否则只认文本里的显式模板要求。
  const opt = options && typeof options === 'object' ? options : {};
  const forced = typeof opt.template === 'string' ? opt.template.trim() : '';
  if (forced) {
    const kind = opt.kind === 'visual' || forced === 'timeline' || forced === 'compare' || forced === 'project-status' || forced === 'data-report' || forced === 'retro' ? 'visual' : 'document';
    const allowed = kind === 'visual'
      ? ['project-status', 'timeline', 'compare', 'data-report', 'retro']
      : ['proposal', 'weekly', 'review', 'plan'];
    if (allowed.includes(forced)) return { kind, template: forced };
    return null;
  }
  const spec = explicitTemplateSpec(text, formatHint);
  if (!spec) return null;
  return spec;
}

// 活材料意图（默认模型路径判定，纯函数、零 IO）：文档路由（routeIntent）或「产出动词 + 材料名词」。
// 命中只用于 reply.js 注入「活材料」规则 + 真实来源块 + 必须调 generate_document/generate_visual_page 的提醒，
// **不**决定固定模板（模板只由 workArtifactSpec 显式命中）；也不改变 routeIntent/composerRoute 既有判定。
// R7.1：补「改成/改为/转成/精简/润色/改写/整理/做成」等改写说法（V1 探针「把客户提案改成给客户看的版本」→ 默认材料更新路径）。
// 2026-12-15（QA）：裸「做」会把「下一步该做什么？」误判成做材料（附件标记里又带「任务材料/报告」等名词 → 抢生成 docx）；
// 收窄为产出搭配：做成/做一个/做份/做个/做表格…；纯疑问「做什么」不再算产出动词。附件标记在 materialIntentOf 里先剥离。
const MATERIAL_VERB_RE = /(?:生成|做(?:成|一|个|份|出|好|一下|下|版|PPT|ppt|表格|文档|材料|报告|方案|周报|清单|点)|写|出|整|弄|准备|来|导|转成|整理成|写成|拟|起草|改一版|更新|压缩|扩写|换成|换一版|列|列出|梳理|汇总|拆成|改成|改为|变成|精简|润色|改写|整理|补充|加上|加一页)/u;
const MATERIAL_NOUN_RE = /(?:提案|周报|月报|周总结|本周总结|方案|计划|规划|评审|复盘|总结|汇报|报告|照护|清单|安排|时间线|可视化|页面|看板|仪表盘|一页|PPT|ppt|幻灯片|演示|表格|Excel|excel|文档|材料|纪要|行程|卡片|攻略|简报|白皮书|企划|待办计划|待办清单|任务清单)/u;
export function materialIntentOf(text, intent = null) {
  // 附件/任务材料的标记不是用户正文：先剥掉，避免「附件：任务材料-交季度报告.txt」里的 材料/报告 让「下一步该做什么？」误判成做材料。
  const s = SAFE(text)
    .replace(/〔附件：[^〔〕\n]{1,160}〕/g, ' ')
    .replace(/(?:该|要|需要|下一步|接下来)?\s*(?:做|写|办|干)什么/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return null;
  const routed = intent && typeof intent === 'object' ? intent : null;
  // 只认「文档路由」或「普通聊天里的产出请求」；task/event/routine/memory 路由不被这里抢走。
  if (routed && routed.intent && routed.intent !== 'document' && routed.intent !== 'chat') return null;
  if (routed && routed.decision === 'ask') return null;
  if (routed && routed.ok === false) return null;
  const docRouted = !!(routed && routed.ok !== false && routed.intent === 'document');
  const verbNoun = MATERIAL_VERB_RE.test(s) && MATERIAL_NOUN_RE.test(s);
  if (!docRouted && !verbNoun) return null;
  // 纯审阅/咨询（「评审一下这个方案」没有产出动词）不命中；疑问式“能不能写周报”仍可按材料请求处理（模型自会确认）。
  const wantsPage = (routed && routed.formatHint === 'page') || /(?:可视化|页面|看板|时间线|仪表盘|图表|一张图|H5|一页图|图卡)/.test(s);
  const format = routed && routed.formatHint && routed.formatHint !== 'docx'
    ? routed.formatHint : (wantsPage ? 'page' : 'docx');
  const explicit = workArtifactSpec(s, format);
  const update = /(?:更新|换一版|换种形态|换一个形态|改成|改为|换成|转成|变成|压缩|扩写|精简|润色|改写|补充|加上|加一页|补一页|最新进展|再生成|重新生成|版本|给客户看|客户版|给老板看|正式版|一页版)/.test(s);
  return {
    material: true,
    format,
    visual: format === 'page' || format === 'pptx' && false,
    explicitTemplate: explicit ? explicit.template : null,
    update: update && !explicit,
  };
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
  // 2026-12-14 灵感预设修复：可视化页/复盘是产出类请求，不能被 PLAN_TIME_RE+PLAN_ACTION_RE（"今天/这周"+"安排/复盘"）抢成任务草案。
  ['composer-visual', PAGE_RE],
  ['composer-retro', /(?:复盘|回顾)(?:一下|下|一遍)?(?:这周|本周|今天|最近|这阵子)?[。！!~～]?$/u],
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
// 12-19 DSH 验收 V1.6：整句就是一个「…了」分句（「我今天面试挂了」）也是在说已经发生的事——只用来挡「建日程/例程」，
// 不并入 doneStatement（「下雨了」「我到家了」不是办完了某件待办，不能借此开 task_complete）。
// 只剩通用词的提醒标题（parseWorkTime 剥掉时间/提醒词后什么都没剩）
const EXPLICIT_CLOCK_RE = /\d{1,2}\s*(?:[点时:：])|[零一二两三四五六七八九十]{1,3}\s*[点时]/u;
const GENERIC_EVENT_TITLE_RE = /^(?:提醒|日程|事情?|一下|这件事|那件事)?$/u;
// 愿望口吻（想/想要/很想/考虑/琢磨）：说的是想法，不是排日程指令。「打算/准备/要」是计划，不在此列。
const WISH_EVENT_RE = /(?:^|[，,。；;\s])(?:我|我们|咱们?)?(?:也|还|真|好|一直|最近|有点|挺)?(?:想|想要|好想|很想|考虑|琢磨着?)(?!(?:起来|到|起|法|象|必))/u;
const PAST_TIME_HEAD = '^(?:我|我们)?(?:今天|昨天|前天|刚才|刚刚|刚|早上|上午|中午|下午|晚上|今早|昨晚)?';
const PAST_WHOLE_CLAUSE_RE = new RegExp(PAST_TIME_HEAD + '[^，,。？?！!]{1,14}了[。！!~～…]*$', 'u');
// 12-19（收敛 T1）：「动词了＋宾语」整句（「我今天去看了牙医」「下午开了会」）同样是已发生的事。
// 取舍：宁可把少见的「开完会了去接孩子」当聊天（用户再说一遍即可），也不把已发生的事建成任务/日程（越界写是红线）。
const PAST_VERB_OBJECT_RE = new RegExp(PAST_TIME_HEAD + '[^，,。？?！!了]{1,8}了[^，,。？?！!了]{1,10}[。！!~～…]*$', 'u');
function pastOutcome(s) {
  return (PAST_WHOLE_CLAUSE_RE.test(s) || PAST_VERB_OBJECT_RE.test(s)) && !INTENT_WORD_RE.test(s) && !FUTURE_ADV_RE.test(s) && !QUESTION_RE.test(s);
}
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
const ORGANIZE_RE = /^(?:请|麻烦你?)?(?:你)?(?:帮我)?(?:整理|梳理|理(?:一下|理|一理)|排(?:一下|个|排)?|安排(?:一下)?|规划(?:一下)?)[^，。！？,!?]{0,12}(?:任务|待办|事情?|安排|日程|计划|行程)/u;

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
    /* 2026-12-14 灵感预设修复：文档判定与聊天层 routeIntent 的 doc 判定对齐——必须包含 PAGE_RE（可视化/网页/看板…）。
       原来 composerRoute 只认 DOC_RE||ARTIFACT_ONLY_RE，漏了 PAGE_RE → 「把今天的安排做成可视化页」被时间+安排词抢去 plan 出行动草案；
       而聊天层 routeIntent 用 PAGE_RE 判 document/page —— 输入框分流与聊天层判定自相矛盾。 */
    const hit = code === 'composer-document' ? (DOC_RE.test(s) || ARTIFACT_ONLY_RE.test(s) || PAGE_RE.test(s) || guideRequest(s)) : code === 'composer-organize' ? ORGANIZE_RE.test(s) : code === 'composer-done' ? doneStatement(s) : re.test(s);
    if (hit) return { route: 'chat', reasonCode: code };
  }
  // 2026-12-19 DSH 验收 V1.6：明说别记/忘掉（与记忆直写同一判定）→ 这句只聊天，不出任务草案（显式「提醒我/建任务」已在上面 planCommand 先走）
  if (noRecordTurn(s)) return { route: 'chat', reasonCode: 'composer-no-record' };
  // 同上：整句是已发生的事（「我今天面试挂了」）→ 聊天，不出任务草案
  if (pastOutcome(s)) return { route: 'chat', reasonCode: 'composer-past' };
  // 2026-12-12：命中「给内容」动词且不是显式建任务 → 不判 plan（演示翻车修复）
  if (CONTENT_VERB_RE.test(s) && !TASK_EXPLICIT_RE.test(s)) return { route: 'chat', reasonCode: 'composer-content' };
  if (PLAN_TIME_RE.test(s) && PLAN_ACTION_RE.test(s)) return { route: 'plan', reasonCode: 'composer-time-action' };
  return { route: 'chat', reasonCode: 'composer-chat' };
}

// 2026-12-15（R8.8）：显式提醒 + 明确时间 → 不做任务草案卡，直接交给聊天层执行（event_create/task_create）。
// 用户实测「一分钟后提醒我睡觉」被 planTurn 做成“时间待确认”草案卡（时间未提供，未编造）——说完就该建立。
export function isDirectReminderRequest(text) {
  const s = SAFE(text);
  if (!s) return false;
  if (!/(?:提醒我|叫我|喊我)/.test(s)) return false;
  // 相对时长：一分钟后 / 1分钟后 / 一分钟以后 / 十分钟后 / 过一分钟 / 两小时内
  if (/(?:\d+|[零一二两三四五六七八九十百]+)\s*(?:秒钟?|分钟|分|小时|钟头)\s*(?:后|之后|以后|过后|内)/.test(s)) return true;
  if (/过\s*(?:\d+|[零一二两三四五六七八九十百]+)\s*(?:秒钟?|分钟|分|小时|钟头)/.test(s)) return true;
  // 明确日期 + 时段/时刻：明天下午三点提醒我开会 / 提醒我明天下午三点开会
  if (/(?:今天|明天|后天|今晚|明早|明晚|大后天|周[一二三四五六日天]|星期[一二三四五六日天]|下周[一二三四五六日天]?)/.test(s)
    && /(?:\d{1,2}\s*[:：]\s*\d{2}|\d{1,2}\s*点|上午|下午|中午|晚上|早上|凌晨|傍晚)/.test(s)) return true;
  // 明确钟点：14:30 提醒我…
  if (/\d{1,2}\s*[:：]\s*\d{2}/.test(s)) return true;
  return false;
}

// 2026-12-15（R8.9）：明确任务指令 / 单条带时间的待办 → 不做任务草案卡，直走聊天层规则落库。
// 「帮我建个任务：周五前把方案定稿」「周五前把方案定稿」「明天要交报告」说完就建；多条清单/模糊句仍走草案卡确认。
export function isDirectTaskRequest(text) {
  const s = SAFE(text);
  if (!s) return false;
  if (/(?:提醒我|叫我|喊我)/.test(s)) return false; // 提醒走 isDirectReminderRequest（有明确时间才直建；无时间仍让用户补时间）
  if (/(?:帮我)?(?:建|创建|新建|加|添加|记|登记|记一下|加一下)\s*(?:个|一个|一条|件|条)?\s*(?:任务|待办|todo)/i.test(s)) return true;
  // 单条待办（没有多项分隔）：带截止/时间表达 + 动作。多条用，/、/； 分开 → 留给草案卡逐项核对。
  const parts = s.split(/[，,；;。\n]+/).map(x => x.trim()).filter(Boolean);
  if (parts.length !== 1) return false;
  if (/[？?]|(?:什么|怎么|如何|哪些|哪个|吗|呢)/.test(s)) return false; // 问句/咨询不是派活
  const timeOrDue = /(?:要|得|需要|必须|前|之前|截止|以前)/.test(s) || /(?:今天|明天|后天|今晚|明早|明晚|周[一二三四五六日天]|下周|上午|下午|中午|晚上|早上)/.test(s);
  if (!timeOrDue) return false;
  if (!/(?:交|写|做|发|提交|完成|处理|准备|买|去|打|联系|回复|整理|确认|续费|缴费|报销|定稿|安排|跟进|开会|面试|复诊|寄|送|签|付|还)/.test(s)) return false;
  return true;
}

// 2026-12-16（R9.0）：按用户描述修订已生成材料。独立于 materialIntentOf（后者要求有材料名词）；
// 「把第二段改成…」「删掉参考来源第 2 条」「给这份材料加一节风险」这类无名词/无产出动词的说法也能识别，
// 由 reply 结合 materialContext 里的「上一版内容（修订底稿）」决定是否进入修订流程（没有旧材料则仍按普通聊天）。
export function isMaterialRevisionText(text) {
  const s = SAFE(text);
  if (!s) return false;
  const edit = /(?:改成|改为|换成|转成|变成|更换|替换成?|删掉|删去|去掉|删除|移除|加上|加一节|加一段|加一条|加个|加一页|加一版|增加|补充|修改|改一下|改一改|调整|更正|更新为|写成|润色|压缩|扩写|精简|改写|重写|打磨|统一成|统一为)/.test(s);
  const target = /(?:标题|副标题|开头|结尾|第?[一二三四五六七八九十\d]+\s*(?:段|节|条|部分|点|项|句|栏|块)|参考来源|来源|数据|表格|内容|文字|语气|措辞|口吻|称呼|名字|日期|金额|数字|章节|段落|列表|封面|末尾|最后|分析|判断|依据|观点|看法|建议|细节|案例|例子)/.test(s);
  const docRef = /(?:这份|这篇|这个|上面|刚才|上一版|里面|其中|原文|材料|总结|报告|文档|可视化|页面|周报|方案|PPT|ppt|文字|内容|这一版|这版|这页)/.test(s);
  const imperative = /(?:把|将|给|对|在|往).{0,30}(?:改|换|删|加|调|补|写|更|润|压|扩|精|整|移|融入|丰富|深入|展开)|(?:其他|其余|别的|剩下).{0,8}(?:不变|别动|保持|原样|不要动)/.test(s);
  const toneOnly = /(?:语气|口吻|措辞).{0,10}(?:正式|轻松|简洁|专业|温和|直接|硬|软|再|一点|一些|更)/.test(s);
  // R10.1：材料跟进里的「再详细一点/更详细/展开讲讲/加上你的分析和判断/重做一版」——之前全部识别不到，
  // 模型拿不到上一版底稿 → 页面「重做没做成」。这些模糊跟进词只在 reply 有旧材料底稿时才升级成修订，无旧材料仍按普通聊天。
  const expandAsk = /(?:再|更|多|进一步)?(?:详细|具体|细化|深入|展开|丰富|全面|完整|扩充|加长|深化)(?:一点|一些|些|点|讲讲|说说|写写|讲|说|写|地)?/.test(s);
  const addAnalysis = /(?:加上|加入|加进|加一些|加点|补充|增加|带上|融入|放进去?|写进去?|多写|多给|多一些|多一点|多些|多点|来点|来一些).{0,24}(?:分析|判断|依据|观点|看法|建议|解读|点评|洞察|推理|理由|案例|例子|数据|细节)/.test(s);
  const yourAnalysis = /(?:你的|一些|更多|多点|多点你的).{0,8}(?:分析|判断|依据|观点|看法|建议|解读|洞察)/.test(s);
  const redoOne = /(?:重新|重|再)(?:做|生成|写|出|画|来|弄|整理)(?:一版|版|一个|一份|一次|一下)/.test(s);
  const stronger = /(?:太简单|太短|不够详细|不够深入|没写透|内容太少|太粗略|太简略)/.test(s);
  const bareExpand = /(?:再详细|更详细|详细一点|详细些|具体一点|再具体|展开讲|展开说|展开写|深入一点|丰富一点|再丰富|重做一版|重新做一版)/.test(s);
  const followupEdit = (expandAsk || addAnalysis || yourAnalysis || redoOne || stronger) && (docRef || imperative || addAnalysis || yourAnalysis || bareExpand || (redoOne && s.length <= 12));
  return (edit && target && (docRef || imperative)) || (toneOnly && (docRef || imperative)) || followupEdit;
}
