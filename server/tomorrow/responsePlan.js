// ResponsePlan 行为合约（任务卡 20261217-01 · Phase 0 + Phase 1 最小门控）【shared-contract，纯函数、零 IO】
//
// 一句话：每轮先决定「该不该问、该不该记、该不该推、该不该生成」，再由程序按字段机械执行。
//   · 规则层（routeIntent / composerRoute / gapDetect / materialIntentOf）只提供信号（signals），
//     不再各自决定用户可见的提问 / 文档 / 记忆 / 建议；本模块是唯一把信号归并成决策的地方。
//   · 默认：不问、不记、不推、不生成（needs_clarification=false / memory_action='skip' /
//     suggestion_action='skip' / artifact_allowed=false）；只有命中明确证据才放开。
//   · 确定性动作链（提醒 / 任务 / 日程 / 例程 / 禁忌：workTime / workActions / scheduleEvents / workDelivery）
//     原样保留：plan 只把它们标成 mode='action'，不改其路由、时间解析、执行与回执。
//   · blocking_question 最多 1 个；只有 action/deliver 模式、且缺的是「不问会做错」的信息时才有。
// 合约文档：docs/plan/ResponsePlan-行为合约-20261217.md；黄金用例：server/tomorrow/response-plan.test.mjs。
import { routeIntent, materialIntentOf, isMaterialRevisionText, doneStatement, changeStatement } from './intentRouter.js';
import { writeContextOf } from './chat/writeConsent.js';
import { isGreetingOrAck, isQuestionLike, isExplicitRemember, noRecordTurn, isOneOffDirective } from './memory/autoCommit.js';

export const RESPONSE_PLAN_VERSION = 1;
export const PLAN_MODES = Object.freeze(['chat', 'answer', 'memory', 'action', 'deliver']);
export const MEMORY_ACTIONS = Object.freeze(['skip', 'candidate', 'profile']);
export const SUGGESTION_ACTIONS = Object.freeze(['skip', 'consider']);
export const CONTEXT_KINDS = Object.freeze(['weather', 'schedule', 'tasks', 'memory', 'attachment', 'date']);
export const CONFIDENCE = Object.freeze(['high', 'medium', 'low']);
// 本轮真正需要追问时，六缺件里只有这两个槽属于「不问会做错」（gapDetect 注释：标准、执行与验收优先）；其余槽是可选补充。
export const BLOCKING_GAP_SLOTS = Object.freeze(['standard', 'owner']);

const ATTACH_MARK_RE = /〔附件：[^〔〕\n]{1,160}〕/gu;
const clean = (v) => String(v == null ? '' : v).replace(ATTACH_MARK_RE, ' ').replace(/\s+/gu, ' ').trim().slice(0, 500);
const hanLen = (s) => (String(s).match(/[\p{Script=Han}A-Za-z0-9]/gu) || []).length;

// —— 记忆信号 ——
// 稳定的、关于他自己的事（身份 / 居住 / 安全相关 / 长期偏好 / 家人宠物）：可进入画像（profile 上限，逐条仍过 autoCommitEligible）。
const STABLE_SELF_RE = /我(?:叫|姓|是(?!不是)|住在?|老家|籍贯|家乡|养了?|家(?:里)?(?:有|养)|对[^，。！？,!?]{1,8}过敏|忌口|吃素|不吃|不喝|(?:很|特别|比较|最|挺|一直|就)?(?:喜欢|爱(?:吃|喝|看|听|玩)?|讨厌|怕|受不了)|的(?:生日|车牌|工作|职业|老婆|老公|女儿|儿子|孩子|爸|妈|父亲|母亲)|(?:老婆|老公|女儿|儿子|孩子|爸|妈|父亲|母亲)(?:叫|是|在|今年))/u;
// 他提到自己/家人（去掉「帮我/给我/提醒我…」这类只是请求壳的「我」）
const REQUEST_SHELL_RE = /(?:帮|给|替|告诉|提醒|叫|喊|问|让|陪|带|跟|和|教|请|发|传|寄|转|借|送|还)我/gu; // 审计 F12：「发我邮箱吧」的「我」是请求壳
const SELF_MENTION_RE = /我|咱|俺|(?:老婆|老公|女儿|儿子|孩子|爸爸|妈妈|父母|家里|宝宝|猫|狗)/u;
// 愿望 / 打算（想换车、想买包、打算学钢琴）：是此刻的想法，不是派活，也不是稳定事实 → 最多候选。
const WISH_RE = /(?:^|[，,。；;！!\s])(?:(?:现在|最近|今年|明年|以后|将来|过两年|下个?月|年底)\s*)?(?:我|我们|咱们?)?(?:也|还|真|好|一直|最近|有点|挺)?(?:想|想要|好想|很想|打算|准备|考虑|琢磨着?)(?:换|买|入手|弄|搞|去|学|试试|养|租|卖|装|做|开|报|搬|转行|跳槽|创业)/u;
// 事实/记忆文本里的愿望（「用户想换辆车」「用户打算明年创业」）：灵感价值门用来挡「围绕愿望列下一步清单」（审计 F4）。
export function isWishText(text) {
  const t = String(text == null ? '' : text).replace(/^\s*(?:用户|他|她)\s*/u, '');
  return WISH_RE.test(t) || /^(?:(?:现在|最近|今年|明年|以后|将来)\s*)?(?:想|想要|好想|很想|打算|考虑|琢磨着?|计划着?)[^，。；;]{0,6}?(?:换|买|入手|去|学|试|创业|跳槽|转行|搬|装修|养|报|租|卖)/u.test(t);
}
// 审计 F12：省掉主语的打算（「明年想换个房子」「最近想减肥」）也是在说他自己 → 待确认，不因没写「我」就丢掉。
const SUBJECTLESS_WISH_RE = /^(?:(?:现在|最近|今年|明年|后年|以后|将来|过两年|下个?月|年底|年后)\s*)?(?:也|还|真|好|一直|有点|挺)?(?:想|想要|好想|很想|打算|准备|考虑|琢磨着?)(?:换|买|入手|学|养|租|卖|装修|搬|转行|跳槽|创业|减肥|健身|戒烟|戒酒|考研|考证|考公|出国|留学|结婚|要孩子|存钱|攒钱|辞职)/u;
// 审计 F12（用户决定：按 candidate 保留）：「以后都用PDF」「以后回复简短点」是长期偏好，进待确认、不直写；
// 带提醒/钟点/周期的（「以后每天8点提醒我」）是例程，不在此列。
// 带时间跨度的（「明年想去日本玩」「今年打算学吉他」）动词放宽到 去/学/试试/做/开。
const SUBJECTLESS_PLAN_RE = /^(?:现在|最近|今年|明年|后年|以后|将来|过两年|下个?月|年底|年后)\s*(?:也|还|真|好|一直|有点|挺)?(?:想|想要|好想|很想|打算|准备|考虑|琢磨着?)(?:去|学|试试|做|开|报)/u;
const LONG_TERM_PREF_RE = /^(?:以后|今后|往后|之后|从现在起|从今以后|从今天起|每次)(?:都|就|一律|统一|也|请|你)?(?:给我)?(?:用|回复|回答|说话?|写|做成|发|出|别|不要|少|多|简短|简洁|详细|尽量|直接|叫我)/u;
const SCHEDULE_WORD_RE = /提醒|叫醒|喊我|每天|每周|每月|[0-9０-９一二三四五六七八九十]\s*[点时]/u;
const DELEGATION_RE = /(?:帮我|给我|替我|麻烦你?|请你?|你(?:帮|来|去|给)|能不能帮|可以帮|帮忙)/u;
// 一次性指令/口令碎片判定放在 memory/autoCommit.js（与 splitForCommit 同口径，避免循环依赖），这里重导出。
export { isOneOffDirective };

/**
 * 本轮记忆权限上限（turn-level ceiling）。默认 skip：
 *   - skip：本轮不抽取、不直写、不进待确认（问候/应答、一次性口令、纯请求/提问且没说自己的事、明说别记）；
 *   - candidate：可以抽，但只能进待确认（愿望/打算、提问里带了自己的事、拿不准的自述）；
 *   - profile：可以抽，逐条通过 autoCommitEligible 的可直写（明说「记住」、稳定的自述）。
 */
export function memoryActionOf(text) {
  const s = clean(text);
  if (!s) return { action: 'skip', reason: 'empty' };
  if (noRecordTurn(s)) return { action: 'skip', reason: 'user_said_do_not_record' };
  if (isExplicitRemember(s)) return { action: 'profile', reason: 'explicit_remember' };
  if (isGreetingOrAck(s)) return { action: 'skip', reason: 'greeting_or_ack' };
  if (isOneOffDirective(s)) return { action: 'skip', reason: 'one_off_directive' };
  if (LONG_TERM_PREF_RE.test(s) && !SCHEDULE_WORD_RE.test(s) && !isQuestionLike(s)) return { action: 'candidate', reason: 'long_term_preference' };
  if ((SUBJECTLESS_WISH_RE.test(s) || SUBJECTLESS_PLAN_RE.test(s)) && !DELEGATION_RE.test(s) && !isQuestionLike(s)) return { action: 'candidate', reason: 'wish_or_plan' };
  const selfText = s.replace(REQUEST_SHELL_RE, '');
  if (!SELF_MENTION_RE.test(selfText)) return { action: 'skip', reason: 'not_about_user' };
  const question = isQuestionLike(s);
  const wish = WISH_RE.test(s);
  if (STABLE_SELF_RE.test(selfText) && !question && !wish) return { action: 'profile', reason: 'stable_self_statement' };
  return { action: 'candidate', reason: wish ? 'wish_or_plan' : question ? 'question_with_self_info' : 'uncertain_self_statement' };
}

// —— 交付物信号 ——
// 明确要一份「东西」：产出动词 + 交付物名词（不收「安排/行程」这类也可以只是问一句的词）。
const DELIVER_NOUN = '(?:报告|周报|月报|日报|文档|材料|PPT|ppt|幻灯片|演示文稿|表格|Excel|excel|PDF|pdf|Word|word|docx|清单|方案|计划书|攻略|总结|纪要|简报|提案|大纲|页面|网页|可视化|时间线|看板|图表|长图|一页纸)';
// 审计 F9：宾语前置的交付请求（「今天的日报帮我写一下」「周报你帮我弄一下」「会议纪要整理一下」）。
const DELIVER_OBJECT_FIRST_RE = new RegExp(DELIVER_NOUN + '[^。！？!?\\n，,]{0,6}?(?:帮我|给我|替我|你帮我|你给我|你)?(?:写|做|出|整理|列|拟|起草|弄|整|汇总|画)(?:一下|下|一份|个|份|出来|好)?(?:吧|呗|啊|呀)?$', 'u');
const DELIVER_RE = new RegExp('(?:生成|做|写|出|整理|列|拟|起草|导出|转成|准备|弄|整|汇总|画|来|给我)[^。！？!?\\n，,]{0,8}' + DELIVER_NOUN + '|(?:做成|整理成|写成|列成|改成|换成|转成|导成|弄成)', 'u');
const OFFER_RE = /(?:要不要|需要|要我|我可以|我来|帮你)[^。！？!?\n]{0,16}(?:做|生成|整理|写|出|导出|列)[^。！？!?\n]{0,12}(?:文档|文件|PDF|pdf|PPT|ppt|表格|清单|报告|页面|材料|方案|攻略)/u;
const AFFIRM_RE = /^(?:好|好的|行|可以|要|嗯|对|做吧|生成吧|做|生成|来吧|来一份|整一份|出一份|那就做|那就生成|麻烦了|弄吧|就这么做)[吧啊呀的。！!～~]*$/u;
// 「出行/出门/出差」里的「出」不是产出动词（今天出行有什么安排 → 原 materialIntentOf 误判成要材料）。
const FALSE_OUT_VERB_RE = /出(?:行|门|差|发|去|来|现|国|游|远门)/gu;

function materialSignal(body, intent) {
  try { return materialIntentOf(body, intent); } catch { return null; }
}

// —— 上下文信号 ——
const SCHEDULE_RE = /安排|日程|行程|计划|待办|任务|要做|有什么事|忙不忙|空不空|有空/u;
const TRAVEL_RE = /出行|出门|出去|路上|通勤|开车|骑车|打车|走路/u;
const WEATHER_RE = /天气|下雨|下雪|气温|冷不冷|热不热|穿什么|带伞|降温|升温/u;
const DATE_RE = /今天|明天|后天|今晚|这周|本周|周末|几号|星期|礼拜/u;
const ADVICE_Q_RE = /(?:该不该|要不要|值不值|是不是|怎么样|好不好|行不行|合不合适|有什么建议|怎么办|怎么选)/u;
const SUGGEST_ASK_RE = /(?:有什么建议|给点建议|建议一下|推荐(?:一下|几个|点)?|下一步(?:该|做|怎么)|接下来(?:该|做|怎么)|还能做什么|有什么可以做|出出主意|给我点主意)/u;
// 短到看不出意思、又不是问候/应答/口令/问句的裸词（「车将」）：先确认，不猜、不拆、不生成。
const UNKNOWN_TERM_EXCLUDE_RE = /[我你您他她它咱俺啥谁哪几]|什么|怎么|为啥|多少/u;
const UNKNOWN_TERM_TAIL_RE = /[中了吗呢啊吧呀哦嘛哈]$/u;
const COMMON_PHRASE_RE = /(?:快乐|愉快|顺利|加油|辛苦|好梦|晚安|早安|午安|新年|生日|节日|平安|健康|发财|如意)/u;
function looksLikeBareTerm(compact) {
  if (!compact || !/^[\p{Script=Han}]+$/u.test(compact)) return false;
  const n = hanLen(compact);
  if (n < 1 || n > 4) return false;
  if (VERBISH_RE.test(compact) || UNKNOWN_TERM_EXCLUDE_RE.test(compact) || UNKNOWN_TERM_TAIL_RE.test(compact) || COMMON_PHRASE_RE.test(compact)) return false;
  return true;
}
// 「我刚写完一份报告 / 方案已经做好了」：完成动词 + 没有派活前缀（帮我/给我/你来…）= 在说做完了。
const COMPLETED_RE = /(?:刚|刚刚|已经|已|都)[^，。,！!]{0,4}(?:写|做|弄|搞|整理|改|交|发|出|赶)(?:完|好)|(?:写|做|弄|搞|整理|改|交|发|出|赶)(?:完|好)(?:了|啦)|搞定了|发出去了/u;
// 仍在对我说话（你…/发我/给我/再/重新）的不算「做完了」：「你写好了发我」是派活。
const STILL_ASKING_RE = /你|您|发我|给我|再|重新|继续|帮我|替我/u;
function safeDone(body) {
  if (STILL_ASKING_RE.test(body)) return false;
  try { if (doneStatement(body)) return true; } catch { /* 信号失败按没说做完处理 */ }
  return COMPLETED_RE.test(body);
}
const VERBISH_RE = /[是有在要想去来做看说听吃喝买换走跑写读学玩用给拿放开关睡起叫记查找帮把被让请能会该得了过着吗呢吧啊呀哦嗯好行对错没不]/u;

function contextNeeded({ body, mode, hasAttachment }) {
  const out = new Set();
  if (hasAttachment) out.add('attachment');
  if (mode === 'answer' || mode === 'chat') {
    if (SCHEDULE_RE.test(body) || TRAVEL_RE.test(body)) { out.add('schedule'); out.add('tasks'); out.add('date'); }
    if (WEATHER_RE.test(body) || TRAVEL_RE.test(body)) { out.add('weather'); out.add('date'); }
    if (DATE_RE.test(body)) out.add('date');
  }
  if (mode === 'memory') out.add('memory');
  return CONTEXT_KINDS.filter((k) => out.has(k));
}

function basePlan() {
  return {
    version: RESPONSE_PLAN_VERSION,
    mode: 'chat',
    needs_action: false,
    needs_clarification: false,
    blocking_question: null,
    context_needed: [],
    memory_action: 'skip',
    suggestion_action: 'skip',
    artifact_allowed: false,
    confidence: 'medium',
    reason: '',
    flags: {},
    signals: {},
  };
}

function firstBlockingGapQuestion(gapSignal) {
  if (!gapSignal || !gapSignal.triggered) return null;
  const rows = Array.isArray(gapSignal.gaps) ? gapSignal.gaps : [];
  for (const slot of BLOCKING_GAP_SLOTS) {
    const row = rows.find((r) => r && r.slot === slot);
    if (row && row.missing && typeof row.question === 'string' && row.question) return row.question;
  }
  // 没有缺件行、却有一句问题：那是「多个同类任务，你要接着哪一个」的选择题（gapDetect 的歧义分支），
  // 不问就会接错任务 → 也算阻塞问题（仍只一个）。
  const questions = Array.isArray(gapSignal.questions) ? gapSignal.questions : [];
  if (!rows.length && questions.length && typeof questions[0] === 'string' && questions[0]) return questions[0];
  return null;
}

/**
 * planResponse(input) → ResponsePlan
 * input:
 *   text            本轮用户原话（可带〔附件：…〕标记，会先剥掉）
 *   intent          routeIntent 结果（不给则现算；chat 层传入它已有的判定，避免两套口径）
 *   gapSignal       gapDetect 的信号 { triggered, gaps, questions, request }；request=本轮/当前任务的那句派活原话
 *   hasAttachment   本轮带附件
 *   repeatAttachment 本轮附件与本对话刚发过的完全一样、且没有新问题
 *   priorAssistantText 上一条助手回复（判断「好的/生成吧」是否在接一个交付提议、短答是否在回答它的提问）
 *   revisionContext 有可修订的上一版材料（「把第二段改成…」）
 */
export function planResponse(input = {}) {
  const plan = basePlan();
  const raw = typeof input.text === 'string' ? input.text : '';
  const body = clean(raw);
  const hasAttachment = !!input.hasAttachment || /〔附件：/u.test(raw);
  const intent = input.intent && typeof input.intent === 'object' ? input.intent : routeIntent(body);
  const prior = clean(input.priorAssistantText || '');
  const answeringPrior = !!prior && /[？?]\s*$|吗[。！!]?\s*$/u.test(prior);
  const mem = memoryActionOf(body);
  plan.memory_action = mem.action;
  plan.signals = {
    intent: intent ? { intent: intent.intent || null, decision: intent.decision || null, reasonCode: intent.reasonCode || null } : null,
    gaps: input.gapSignal ? { triggered: !!input.gapSignal.triggered, questions: (input.gapSignal.questions || []).length } : null,
    memory: mem.reason,
  };
  const set = (patch) => Object.assign(plan, patch);
  const finish = () => {
    plan.context_needed = contextNeeded({ body, mode: plan.mode, hasAttachment });
    if (SUGGEST_ASK_RE.test(body)) plan.suggestion_action = 'consider';
    // 重复附件：这一轮什么都不记。未知词不在这里强制（记不记仍由 memoryActionOf 按内容判；裸名词本身多半就是 skip）。
    if (plan.flags.repeatAttachment) plan.memory_action = 'skip';
    return plan;
  };
  if (!body && !hasAttachment) return finish(set({ reason: 'empty', confidence: 'low' }));

  // ① 确定性动作链（提醒 / 任务 / 日程 / 例程 / 例程改期 / 过去时 / 缺日期反问 / 显式禁忌）：原样执行，不在这里改。
  if (intent && intent.ok !== false) {
    const deterministic = ['task', 'event', 'routine', 'routine_update'].includes(intent.intent)
      || intent.reasonCode === 'ak7-past-time' || intent.reasonCode === 'ak7-ask-date';
    if (deterministic) {
      const askDate = intent.reasonCode === 'ak7-ask-date';
      return finish(set({
        mode: 'action', needs_action: !askDate && intent.reasonCode !== 'ak7-past-time',
        needs_clarification: askDate, blocking_question: askDate && Array.isArray(intent.asks) && intent.asks[0] ? String(intent.asks[0]) : null,
        confidence: 'high', reason: 'deterministic_action:' + (intent.reasonCode || intent.intent),
      }));
    }
    if (intent.intent === 'memory' && intent.memoryKind === 'taboo') {
      return finish(set({ mode: 'memory', needs_action: true, memory_action: 'profile', confidence: 'high', reason: 'explicit_taboo' }));
    }
    if (intent.decision === 'ask' && Array.isArray(intent.asks) && intent.asks.length) {
      return finish(set({ mode: 'chat', needs_clarification: true, blocking_question: String(intent.asks[0]), confidence: 'low', reason: 'router_ambiguous:' + (intent.reasonCode || '') }));
    }
  }

  // ①b S2 分类补齐（docs/erzong/S2-判断收敛-影子普查.md）：改时间 / 取消已有的事是「办」，不是交付物也不是闲聊。
  // 判定沿用路由层同一个 changeStatement（不另立句式规则）；改的对象是材料（提案/周报…）或在修订上一版材料时仍归交付。
  const changeMaterial = materialIntentOf(body);
  if (!(input.revisionContext && isMaterialRevisionText(body)) && !(changeMaterial && changeMaterial.material) && changeStatement(body)) {
    return finish(set({ mode: 'action', needs_action: true, confidence: 'medium', reason: 'change_existing' }));
  }

  // ② 交付：明确要一份东西（文档路由 / 产出动词+交付物 / 修订上一版 / 接住刚才的交付提议）。
  const question = isQuestionLike(body);
  const docRouted = !!(intent && intent.ok !== false && intent.intent === 'document');
  // 「周报不用写 / 报告别做了」：明说不要，不是交付请求。
  const declined = /(?:不用|不要|别|不必|甭|免了|没必要)[^，。！!？?]{0,4}(?:写|做|出|整理|生成|弄|列)|(?:写|做|出|整理|生成|弄|列)[^，。！!？?]{0,2}(?:不用|不要)了?/u.test(body);
  const explicitDeliver = !declined && (DELIVER_RE.test(body) || DELIVER_OBJECT_FIRST_RE.test(body));
  const revision = !!input.revisionContext && isMaterialRevisionText(body);
  // 「周报做好了 / 方案我自己写好了 / 我刚写完一份报告」是在说做完了，不是要一份东西：不进交付（审计 F3）。
  const doneSaid = !question && safeDone(body);
  const acceptOffer = !!prior && OFFER_RE.test(prior) && AFFIRM_RE.test(body);
  let material = null;
  if (!docRouted && !explicitDeliver) {
    // 原 materialIntentOf 只做信号；问句（「今天出行有什么安排」）没有明确产出说法就不算要文档。
    const m = question ? null : materialSignal(body.replace(FALSE_OUT_VERB_RE, ' '), intent);
    material = m && m.material ? m : null;
  }
  if (!doneSaid && !declined && (docRouted || explicitDeliver || revision || acceptOffer || material)) {
    return finish(set({
      mode: 'deliver', needs_action: true, artifact_allowed: true, confidence: docRouted || explicitDeliver || revision ? 'high' : 'medium',
      reason: docRouted ? 'document_route' : explicitDeliver ? 'explicit_deliverable' : revision ? 'revise_prior_material' : acceptOffer ? 'accept_offer' : 'material_request',
    }));
  }

  // ②b S2 第 3 步：接着助手上一句说的（应了「要不要我帮你设个提醒？」、答了「提醒你什么事？」、更正刚建的那条）→ 这是在办事。
  // 判定与写工具越界闸共用 chat/writeConsent.js（同一口径，只判一次）。
  const writeCtx = !question && prior ? writeContextOf(raw, input.priorAssistantText || '') : null;
  if (writeCtx) return finish(set({ mode: 'action', needs_action: true, confidence: 'medium', reason: writeCtx }));

  // ③ 重复附件：刚看过，没有新信息。
  if (input.repeatAttachment) {
    return finish(set({ mode: 'answer', confidence: 'high', reason: 'repeat_attachment', flags: { repeatAttachment: true } }));
  }

  // ④ 记忆 / 偏好 / 愿望：自然接话，不派活、不弹问卷。
  const wish = WISH_RE.test(body) && !DELEGATION_RE.test(body);
  if (intent && intent.intent === 'memory') {
    return finish(set({ mode: 'memory', confidence: 'high', reason: wish ? 'preference_with_wish' : 'self_statement', flags: wish ? { wish: true } : {} }));
  }
  if (wish) return finish(set({ mode: 'chat', confidence: 'high', reason: 'wish_not_task', flags: { wish: true } }));

  // ⑤ 派活（项目/决策委托，gapDetect 有信号）：最多 1 个阻塞问题，只问「不问会做错」的槽。
  const gap = input.gapSignal && input.gapSignal.triggered ? input.gapSignal : null;
  if (gap) {
    const req = clean(gap.request || body);
    const selfTalk = WISH_RE.test(req) && !DELEGATION_RE.test(req);
    const advice = isQuestionLike(req) && ADVICE_Q_RE.test(req);
    const reflection = /^(?:我|我们)(?:该|得|应该|是不是该)/u.test(req) && !DELEGATION_RE.test(req);
    if (!selfTalk && !advice && !reflection) {
      const q = firstBlockingGapQuestion(gap);
      return finish(set({ mode: 'action', needs_action: true, needs_clarification: !!q, blocking_question: q, confidence: 'medium', reason: q ? 'delegation_missing_blocking_info' : 'delegation' }));
    }
    return finish(set({ mode: advice ? 'answer' : 'chat', confidence: 'medium', reason: advice ? 'advice_question_not_task' : 'self_talk_not_task' }));
  }

  // ⑥ 问候 / 应答 / 一次性口令 / 回答上一句提问的短话：轻接一句。
  if (isGreetingOrAck(body) || isOneOffDirective(body) || (answeringPrior && hanLen(body) <= 12)) {
    return finish(set({ mode: 'chat', confidence: 'high', reason: answeringPrior ? 'short_answer_to_prior_question' : 'greeting_or_directive' }));
  }

  // ⑦ 看不懂的裸词：先确认一次（不猜、不拆、不执行、不生成）。
  // 只认「≤4 个汉字的裸名词」：带人称（我打算辞职）、疑问词（啥意思）、状态/语气尾（加班中、失眠了）、祝福语（周末愉快）都不算（审计 F1）。
  const compact = body.replace(/[\s，,。.！!？?～~…、]/gu, '');
  if (!hasAttachment && looksLikeBareTerm(compact)) {
    return finish(set({ mode: 'chat', needs_clarification: true, blocking_question: '你说的「' + compact + '」是指什么？', confidence: 'low', reason: 'unknown_term', flags: { unknownTerm: compact } }));
  }

  // ⑧ 问句 → 回答；其余 → 聊天。
  if (question) return finish(set({ mode: 'answer', confidence: 'high', reason: 'question' }));
  return finish(set({ mode: 'chat', confidence: 'medium', reason: 'chat_default' }));
}

/** 结构校验：字段齐全、枚举合法、blocking_question 最多 1 个且只在需要澄清时出现。返回错误列表（空=合格）。 */
export function validateResponsePlan(plan) {
  const errors = [];
  if (!plan || typeof plan !== 'object') return ['not_object'];
  if (plan.version !== RESPONSE_PLAN_VERSION) errors.push('version');
  if (!PLAN_MODES.includes(plan.mode)) errors.push('mode');
  for (const k of ['needs_action', 'needs_clarification', 'artifact_allowed']) if (typeof plan[k] !== 'boolean') errors.push(k);
  if (!MEMORY_ACTIONS.includes(plan.memory_action)) errors.push('memory_action');
  if (!SUGGESTION_ACTIONS.includes(plan.suggestion_action)) errors.push('suggestion_action');
  if (!CONFIDENCE.includes(plan.confidence)) errors.push('confidence');
  if (typeof plan.reason !== 'string' || !plan.reason) errors.push('reason');
  if (!Array.isArray(plan.context_needed) || plan.context_needed.some((k) => !CONTEXT_KINDS.includes(k))) errors.push('context_needed');
  if (plan.blocking_question !== null && (typeof plan.blocking_question !== 'string' || !plan.blocking_question.trim() || /\n/u.test(plan.blocking_question))) errors.push('blocking_question');
  if (plan.blocking_question && !plan.needs_clarification) errors.push('blocking_question_without_clarification');
  if (plan.needs_clarification && !plan.blocking_question) errors.push('clarification_without_question');
  if (plan.artifact_allowed && plan.mode !== 'deliver') errors.push('artifact_outside_deliver');
  return errors;
}

/**
 * 主控给模型的本轮回应要求（只有 plan 决定的内容；规则层不再直接往用户 prompt 塞问卷/文档要求）。
 * 返回空串 = 没有额外要求（与旧行为一致）。
 */
export function planGuidance(plan) {
  if (!plan || typeof plan !== 'object') return '';
  const lines = [];
  const f = plan.flags || {};
  if (f.unknownTerm) {
    lines.push('他这句只有「' + f.unknownTerm + '」：你认识这个词（常用词、品牌、概念）就正常自然接话，不要反问；只有确实不认识、猜了可能会错时，才只问一句「' + plan.blocking_question + '」，不要猜它是什么、不要拆字解释、不要执行、不要列清单或生成任何材料。');
  } else if (f.repeatAttachment) {
    lines.push('这份附件和他刚发过的完全一样，也没有新问题：简短说一句刚看过、内容没有变化，问他这次想看哪一点；不要把之前的解释、免责声明再说一遍。');
  } else if (plan.mode === 'memory' || f.wish) {
    lines.push('他在说自己的想法/偏好，不是派活：像朋友一样自然接话（可以聊聊他喜欢的点），不要端出任务问卷（验收标准、负责人、受众这类追问），不要替他做计划、列清单或生成文档。');
  } else if (plan.mode === 'answer' && (plan.context_needed || []).includes('schedule')) {
    lines.push('这是一句简单的询问：先看上面真实的任务/日程；没有就照实说今天没有固定安排，再结合今天的日期' + ((plan.context_needed || []).includes('weather') ? '和天气（本轮有天气工具就查，以结果为准；没有工具或查不到就不提天气，绝不编）' : '') + '给一两句有用的提醒；不要只把问题丢回给他，不要生成文档；他真要排行程时，才问一个最关键的信息。');
  } else if (plan.mode === 'deliver') {
    // 审计 F15：未知词 + 交付（「帮我做个车将的PPT」）要靠词库才判得了，代码层不拦，只给模型一句引导。
    lines.push('要做的东西里如果有你确实不认识、猜错就会做错的词（项目代号、内部叫法、生僻缩写），先只问这一个词是什么，不要猜着生成；认识就直接做。');
  } else if (plan.mode === 'chat' && plan.reason === 'short_answer_to_prior_question') {
    lines.push('他这句是在回答你上一句的提问：按他的回答接着做/接着聊，不要把这句话当成新的请求或长期偏好。');
  }
  if (plan.suggestion_action === 'skip' && plan.mode !== 'action' && lines.length) {
    lines.push('结尾不要附「下一步清单/建议列表/要不要我帮你…」，除非他问。');
  }
  return lines.length ? '【本轮回应】' + lines.join('') : '';
}
