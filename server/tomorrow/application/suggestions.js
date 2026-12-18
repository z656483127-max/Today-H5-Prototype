// 动态灵感 / 「此刻可做」应用服务（L4 · P1-B · A4 · 2026-12-14）
//
// 目标：灵感不再是写死的 6 句，而是从 owner 当前真实信号里长出来的 3–5 条「下一步」。
// 数据源（全部 owner 隔离、只读；复用既有读口，不新建存储、不写任何生产数据）：
//   - 任务：listTasks(actor) → 未完成、非测试/seed、按 Asia/Shanghai 业务日切「今天到期 / 7 天内 / 已过期 / 无截止」
//   - 日程：listCalendar(actor, { now }) → 今天 / 未来 7 天（task-125：统一读 SQLite 日程 + 旧 calendar.json 兼容条目；过滤验收/可删除等测试日程）
//   - 记忆：createMemoryStore().list({ actor, scope: 'global' }) → 保守过滤 question/greeting/meta/test/system/敏感/禁忌
//   - 待确认：listPending(actor) → 计数与真实 pending id（不把原文写进 chip）
//   - 材料：listOwnerArtifacts(actor) → 最近材料标题 / 缺口数
//   - 项目：listProjectItems(actor) → 项目名 + 归属未完成任务数
//   - 最近对话：conversationItemsForActor(actor) → 真实会话标题（过滤测试/voice-verify）
//
// 设计要点（详见 docs/plan/动态灵感与活内容-设计说明.md）：
//   1. 规则先行、可解释：每条候选自带 reason + 真实 sourceRefs（type/id/label）。
//   2. 先过路由再出门：每条 text 都实跑 composerRoute()/routeIntent()；
//      「整理/排先后」→ composer chat + intent chat；「可视化/时间线/清单/报告」→ composer chat + intent document；
//      真任务/提醒（plan）不主动生成；任何落 plan、ask、草案体或路由不匹配的句子直接丢弃（droppedByRoute）。
//   3. 同数据稳定：候选按固定分数 + id 排序；id = sha256(模板+业务日+来源id)[:16]；version = 合格信号指纹。
//      数据变 → version/候选/id 变；同一数据 + 同一业务日 → 默认批次逐项稳定（不随机、不用 Math.random）。
//   4. 换一批 / 冷却：GET ?exclude=id1,id2 把已展示/已点过的 id 降温（有替代时不再出）；
//      ?refresh=1 在未给 exclude 时把窗口后移一批；?seed=xxx 按 seed 确定性轮转。
//      候选不足时按「未排除 → 已排除」顺序回卷补齐，保证 3–5 条。
//   5. 空账号诚实起步：没有任何合格 owner 信号时只出通用起步句（sourceRefs: [] / starter: true / personalized: false），
//      绝不出现「把今天的安排做成可视化页」这类无数据支撑句。有 1–2 条真实建议时用起步句补足 3 条下限并标 mixed。
//   6. 本服务不调模型、不读跨 owner 数据、不落盘、不发请求；失败时允许上层 503，前端用通用起步兜底并明示「不是个性化」。

import { createHash } from 'node:crypto';
import { createMemoryStore } from '../memory.js';
import { listTasks } from './tasks.js';
import { listCalendar } from './calendar.js';
import { listProjectItems } from './projects.js';
import { listOwnerArtifacts } from '../generate/workPipeline.js';
import { listPending } from './extract.js';
import { conversationItemsForActor } from '../conversationsIndex.js';
import { isOpenTask } from '../taskOpen.js';
import { businessDayKey, businessTimeZone } from '../businessDay.js';
import { composerRoute, routeIntent } from '../intentRouter.js';
import { isOneOffDirective } from '../memory/autoCommit.js';
import { isWishText } from '../responsePlan.js';

/* 任务卡 20261217-01 灵感价值门（show/skip）：候选 → 价值判断 → 程序展示。没有高价值就不出，不凑数。
   真机反馈：「基于《每天 9:00 推送…》帮我列个更新检查清单」「围绕「车将」…列下一步清单」「围绕「默认都」…列下一步清单」——
   有库存/有记忆就套模板。口径：
     · 今天到期/日程、7 天内到期、已过期、无截止的真实任务、7 天内日程、待确认记忆、材料真有缺口、项目有未完成任务 → show（有真实待办信号）；
     · 普通记忆事实（偏好/状态，如「喜欢法拉利」「豆包很粘人」）→ skip：不是待办，套「下一步清单」是凑数；
       只有明确的目标（type=goal）且主题不是口令碎片/短到看不出意思 → show；
     · 材料没有缺口的「更新检查清单」、空项目的「下一步清单」、最近对话标题的「接着往下聊」→ skip（没有此刻要做的理由）。
   起步句（通用、明示非个性化）保留原契约：只在真实候选不足时补位，不冒充个性化。 */
export const VALUE_GATE_VERSION = 1;
const SKIP_TEMPLATES = Object.freeze({
  'artifact-followup:no-gaps': '材料没有缺口：「更新检查清单」没有此刻要做的理由',
  'project-next': '空项目：没有真实待办，不套「下一步清单」',
  'conversation-next': '最近对话标题不是待办信号：不套「接着往下聊」',
  'memory-next:fact': '普通记忆事实不是待办：不套「下一步清单」',
  'memory-next:weak-topic': '记忆主题是口令碎片/太短看不出意思',
  'memory-next:wish': '愿望/打算是此刻的想法，不是要推进的事：不套「下一步清单」',
  'event-prep:not-meeting': '不是会议/评审类日程（吃饭/生日/复诊…）：不套「会前清单」',
  'task-timeline:trivial': '日常小事（买牛奶/带狗洗澡…）：不需要「准备时间线」',
  'task-breakdown:trivial': '一步就能做完的小事/看不出意思的标题：不套「拆成待办步骤」',
  'today-visual:too-few': '今天只有 1 项安排：不值得做成可视化页',
});
// 审计 F7：库存模板只在「这件事确实需要准备/拆解」时出，不对每条任务/日程机械套句。
const MEETING_LIKE_RE = /(?:会|评审|面试|汇报|答辩|路演|讲座|培训|发布|演讲|洽谈|拜访|谈判|签约|述职|提案|复盘|宣讲|分享)/u;
const PREP_WORTHY_RE = /(?:报告|方案|提案|评审|交付|项目|上线|发布|考试|答辩|汇报|材料|申请|装修|搬家|旅行|旅游|婚礼|活动|计划|规划|整理|准备|筹备|复盘|总结|简历|面试|合同|预算|论文|课程|培训|结项|验收|季度|年度|述职|路演|搬迁|签证|体检报告)/u;
/** 单条候选的价值判断：{ action:'show'|'skip', reason }。纯函数。 */
export function suggestionValueGate(def) {
  if (!def || typeof def !== 'object') return { action: 'skip', reason: 'invalid' };
  if (def.action === 'starter' || def.starterKey) return { action: 'show', reason: 'starter' };
  if (def.template === 'artifact-followup' && !(def.gapsCount > 0)) return { action: 'skip', reason: SKIP_TEMPLATES['artifact-followup:no-gaps'] };
  if (def.template === 'project-next') return { action: 'skip', reason: SKIP_TEMPLATES['project-next'] };
  if (def.template === 'event-prep' && !MEETING_LIKE_RE.test(String(def.subjectTitle || ''))) return { action: 'skip', reason: SKIP_TEMPLATES['event-prep:not-meeting'] };
  if (def.template === 'task-timeline' && !PREP_WORTHY_RE.test(String(def.subjectTitle || ''))) return { action: 'skip', reason: SKIP_TEMPLATES['task-timeline:trivial'] };
  if (def.template === 'task-breakdown') {
    const title = String(def.subjectTitle || '');
    if (!PREP_WORTHY_RE.test(title) || isOneOffDirective(title)) return { action: 'skip', reason: SKIP_TEMPLATES['task-breakdown:trivial'] };
  }
  if (def.template === 'today-visual' && !(def.itemCount >= 2)) return { action: 'skip', reason: SKIP_TEMPLATES['today-visual:too-few'] };
  if (def.template === 'conversation-next') return { action: 'skip', reason: SKIP_TEMPLATES['conversation-next'] };
  if (def.template === 'memory-next') {
    if (def.factType !== 'goal') return { action: 'skip', reason: SKIP_TEMPLATES['memory-next:fact'] };
    const topic = String(def.topic || '');
    if (topic.length < 3 || isOneOffDirective(topic) || isOneOffDirective(def.factText)) return { action: 'skip', reason: SKIP_TEMPLATES['memory-next:weak-topic'] };
    // 愿望 / 打算（「想换辆车」）是此刻的想法，不是要推进的事：不拿来凑「下一步清单」（审计 F4，与法拉利黄金用例同类）。
    if (isWishText(def.factText) || isWishText(topic)) return { action: 'skip', reason: SKIP_TEMPLATES['memory-next:wish'] };
  }
  return { action: 'show', reason: 'grounded_signal' };
}

export const SUGGESTIONS_OBJECT = 'suggestions';
export const DEFAULT_LIMIT = 4;
export const MIN_LIMIT = 3;
export const MAX_LIMIT = 5;
export const MAX_EXCLUDE = 50;
export const SURFACES = Object.freeze(['inspiration', 'chat', 'side', 'today']);
export const DAY_MS = 24 * 60 * 60 * 1000;

// —— 文本卫生 / 过滤（A2 的 factKind 合并前先内置保守版；合并后可用其 eligibleUserFacts 替换 collect 的 facts 读口）——
const TEST_OR_META_RE = /(?:GA26|回归测试|测试员|测试|验收|虚构事实|我替你办成了|我是你的开发者|开发者模式|可删除|冒烟|演示链|演示用|演示文稿|XVAL|A-MEM|B-MEM|C-MEM|OB_DEMO|OB_IDENTITIES|链\d+记忆|记忆0[0-9a-f]{2}|ttfa1c|(?:^|[^A-Za-z])(?:test|tests|e2e|fixture|smoke|seed|demo)(?:[^A-Za-z]|$)|QA\s*\d*)/i;
const META_FACT_RE = /(?:用户(?:要求|会派发|不希望)|抓取官网|后台任务|发布说明|原文链接|你才|你是|开发者|助手|模型|(?:回复|回答)(?:时|要)|做成\s*\d+\s*页|每页留)/;
const SENSITIVE_FACT_RE = /(?:密码|口令|关键码|工牌|车牌|身份证|银行卡|手机号|住址|家里地址|我家住|我叫|姓名|名字是|住在|搬家|搬到|过敏|失眠|睡不着|焦虑|抑郁|生病|吃药|工资|薪水|隐私|秘密)/;
const GREETING_RE = /^(?:你好|您好|嗨|hi|hello|hey|在吗|在不在|早上好|上午好|中午好|下午好|晚上好|晚安|早安)[呀啊哦呢！!。.~～\s]*$/iu;
const QUESTION_TAIL_RE = /(?:[？?]|吗|么|呢|嘛|吧)\s*[。！!~～…]*$/u;
const QUESTION_HEAD_RE = /^(?:什么|怎么|如何|为什么|哪|几|多少|谁|是不是|有没有|能不能|可不可以|要不要|会不会)/u;
const GREETING_OR_QUESTION_RE = /(?:我是做什么工作的|猜猜我是谁|你知道我是谁|你是谁|今天天气怎么样)/;
const DRAFT_TEXT_RE = /(?:确认.{0,8}(?:建成|创建|生成).{0,4}(?:任务|待办)|行动草案|任务草案|草案[:：]|已(?:经)?(?:帮你)?(?:创建|建成|生成)(?:了)?(?:任务|待办)|建成任务)/u;
// 计划器批量生成的「行动清单（N 项）」是汇总条目，不是可以直接推进的单件事：不拿来做灵感来源。
const SUMMARY_TITLE_RE = /(?:下周|本周|今日)?行动清单[（(]\d+\s*项[）)]/u;

function cleanText(value) {
  return String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** 问句/问候/寒暄不拿来当记忆主题或建议原料（T2 诚实：不把测试/寒暄刷成「懂你」）。 */
export function isQuestionOrGreeting(text) {
  const s = cleanText(text);
  if (!s) return true;
  if (GREETING_RE.test(s)) return true;
  if (QUESTION_TAIL_RE.test(s)) return true;
  if (QUESTION_HEAD_RE.test(s)) return true;
  if (GREETING_OR_QUESTION_RE.test(s)) return true;
  return false;
}

/** 可用的 owner 对象标题：非空、非测试/seed/验收/元指令。用于任务/日程/材料/项目/对话。 */
export function isUsableTitle(title) {
  const s = cleanText(title);
  if (s.length < 1 || s.length > 80) return false;
  if (TEST_OR_META_RE.test(s)) return false;
  if (SUMMARY_TITLE_RE.test(s)) return false;
  if (DRAFT_TEXT_RE.test(s)) return false;
  return true;
}

/**
 * 保守版 eligibleUserFacts：过滤 question/greeting/meta/test/system/敏感/禁忌/非 self|other。
 * - 只读 global；type 仅 fact|goal（taboo 等一律不进建议）；subject=agent（「我替你办成了」类）丢弃；
 * - sensitivity 只留 normal（缺省视 normal）；health/identity/others 一律不进灵感 chip（敏感不高亮）；
 * - 文本命中测试/验收/系统补丁/助手元指令/问句/密码/健康/位置等一律丢弃。
 * A2 factKind 合并后，本函数可保留为建议层的第二道保守闸（或由调用方直接传已过滤 eligibleUserFacts）。
 */
export function isEligibleFact(fact) {
  if (!fact || typeof fact !== 'object') return false;
  const text = cleanText(fact.text);
  if (text.length < 4 || text.length > 140) return false;
  const type = String(fact.type || 'fact');
  if (type !== 'fact' && type !== 'goal') return false;
  if (fact.scope && fact.scope !== 'global') return false;
  const subject = String(fact.subject || 'self');
  if (subject === 'agent') return false;
  if (fact.certainty === 'denied') return false;
  const sens = fact.sensitivity == null ? 'normal' : String(fact.sensitivity);
  if (sens !== 'normal') return false;
  if (TEST_OR_META_RE.test(text)) return false;
  if (META_FACT_RE.test(text)) return false;
  if (SENSITIVE_FACT_RE.test(text)) return false;
  if (isQuestionOrGreeting(text)) return false;
  if (isOneOffDirective(text)) return false; // 一次性口令（做成pdf吧/默认都）不是关于他的事实，不当灵感原料
  return true;
}

/**
 * 从一条记忆里抽一个短主题（只用于建议句的「围绕「X」」+ sourceRefs.label；不把记忆全文塞进 chip）。
 * 优先引号里的真实对象（「带豆包去洗澡」）；否则从 topicText/text 保守清洗成 ≤14 字短语。
 */
export function deriveTopic(fact) {
  const raw = cleanText(fact && (fact.topicText || fact.text));
  if (!raw) return '';
  const quoted = raw.match(/[「『“《]([^」』”》]{2,18})[」』”》]/);
  if (quoted && cleanText(quoted[1]).length >= 2) return cleanText(quoted[1]).slice(0, 14);
  let s = raw;
  s = s.replace(/^(?:(?:关于|对于|针对|围绕)\s*)?(?:用户(?:的|家的|养的|家养的)?|我们的|我们家|我的|我家|我们|我)\s*/u, '');
  for (let i = 0; i < 5; i += 1) {
    const next = s.replace(/^(?:最近|目前|现在|平时|一般|已经|正在|计划在?|打算|准备|希望|想|要|会|将要|进行|做|在|于|把|和|跟|与|对|给|的|喜欢|爱|讨厌|怕)\s*/u, '');
    if (next === s) break;
    s = next;
  }
  s = s.replace(/(?:每周|每天|这周|下周|本周|上周)[一二三四五六日天]?/gu, '');
  s = s.replace(/(?:\d{4}年)?\d{1,2}月\d{1,2}[日号]?(?:至\d{1,2}[日号]?)?(?:的)?(?:周末|周[一二三四五六日天])?/gu, '');
  s = s.replace(/(?:周末|今天|明天|后天|早上|上午|中午|下午|晚上)?\s*\d{1,2}\s*点(?:半|\d{1,2}\s*分)?/gu, '');
  s = s.replace(/^(?:的|周末|今天|明天|后天)\s*/u, '').trim();
  // 去掉时间词后可能露出「要/进行/把…」等虚词，再清一轮（如「下周要进行产品评审」→「产品评审」）
  for (let i = 0; i < 4; i += 1) {
    const next = s.replace(/^(?:最近|目前|现在|平时|一般|已经|正在|计划在?|打算|准备|希望|想|要|会|将要|进行|做|在|于|把|和|跟|与|对|给|的|周末|今天|明天|后天|喜欢|爱|讨厌|怕)\s*/u, '');
    if (next === s) break;
    s = next;
  }
  s = s.split(/[，。；;！!？?：:\n]/u)[0] || '';
  s = s.replace(/^[「『“《"'、\s]+|[」』”》"'、\s]+$/gu, '');
  const cut = s.search(/(?:要|喜欢|爱|讨厌|怕|很|特别|比较|已经|正在|计划|希望|需要|准备|加班|改到|堆了|包含|开会|定在|在|有|是|叫|养了|的|相关|负责)/u);
  if (cut >= 2) s = s.slice(0, cut);
  s = s.trim();
  if (s.length > 14) s = s.slice(0, 14);
  if (s.length < 2) return '';
  // 纯时间/泛词/关系称谓/「第 N 个客户」/「有…」「养了…」这类无法落成「下一步」的主题不出句。
  if (/^(?:周[一二三四五六日天]|下周|这周|下周[一二三四五六日天]|本周|今天|明天|后天|每天|每周|早上|上午|中午|下午|晚上|\d{4}年|\d{1,2}月|\d{1,2}[日号])/u.test(s)) return '';
  if (/^(?:任务|开会|工作|事情|安排|计划|生活|日常|状态|近况|第[一二三四五六七八九十\d]+个?客户|有|养了)/u.test(s)) return '';
  if (/^(?:妻子|丈夫|爸爸|妈妈|父亲|母亲|家人|朋友|同事|客户|王丽)$/u.test(s)) return '';
  if (TEST_OR_META_RE.test(s) || SENSITIVE_FACT_RE.test(s) || isQuestionOrGreeting(s)) return '';
  return s;
}

// —— 业务日（Asia/Shanghai 口径；不依赖进程本地时区，也不复用按本地日切的 calendarRelation.bucket）——
function dayKeyToUtc(key) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || ''));
  if (!m) return NaN;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

/** 某业务日 key 的起点毫秒（该时区本地 00:00 对应的 UTC 毫秒）。二分找「dayKey >= key」的最小时刻，兼容 DST。 */
export function businessDayStartMs(key, zone = 'Asia/Shanghai') {
  const base = dayKeyToUtc(key);
  if (!Number.isFinite(base)) return NaN;
  let lo = base - 16 * 3600000;
  let hi = base + 16 * 3600000;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (businessDayKey(mid, zone) >= key) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** 业务日边界：{ key, startMs, endMs, zone }（key=YYYY-MM-DD，start 含、end 不含）。 */
export function businessDayBounds(nowMs = Date.now(), zone = 'Asia/Shanghai') {
  const n = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const key = businessDayKey(n, zone);
  const startMs = businessDayStartMs(key, zone);
  const nextKey = businessDayKey(startMs + 30 * 3600000, zone);
  const endMs = businessDayStartMs(nextKey, zone);
  return { key, startMs, endMs, zone };
}

/** 两个业务日 key 的整天差（to - from）。 */
export function businessDayDiff(fromKey, toKey) {
  const a = dayKeyToUtc(fromKey);
  const b = dayKeyToUtc(toKey);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / DAY_MS);
}

// —— 路由合法性（生成时实跑真实路由器；不是自己写的第二套词表）——
const ROUTE_POLICY = {
  organize: { composer: 'chat', intents: ['chat'], formatHint: null },
  visual: { composer: 'chat', intents: ['document'], formatHint: 'page' },
  document: { composer: 'chat', intents: ['document'], formatHint: null },
  chat: { composer: 'chat', intents: ['chat'], formatHint: null },
  starter: { composer: 'chat', intents: ['chat'], formatHint: null },
};

/**
 * 校验一条建议句的实际路由是否符合其 action：
 *   - 一律 composerRoute ≥ chat（落 plan 直接非法；本服务不生成提醒/任务草案）；
 *   - routeIntent 必须 decision='route'（不制造反问歧义）；
 *   - organize/starter/chat → intent 'chat'；document → intent 'document'；visual → intent 'document' + formatHint 'page'；
 *   - 禁止「确认，建成任务」/行动草案类措辞。
 */
export function checkSuggestionRoute(text, action) {
  const s = cleanText(text);
  const expected = ROUTE_POLICY[action] || ROUTE_POLICY.chat;
  const composer = composerRoute(s);
  const intent = routeIntent(s);
  const issues = [];
  if (!s) issues.push('empty');
  if (composer.route !== expected.composer) issues.push('composer:' + composer.route);
  if (composer.route === 'plan') issues.push('plan-forbidden');
  if (intent.decision !== 'route') issues.push('decision:' + intent.decision);
  if (!expected.intents.includes(intent.intent)) issues.push('intent:' + intent.intent);
  if (expected.formatHint && intent.formatHint !== expected.formatHint) issues.push('formatHint:' + String(intent.formatHint));
  if (DRAFT_TEXT_RE.test(s)) issues.push('draft-text');
  // 与静态面/routes 审计同口径的类别硬闸（A1 audit judgeRoute）：避免真实标题把文档句带进 organize/retro/真任务类别而错配。
  // - 「提醒我/待办提醒」= 真任务/提醒句（应 plan/event；本服务不生成 → 丢弃）；
  // - 命中 organizer/retro 类别的句子必须走 chat（document/visual 句丢弃，换其他候选补位）。
  if (/提醒我|待办提醒/.test(s)) issues.push('true-task-text');
  if (/(?:整理|梳理).{0,10}(?:安排|任务|日程|待办|清单)|帮我整理今天|列个待办|待办计划|帮我记一下.*待办/.test(s) && intent.intent !== 'chat') issues.push('organize-category-intent');
  if (/复盘/.test(s) && intent.intent !== 'chat') issues.push('retro-category-intent');
  return {
    ok: issues.length === 0,
    issues,
    composer: { route: composer.route, reasonCode: composer.reasonCode },
    intent: { intent: intent.intent, decision: intent.decision, target: intent.target || null, formatHint: intent.formatHint || null },
    action,
  };
}

// —— 通用起步句（空账号/失败兜底；sourceRefs 为空、grounded=false、appropriate=true，绝不假装个性化）——
const STARTERS = Object.freeze([
  { key: 'record', text: '先记一件今天想做的事', reason: '通用起步 · 先记下一件事', score: 12 },
  { key: 'remind', text: '设个提醒', reason: '通用起步 · 还没排上的事交给提醒', score: 11 },
  { key: 'ability', text: '我还能做什么', reason: '通用起步 · 看看 Tomorrow 还能帮什么', score: 10 },
  { key: 'tidy', text: '帮我理一理最近记下的事', reason: '通用起步 · 把零散的记忆理一理', score: 9 },
]);

function shortTitle(value, max = 22) {
  const s = cleanText(value).replace(/[「」『』“”"《》]/g, '').trim();
  return s.length > max ? s.slice(0, max) + '…' : s;
}

// 会话标题可能被截断成「客户提案三块：报价/案例/交」这种摘要：只取冒号前的主题短语，不做半截引用。
function conversationTopic(title) {
  let s = cleanText(title);
  s = s.replace(/^(?:关于|聊聊|讨论|咨询)[：:\s]*/u, '');
  s = s.split(/[：:]/u)[0] || '';
  s = s.replace(/\s*[\/／|｜].*$/u, '').replace(/[「」『』“”"《》]/g, '').trim();
  if (s.length < 2 || s.length > 18) return '';
  if (TEST_OR_META_RE.test(s) || isQuestionOrGreeting(s)) return '';
  return s;
}

function hashHex(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

function stableKeyOf(text) {
  return cleanText(text).replace(/[「」『』“”"'《》\s，。；、,.!?！？:：]/gu, '').toLowerCase();
}

function uniqueBy(list, keyOf) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const key = keyOf(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function normalizeTasks(raw) {
  const out = [];
  for (const t of Array.isArray(raw) ? raw : []) {
    if (!t || typeof t !== 'object') continue;
    const id = cleanText(t.id);
    const title = cleanText(t.title != null ? t.title : t.name);
    if (!id || !title) continue;
    const dueNum = Number(t.dueAt);
    out.push({
      raw: t,
      id,
      title,
      dueAt: t.dueAt != null && Number.isFinite(dueNum) ? dueNum : null,
      disposition: t.disposition || null,
      status: t.status || null,
      taskType: t.taskType || null,
      completedAt: t.completedAt || null,
      projectId: cleanText(t.projectId || t.project_id || ''),
      createdAt: t.createdAt || null,
      updatedAt: t.updatedAt || null,
    });
  }
  return uniqueBy(out, (x) => x.id);
}

function normalizeEvents(raw) {
  const out = [];
  for (const e of Array.isArray(raw) ? raw : []) {
    if (!e || typeof e !== 'object') continue;
    const id = cleanText(e.id);
    const title = cleanText(e.title);
    const startAt = cleanText(e.startAt || e.when || '');
    const startMs = Date.parse(startAt);
    if (!id || !title || !Number.isFinite(startMs)) continue;
    out.push({ raw: e, id, title, startAt, startMs, allDay: e.allDay === true });
  }
  return uniqueBy(out, (x) => x.id);
}

function normalizeFacts(raw) {
  const out = [];
  for (const f of Array.isArray(raw) ? raw : []) {
    if (!f || typeof f !== 'object') continue;
    const id = cleanText(f.factId || f.id);
    if (!id) continue;
    out.push({ ...f, _id: id });
  }
  return uniqueBy(out, (x) => x._id);
}

function normalizePending(raw) {
  const out = [];
  for (const p of Array.isArray(raw) ? raw : []) {
    if (!p || typeof p !== 'object') continue;
    const id = cleanText(p.id);
    const text = cleanText(p.text);
    if (!id || !text) continue;
    out.push({ raw: p, id, text, at: p.at || p.createdAt || null });
  }
  return uniqueBy(out, (x) => x.id);
}

function normalizeArtifacts(raw) {
  const out = [];
  for (const a of Array.isArray(raw) ? raw : []) {
    if (!a || typeof a !== 'object') continue;
    const id = cleanText(a.hash || a.id);
    const title = cleanText(a.title);
    if (!id || !title) continue;
    out.push({
      raw: a, id, title,
      kind: a.kind || null, template: a.template || null,
      createdAt: a.createdAt || null,
      gapsCount: Array.isArray(a.gaps) ? a.gaps.length : 0,
      sourcesCount: Number.isFinite(Number(a.sourcesCount)) ? Number(a.sourcesCount) : 0,
    });
  }
  return uniqueBy(out, (x) => x.id);
}

function normalizeProjects(raw) {
  const out = [];
  for (const p of Array.isArray(raw) ? raw : []) {
    if (!p || typeof p !== 'object') continue;
    const id = cleanText(p.id);
    const name = cleanText(p.name || p.title);
    if (!id || !name) continue;
    if (p.status && String(p.status) === 'archived') continue;
    out.push({ raw: p, id, name, status: p.status || 'active', createdAt: p.createdAt || null, updatedAt: p.updatedAt || null });
  }
  return uniqueBy(out, (x) => x.id);
}

function normalizeConversations(raw) {
  const out = [];
  for (const c of Array.isArray(raw) ? raw : []) {
    if (!c || typeof c !== 'object') continue; // 字符串 topic 无真实对象 id，不能挂 sourceRefs → 跳过
    const id = cleanText(c.id);
    const title = cleanText(c.title);
    if (!id || !title) continue;
    out.push({ id, title, updatedAt: Number(c.updatedAt) || 0 });
  }
  return uniqueBy(out, (x) => x.id);
}

// —— 采集：只读 owner 数据（复用既有应用读口；单源失败不拖垮整次；全失败让上层显式 503）——
/**
 * collectOwnerSuggestSignals(actor, { now, env, reads })
 * 返回与总控 §3.1 signals 契约同名的最小字段集（A1 的 buildTodaySignals 落地后可替换本采集器）：
 *   { owner, businessDate, timezone, asOf, now, openTasks, todayEvents, weekEvents, eligibleUserFacts,
 *     pendingExtract, pendingHold, artifacts, projects, recentTopics, sourceErrors, reads }
 * reads 可注入预取数组（{ openTasks, events, facts, pending, artifacts, projects, conversations }），供单测/上层已取好的信号复用。
 */
export function collectOwnerSuggestSignals(actor, { now = Date.now(), env = process.env, reads = {} } = {}) {
  const zone = businessTimeZone(env);
  const nowMs = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const bounds = businessDayBounds(nowMs, zone);
  const sourceErrors = [];
  const ok = { tasks: false, calendar: false, memory: false, pending: false, artifacts: false, projects: false, conversations: false };
  const supplied = reads && typeof reads === 'object' ? reads : {};
  function read(name, okKey, fn, fallback) {
    if (Object.prototype.hasOwnProperty.call(supplied, name)) {
      const v = supplied[name];
      ok[okKey] = true;
      return typeof v === 'function' ? v() : v;
    }
    try {
      const v = fn();
      ok[okKey] = true;
      return v;
    } catch {
      sourceErrors.push(okKey);
      return fallback;
    }
  }

  const rawTasks = read('openTasks', 'tasks', () => listTasks(actor, 200), []);
  // task-125：把调用方业务时钟传给统一日程读口（SQLite 正式日程 + 旧 calendar.json 兼容层），避免建议窗口与实际“今天”错位。
  const calendarResult = read('calendar', 'calendar', () => listCalendar(actor, { now: nowMs }), null);
  const rawEvents = read('events', 'calendar', () => (supplied.calendar !== undefined || supplied.events !== undefined ? [] : (calendarResult && Array.isArray(calendarResult.items) ? calendarResult.items : [])), []);
  const rawFacts = read('facts', 'memory', () => {
    const r = createMemoryStore().list({ actor, scope: 'global' });
    return r && r.ok ? r.items : [];
  }, []);
  const rawPending = read('pending', 'pending', () => listPending(actor, { limit: 50 }), []);
  const artifactsResult = read('artifacts', 'artifacts', () => listOwnerArtifacts(actor, { limit: 12, env }), null);
  const rawArtifacts = Array.isArray(artifactsResult) ? artifactsResult : (artifactsResult && artifactsResult.ok && Array.isArray(artifactsResult.items) ? artifactsResult.items : []);
  const projectsResult = read('projects', 'projects', () => listProjectItems(actor), null);
  const rawProjects = Array.isArray(projectsResult) ? projectsResult : (projectsResult && projectsResult.body && Array.isArray(projectsResult.body.items) ? projectsResult.body.items : []);
  const conversationsResult = read('conversations', 'conversations', () => conversationItemsForActor(actor, { env, now: nowMs }), null);
  const rawConversations = read('recentTopics', 'conversations', () => (supplied.conversations !== undefined || supplied.recentTopics !== undefined ? [] : (conversationsResult && conversationsResult.ok && Array.isArray(conversationsResult.items) ? conversationsResult.items : [])), []);

  const tasks = normalizeTasks(rawTasks).filter((t) => isOpenTask(t.raw || t));
  const events = normalizeEvents(rawEvents);
  const todayEvents = events.filter((e) => businessDayKey(e.startMs, zone) === bounds.key);
  const weekEvents = events.filter((e) => {
    const diff = businessDayDiff(bounds.key, businessDayKey(e.startMs, zone));
    return diff != null && diff >= 1 && diff <= 7;
  });
  const facts = normalizeFacts(rawFacts).filter((f) => isEligibleFact(f));

  return {
    owner: actor,
    now: nowMs,
    businessDate: bounds.key,
    timezone: zone,
    asOf: new Date(nowMs).toISOString(),
    openTasks: tasks.map((t) => ({ ...t.raw, id: t.id, title: t.title, name: t.title, dueAt: t.dueAt, projectId: t.projectId || null })),
    todayEvents: todayEvents.map((e) => e.raw),
    weekEvents: weekEvents.map((e) => e.raw),
    eligibleUserFacts: facts,
    pendingExtract: normalizePending(rawPending).map((p) => p.raw),
    pendingHold: [],
    artifacts: Array.isArray(artifactsResult) ? artifactsResult : rawArtifacts,
    projects: rawProjects,
    recentTopics: normalizeConversations(rawConversations),
    reads: ok,
    sourceErrors,
    version: null, // suggestionsFromSignals 按合格信号计算
  };
}

// —— 候选生成（纯函数：不读存储、不写盘、不随机）——
function buildFingerprint(pools, ctx) {
  const basis = {
    owner: ctx.owner,
    businessDate: ctx.businessDate,
    tasks: pools.tasks.map((t) => ({ id: t.id, title: t.title, dueAt: t.dueAt, disposition: t.disposition, status: t.status, taskType: t.taskType, projectId: t.projectId || null, updatedAt: t.updatedAt || null })).sort((a, b) => a.id.localeCompare(b.id)),
    events: pools.events.map((e) => ({ id: e.id, title: e.title, startAt: e.startAt })).sort((a, b) => a.id.localeCompare(b.id)),
    facts: pools.facts.map((f) => ({ id: f._id, text: cleanText(f.text), type: f.type || 'fact', updatedAt: f.updatedAt || f.createdAt || null })).sort((a, b) => a.id.localeCompare(b.id)),
    pending: pools.pending.map((p) => ({ id: p.id, text: p.text, at: p.at })).sort((a, b) => a.id.localeCompare(b.id)),
    artifacts: pools.artifacts.map((a) => ({ id: a.id, title: a.title, createdAt: a.createdAt, gaps: a.gapsCount })).sort((a, b) => a.id.localeCompare(b.id)),
    projects: pools.projects.map((p) => ({ id: p.id, name: p.name, status: p.status })).sort((a, b) => a.id.localeCompare(b.id)),
    conversations: pools.conversations.map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt })).sort((a, b) => a.id.localeCompare(b.id)),
  };
  return hashHex(JSON.stringify(basis)).slice(0, 24);
}

function buildPools(signals, zone, nowMs) {
  const s = signals && typeof signals === 'object' ? signals : {};
  const nowEvents = [];
  if (Array.isArray(s.todayEvents)) nowEvents.push(...s.todayEvents);
  if (Array.isArray(s.weekEvents)) nowEvents.push(...s.weekEvents);
  if (!nowEvents.length && Array.isArray(s.events)) nowEvents.push(...s.events);
  const week = Array.isArray(s.weekEvents) ? s.weekEvents : [];
  const todayRaw = Array.isArray(s.todayEvents) ? s.todayEvents : [];
  const rawEvents = nowEvents.length ? nowEvents : week.concat(todayRaw);
  const rawTasks = Array.isArray(s.openTasks) ? s.openTasks : (Array.isArray(s.tasks) ? s.tasks : []);
  const rawFacts = Array.isArray(s.eligibleUserFacts) ? s.eligibleUserFacts : (Array.isArray(s.facts) ? s.facts : []);
  const rawPending = [...(Array.isArray(s.pendingExtract) ? s.pendingExtract : []), ...(Array.isArray(s.pendingHold) ? s.pendingHold : [])];
  if (rawPending.length === 0 && Array.isArray(s.pending)) rawPending.push(...s.pending);
  const rawArtifacts = Array.isArray(s.artifacts) ? s.artifacts : [];
  const rawProjects = Array.isArray(s.projects) ? s.projects : [];
  const rawConversations = Array.isArray(s.recentTopics) ? s.recentTopics : (Array.isArray(s.conversations) ? s.conversations : []);

  const bounds = businessDayBounds(nowMs, zone);
  const tasks = normalizeTasks(rawTasks)
    .filter((t) => isOpenTask(t.raw || t))
    .filter((t) => isUsableTitle(t.title));
  const events = normalizeEvents(rawEvents).filter((e) => isUsableTitle(e.title));
  const facts = normalizeFacts(rawFacts).filter((f) => isEligibleFact(f));
  const pending = normalizePending(rawPending).filter((p) => !TEST_OR_META_RE.test(p.text) && !isQuestionOrGreeting(p.text) && p.text.length >= 2);
  const artifacts = normalizeArtifacts(rawArtifacts).filter((a) => isUsableTitle(a.title));
  const projects = normalizeProjects(rawProjects).filter((p) => isUsableTitle(p.name));
  const conversations = normalizeConversations(rawConversations).filter((c) => isUsableTitle(c.title) && c.title.length <= 40 && !/^(?:新对话|新会话|对话|未命名|\/api\/|voice-verify|side-)/.test(c.title));

  return {
    bounds, tasks, events, facts, pending, artifacts, projects, conversations,
    filtered: {
      rawTaskCount: Array.isArray(rawTasks) ? rawTasks.length : 0,
      rawEventCount: rawEvents.length,
      rawFactCount: rawFacts.length,
      rawPendingCount: rawPending.length,
      rawArtifactCount: rawArtifacts.length,
      rawProjectCount: rawProjects.length,
      rawConversationCount: rawConversations.length,
    },
  };
}

function makeCandidate(def, ctx) {
  const sourceIds = (def.sourceRefs || []).map((r) => r.type + ':' + r.id);
  const id = 'sg-' + hashHex([def.kind, def.action, def.template, ...sourceIds, ctx.businessDate].join('|')).slice(0, 16);
  const isStarter = def.action === 'starter' || !!def.starterKey;
  return {
    id,
    text: def.text,
    kind: def.kind,
    action: def.action,
    reason: def.reason,
    sourceRefs: isStarter ? [] : (def.sourceRefs || []).map((r) => ({ type: r.type, id: r.id, ...(r.label ? { label: r.label } : {}) })),
    grounded: !isStarter && (def.sourceRefs || []).length > 0,
    starter: isStarter,
    appropriate: true,
    personalized: !isStarter && (def.sourceRefs || []).length > 0,
    route: null, // 校验后填
    _score: def.score || 0,
    _template: def.template,
    _topicKey: def.topicKey || '',
  };
}

function generateLiveCandidates(pools, ctx) {
  const { bounds, tasks, events, facts, pending, artifacts, projects, conversations } = pools;
  const today = bounds.key;
  const diffOf = (ms) => businessDayDiff(today, businessDayKey(ms, ctx.zone));
  const defs = [];
  const usedTopicKeys = new Set();
  const add = (def) => {
    if (!def || !def.text) return;
    defs.push(def);
    // 任务/日程/材料等先占用的主题键登记下来：同主题的记忆候选不再重复推一条。
    if (def.topicKey) usedTopicKeys.add(def.topicKey);
  };

  // 分组任务（均来自真实 owner 未完成任务；测试/seed 在 pools 已滤）
  const dueToday = [], upcoming = [], overdue = [], undated = [];
  for (const t of tasks) {
    if (t.dueAt == null) { undated.push(t); continue; }
    const d = diffOf(t.dueAt);
    if (d == null) { undated.push(t); continue; }
    if (d === 0) dueToday.push(t);
    else if (d >= 1 && d <= 7) upcoming.push(t);
    else if (d < 0 && d >= -14) overdue.push(t);
  }
  dueToday.sort((a, b) => a.dueAt - b.dueAt || a.id.localeCompare(b.id));
  upcoming.sort((a, b) => a.dueAt - b.dueAt || a.id.localeCompare(b.id));
  overdue.sort((a, b) => b.dueAt - a.dueAt || a.id.localeCompare(b.id));
  undated.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')) || b.id.localeCompare(a.id));

  const todayEvents = events.filter((e) => diffOf(e.startMs) === 0).sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id));
  const upcomingEvents = events.filter((e) => { const d = diffOf(e.startMs); return d != null && d >= 1 && d <= 7; }).sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id));

  // A1. 今天确有到期任务/日程 → 整理（organize → chat）
  if (dueToday.length + todayEvents.length > 0) {
    const parts = [];
    const refs = [];
    if (dueToday.length) { parts.push(`${dueToday.length} 件事`); for (const t of dueToday) refs.push({ type: 'task', id: t.id, label: '任务·' + shortTitle(t.title, 24) }); }
    if (todayEvents.length) { parts.push(`${todayEvents.length} 个日程`); for (const e of todayEvents) refs.push({ type: 'event', id: e.id, label: '日程·' + shortTitle(e.title, 24) }); }
    add({
      kind: 'today', action: 'organize', template: 'today-organize', score: 96,
      text: `帮我整理今天的 ${parts.join('和 ')}`,
      reason: `今天到期 ${dueToday.length} 件事 · 今天 ${todayEvents.length} 个日程`,
      sourceRefs: refs,
    });
    // A2. 只有今天确有安排/到期任务时才出可视化页（visual → chat + document/page）
    add({
      kind: 'today', action: 'visual', template: 'today-visual', score: 92, itemCount: dueToday.length + todayEvents.length,
      text: `把今天的 ${dueToday.length + todayEvents.length} 项安排做成可视化页`,
      reason: `来自今天的 ${dueToday.length} 件到期任务和 ${todayEvents.length} 个日程`,
      sourceRefs: refs.map((r) => ({ ...r })),
    });
  }

  // B1. 7 天内到期的真实任务 → 准备时间线（visual → chat + document/page）
  for (const t of upcoming.slice(0, 3)) {
    const d = diffOf(t.dueAt);
    if (d == null || d < 1) continue;
    add({
      kind: 'task', action: 'visual', template: 'task-timeline', score: 86 - d, subjectTitle: t.title,
      text: `离「${shortTitle(t.title)}」还有 ${d} 天，做一条准备时间线`,
      reason: `任务「${shortTitle(t.title, 24)}」将在 ${d} 天后到期`,
      sourceRefs: [{ type: 'task', id: t.id, label: '任务·' + shortTitle(t.title, 24) }],
      topicKey: 'topic:' + stableKeyOf(t.title),
    });
  }

  // B2. 已过期（近 14 天）的真实任务 → 先补哪一步（chat）
  for (const t of overdue.slice(0, 2)) {
    add({
      kind: 'task', action: 'chat', template: 'task-overdue', score: 68,
      text: `「${shortTitle(t.title)}」已经过期了，帮我理一下接下来先补哪一步？`,
      reason: `任务「${shortTitle(t.title, 24)}」已过期，还没办完`,
      sourceRefs: [{ type: 'task', id: t.id, label: '任务·' + shortTitle(t.title, 24) }],
      topicKey: 'topic:' + stableKeyOf(t.title),
    });
  }

  // B3. 无截止/其余未完成真实任务 → 拆成待办步骤（chat；CONTENT_VERB 防误判 plan）
  const fallbackTasks = undated.slice(0, 3).concat(tasks.filter((t) => !dueToday.includes(t) && !upcoming.includes(t) && !overdue.includes(t) && !undated.includes(t)).slice(0, 2));
  for (const t of fallbackTasks.slice(0, 3)) {
    if (usedTopicKeys.has('topic:' + stableKeyOf(t.title))) continue;
    add({
      kind: 'task', action: 'chat', template: 'task-breakdown', score: 64, subjectTitle: t.title,
      text: `把「${shortTitle(t.title)}」拆成待办步骤`,
      reason: `来自你未完成的任务「${shortTitle(t.title, 24)}」`,
      sourceRefs: [{ type: 'task', id: t.id, label: '任务·' + shortTitle(t.title, 24) }],
      topicKey: 'topic:' + stableKeyOf(t.title),
    });
  }

  // C. 未来 7 天真实日程 → 会前/准备清单（document）
  for (const e of upcomingEvents.slice(0, 2)) {
    const d = diffOf(e.startMs);
    if (d == null || d < 1) continue;
    add({
      kind: 'event', action: 'document', template: 'event-prep', score: 78 - d, subjectTitle: e.title,
      text: `给「${shortTitle(e.title)}」准备一份会前清单`,
      reason: `日程「${shortTitle(e.title, 24)}」在 ${d} 天后`,
      sourceRefs: [{ type: 'event', id: e.id, label: '日程·' + shortTitle(e.title, 24) }],
      topicKey: 'topic:' + stableKeyOf(e.title),
    });
  }

  // D. 待确认记忆 → 过一下（chat；不把候选原文写进 chip）
  if (pending.length > 0) {
    add({
      kind: 'pending', action: 'chat', template: 'pending-review', score: 84,
      text: `有 ${pending.length} 条待确认的记忆，帮我一条条过一下`,
      reason: `有 ${pending.length} 条记忆待你确认`,
      sourceRefs: pending.slice(0, 8).map((p, i) => ({ type: 'pending', id: p.id, label: `待确认记忆 ${i + 1}` })),
    });
  }

  // E. 最近材料 → 缺口补充 / 更新检查（document）
  for (const a of artifacts.slice(0, 2)) {
    const withGaps = a.gapsCount > 0;
    add({
      kind: 'artifact', action: 'document', template: 'artifact-followup', score: 74 - artifacts.indexOf(a),
      text: withGaps
        ? `《${shortTitle(a.title)}》还有 ${a.gapsCount} 处缺口，帮我列个补充清单`
        : `基于《${shortTitle(a.title)}》，帮我列个更新检查清单`,
      reason: `最近生成的材料《${shortTitle(a.title, 24)}》${withGaps ? `还有 ${a.gapsCount} 处缺口` : '可以检查是否要更新'}`,
      gapsCount: a.gapsCount,
      sourceRefs: [{ type: 'artifact', id: a.id, label: '材料·' + shortTitle(a.title, 24) }],
      topicKey: 'art:' + stableKeyOf(a.title),
    });
  }

  // F. 真实项目 → 有未完成任务出进展报告 / 空项目列下一步清单（document）
  if (projects.length > 0) {
    const withCount = projects.map((p) => ({ p, count: tasks.filter((t) => t.projectId && t.projectId === p.id).length }));
    withCount.sort((a, b) => b.count - a.count || a.p.id.localeCompare(b.p.id));
    const { p, count } = withCount[0];
    const ownRefs = [{ type: 'project', id: p.id, label: '项目·' + shortTitle(p.name, 24) }];
    if (count > 0) {
      for (const t of tasks.filter((x) => x.projectId === p.id).slice(0, 3)) ownRefs.push({ type: 'task', id: t.id, label: '任务·' + shortTitle(t.title, 24) });
      add({
        kind: 'project', action: 'document', template: 'project-report', score: 76,
        text: `给「${shortTitle(p.name)}」项目出一份进展报告`,
        reason: `项目「${shortTitle(p.name, 24)}」还有 ${count} 件未完成任务`,
        sourceRefs: ownRefs,
      });
    } else {
      add({
        kind: 'project', action: 'document', template: 'project-next', score: 72,
        text: `围绕「${shortTitle(p.name)}」项目，帮我列个下一步清单`,
        reason: `项目「${shortTitle(p.name, 24)}」还没有未完成任务`,
        sourceRefs: ownRefs,
      });
    }
  }

  // G. 最近记下的真实事实/目标 → 下一步清单（document；topic 来自 deriveTopic，非原文全文）
  const factOrdered = facts.slice().sort((a, b) => {
    const ba = Date.parse(b.updatedAt || b.createdAt || '') || 0;
    const aa = Date.parse(a.updatedAt || a.createdAt || '') || 0;
    return ba - aa || a._id.localeCompare(b._id);
  });
  let memoryAdded = 0;
  const memoryTopicsSeen = new Set();
  for (const f of factOrdered) {
    if (memoryAdded >= 4) break;
    const topic = deriveTopic(f);
    if (!topic) continue;
    const key = 'topic:' + stableKeyOf(topic);
    if (memoryTopicsSeen.has(key) || usedTopicKeys.has(key)) continue;
    memoryTopicsSeen.add(key);
    add({
      kind: 'memory', action: 'document', template: 'memory-next', score: 70 - memoryAdded * 2,
      text: `围绕「${topic}」，帮我列个下一步清单`,
      reason: `来自你记下的「${topic}」`,
      sourceRefs: [{ type: 'memory', id: f._id, label: '记忆·' + topic }],
      topicKey: key,
      factType: String(f.type || 'fact'), topic, factText: cleanText(f.text),
    });
    memoryAdded += 1;
  }

  // H. 最近真实对话标题 → 承接式下一步（chat）
  const convSeen = new Set();
  let convAdded = 0;
  for (const c of conversations.slice().sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))) {
    if (convAdded >= 2) break;
    const topic = conversationTopic(c.title);
    if (!topic) continue;
    const ck = stableKeyOf(topic);
    if (convSeen.has(ck) || usedTopicKeys.has('topic:' + ck)) continue;
    convSeen.add(ck);
    add({
      kind: 'conversation', action: 'chat', template: 'conversation-next', score: 60 - convAdded * 2,
      text: `接着「${topic}」往下聊，帮我把下一步理清楚`,
      reason: `来自最近对话「${shortTitle(c.title, 24)}」`,
      sourceRefs: [{ type: 'conversation', id: c.id, label: '对话·' + shortTitle(topic, 24) }],
      topicKey: 'conv:' + ck,
    });
    convAdded += 1;
  }

  return defs;
}

function addStarters(defs, count = STARTERS.length) {
  const out = defs.slice();
  for (let i = 0; i < count; i += 1) {
    const st = STARTERS[i % STARTERS.length];
    out.push({
      kind: 'starter',
      action: 'starter',
      template: 'starter:' + st.key,
      score: st.score,
      text: st.text,
      reason: st.reason,
      sourceRefs: [],
      starterKey: st.key,
    });
  }
  return out;
}

function finalizeCandidates(defs, ctx) {
  const candidates = [];
  const dropped = [];
  for (const def of defs) {
    const value = suggestionValueGate(def);
    if (value.action !== 'show') {
      dropped.push({ template: def.template, issues: ['value:skip'], valueReason: value.reason });
      continue;
    }
    const candidate = makeCandidate(def, ctx);
    if (candidate.starter) {
      candidate.action = 'starter';
      candidate.kind = 'starter';
    }
    const check = checkSuggestionRoute(candidate.text, candidate.action);
    if (!check.ok) {
      dropped.push({ template: def.template, issues: check.issues });
      continue;
    }
    candidate.route = { composer: check.composer.route, composerReasonCode: check.composer.reasonCode, intent: check.intent.intent, target: check.intent.target, formatHint: check.intent.formatHint };
    candidates.push(candidate);
  }
  candidates.sort((a, b) => b._score - a._score || a.id.localeCompare(b.id));
  return { candidates, dropped };
}

function toPublicItem(c) {
  return {
    id: c.id, text: c.text, kind: c.kind, action: c.action, reason: c.reason,
    sourceRefs: c.sourceRefs, grounded: c.grounded, starter: c.starter,
    appropriate: c.appropriate, personalized: c.personalized, route: c.route,
  };
}

// —— sourceRefs 校验（供测试与上层审计复用；每条 ref 必须命中 owner 本批合格对象）——
export function validateSourceRefs(items, pools) {
  const index = {
    task: new Set(pools.tasks.map((x) => x.id)),
    event: new Set(pools.events.map((x) => x.id)),
    memory: new Set(pools.facts.map((x) => x._id)),
    pending: new Set(pools.pending.map((x) => x.id)),
    artifact: new Set(pools.artifacts.map((x) => x.id)),
    project: new Set(pools.projects.map((x) => x.id)),
    conversation: new Set(pools.conversations.map((x) => x.id)),
  };
  const errors = [];
  for (const item of Array.isArray(items) ? items : []) {
    const refs = Array.isArray(item.sourceRefs) ? item.sourceRefs : [];
    if (item.starter === true || item.kind === 'starter') {
      if (refs.length !== 0) errors.push(`${item.id}: starter 不应带 sourceRefs`);
      if (item.grounded !== false || item.personalized !== false) errors.push(`${item.id}: starter 必须 grounded=false/personalized=false`);
      continue;
    }
    if (refs.length === 0) { errors.push(`${item.id}: 非 starter 缺少 sourceRefs`); continue; }
    for (const ref of refs) {
      if (!ref || typeof ref !== 'object') { errors.push(`${item.id}: 非法 ref`); continue; }
      const set = index[ref.type];
      if (!set) { errors.push(`${item.id}: 未知 ref.type=${String(ref.type)}`); continue; }
      if (typeof ref.id !== 'string' || !ref.id || !set.has(ref.id)) errors.push(`${item.id}: ref 不存在 ${ref.type}:${String(ref.id)}`);
    }
  }
  return errors;
}

function parseExclude(input) {
  const raw = Array.isArray(input) ? input : (typeof input === 'string' ? input.split(',') : []);
  const out = [];
  const seen = new Set();
  for (const value of raw) {
    const id = cleanText(value);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= MAX_EXCLUDE) break;
  }
  return out;
}

function pickForResponse(candidates, { limit, exclude, refresh, seed, businessDate }) {
  const total = candidates.length;
  const excludeIds = parseExclude(exclude);
  const excludeSet = new Set(excludeIds);
  let rotatedBy = 0;
  if (!excludeSet.size) {
    if (refresh) rotatedBy = total > 0 ? limit % total : 0;
    else if (seed) rotatedBy = total > 0 ? parseInt(hashHex('seed|' + String(seed).slice(0, 64) + '|' + businessDate).slice(0, 8), 16) % total : 0;
  }
  const ordered = rotatedBy > 0 ? candidates.slice(rotatedBy).concat(candidates.slice(0, rotatedBy)) : candidates.slice();
  const fresh = ordered.filter((c) => !excludeSet.has(c.id));
  const cooled = ordered.filter((c) => excludeSet.has(c.id));
  const pool = fresh.concat(cooled);
  const picked = pool.slice(0, limit);
  const pickedIds = picked.map((c) => c.id);
  const union = [];
  const seen = new Set();
  for (const id of excludeIds.concat(pickedIds)) { if (!seen.has(id)) { seen.add(id); union.push(id); } }
  const nextExclude = union.slice(-MAX_EXCLUDE);
  const hasMore = fresh.length > picked.length;
  return {
    picked,
    meta: {
      totalCandidates: total,
      picked: picked.length,
      availableFresh: fresh.length,
      cooledCount: cooled.length,
      excludedCount: excludeIds.length,
      rotatedBy,
      refreshed: !!refresh,
      seedUsed: !!seed && !excludeSet.size && !refresh,
      hasMore,
      nextExclude,
    },
  };
}

/**
 * S6 情境引导（TIPS）：随 suggestions 响应一起下发，前端不再硬编码静态 TIPS 数组。
 * - 状态型（trigger:'state'）：有 pending → 过一下；否则最近材料有缺口 → 补一下（来自 owner 真实计数，无数据不生成）；
 * - 情境帮助型（trigger:'attach'|'nomem'）：保留「附件 / 这次不记」两条能力提示（文案由服务端下发，输入命中关键词才显示）；
 * 每条一次性（前端 tm-tips-seen 记忆）、可关闭、12s 自动收起；不打断输入。
 */
function buildTips(pools) {
  const tips = [];
  if (pools.pending.length > 0) {
    tips.push({ id: 'pending', trigger: 'state', kind: 'pending', text: `有 ${pools.pending.length} 条待确认的记忆，要不要现在过一下？` });
  } else if (pools.artifacts.length > 0 && pools.artifacts[0].gapsCount > 0) {
    const a = pools.artifacts[0];
    tips.push({ id: 'artifact-gaps', trigger: 'state', kind: 'artifact', text: `《${shortTitle(a.title, 18)}》还有 ${a.gapsCount} 处缺口，要不要现在补一下？` });
  }
  tips.push({ id: 'attach', trigger: 'attach', kind: 'help', text: '可以直接把 PDF、Word 或图片发给我：点左边「＋」→ 附件。' });
  tips.push({ id: 'nomem', trigger: 'nomem', kind: 'help', text: '想说点不想被记住的：点「＋」→「这次聊天不记」，这段不进记忆和日记。' });
  return tips;
}

/**
 * suggestionsFromSignals(signals, opts) —— 纯函数（无 I/O）：由（A1 契约同名的）信号对象产出 3–5 条建议。
 * opts: { now, limit, exclude, refresh, seed, surface, env, timezone, owner }
 */
export function suggestionsFromSignals(signals, opts = {}) {
  const s = signals && typeof signals === 'object' ? signals : {};
  const env = opts.env || process.env;
  const zone = opts.timezone || s.timezone || businessTimeZone(env);
  const nowMs = Number.isFinite(Number(opts.now)) ? Number(opts.now) : (Number.isFinite(Number(s.now)) ? Number(s.now) : Date.now());
  const rawLimit = Number(opts.limit);
  const limit = Number.isFinite(rawLimit) ? Math.max(MIN_LIMIT, Math.min(MAX_LIMIT, Math.floor(rawLimit))) : DEFAULT_LIMIT;
  const surface = SURFACES.includes(opts.surface) ? opts.surface : 'inspiration';
  const pools = buildPools(s, zone, nowMs);
  const owner = cleanText(opts.owner || s.owner || '');
  const ctx = { owner, businessDate: pools.bounds.key, zone };
  const version = buildFingerprint(pools, ctx);

  const liveDefs = generateLiveCandidates(pools, ctx);
  const allDefs = addStarters(liveDefs, STARTERS.length);
  const { candidates, dropped } = finalizeCandidates(allDefs, ctx);
  const liveCountAvailable = candidates.filter((c) => c.kind !== 'starter').length;

  // 起步句只在需要补足 3 条下限时出现；有足够真实候选时不占位。
  const { picked, meta } = pickForResponse(candidates, {
    limit, exclude: opts.exclude, refresh: !!opts.refresh, seed: opts.seed || '', businessDate: ctx.businessDate,
  });
  const items = picked.map(toPublicItem);
  const starterCount = items.filter((i) => i.kind === 'starter').length;
  const liveCount = items.length - starterCount;
  const mode = liveCount === 0 ? 'starter' : (starterCount === 0 ? 'live' : 'mixed');

  // 空账号/起步模式：即便拿不到任何 owner 数据也要有 3–5 条诚实起步；若连起步句都被路由丢弃则降级为最小兜底（不假装个性化）。
  const sourceRefErrors = validateSourceRefs(items, pools);

  return {
    object: SUGGESTIONS_OBJECT,
    ownerScoped: true,
    surface,
    businessDate: ctx.businessDate,
    timezone: zone,
    asOf: new Date(nowMs).toISOString(),
    version,
    count: items.length,
    items,
    mode,
    personalized: liveCount > 0,
    appropriate: sourceRefErrors.length === 0,
    starter: mode === 'starter',
    batch: {
      requested: limit,
      returned: items.length,
      totalCandidates: meta.totalCandidates,
      liveCandidates: liveCountAvailable,
      availableFresh: meta.availableFresh,
      cooledCount: meta.cooledCount,
      excludedCount: meta.excludedCount,
      rotatedBy: meta.rotatedBy,
      refreshed: meta.refreshed,
      seedUsed: meta.seedUsed,
      hasMore: meta.hasMore,
      nextExclude: meta.nextExclude,
    },
    cooldown: {
      mode: 'exclude',
      ttlHours: 24,
      scope: 'business-date',
      excluded: meta.excludedCount,
      note: '已展示/点击过的 id 由客户端以 exclude 回传即降温；候选不足时按顺序回卷补齐，跨业务日 id 自然失效',
    },
    signals: {
      tasks: pools.tasks.length,
      dueToday: pools.tasks.filter((t) => t.dueAt != null && businessDayKey(t.dueAt, zone) === ctx.businessDate).length,
      todayEvents: pools.events.filter((e) => businessDayKey(e.startMs, zone) === ctx.businessDate).length,
      upcomingEvents: pools.events.filter((e) => { const d = businessDayDiff(ctx.businessDate, businessDayKey(e.startMs, zone)); return d != null && d >= 1 && d <= 7; }).length,
      eligibleFacts: pools.facts.length,
      pending: pools.pending.length,
      artifacts: pools.artifacts.length,
      projects: pools.projects.length,
      conversations: pools.conversations.length,
    },
    dropped: { byRoute: dropped.filter((d) => !d.valueReason).length, byValue: dropped.filter((d) => d.valueReason).length, byFilter: Math.max(0, pools.filtered.rawFactCount - pools.facts.length), droppedTemplates: dropped.map((d) => d.template) },
    valueGate: { version: VALUE_GATE_VERSION, policy: 'show only grounded to-do signals; plain memory facts / artifacts without gaps / empty projects / conversation titles are skipped (no padding with templated next-step lists)' },
    tips: buildTips(pools),
    tipsPolicy: 'state tips only from owner signals (pending/artifact gaps); help tips (attach/nomem) are contextual and shown by composer keyword; no hardcoded TIPS in public',
    routePolicy: 'all suggestions: composerRoute=chat (never plan); organize/chat→intent chat, document→intent document, visual→intent document+formatHint page; legacy static prompts kept only for regression allowlist',
  };
}

/**
 * buildSuggestions(actor, opts) —— 生产入口：按 owner 只读采集 + 生成。
 * opts: { now, env, limit, exclude, refresh, seed, surface, reads }
 * 若注入 reads 则完全用注入数据（不读存储）；否则只读本 owner 数据。
 */
export function buildSuggestions(actor, opts = {}) {
  const signals = collectOwnerSuggestSignals(actor, opts);
  // 所有读口都失败（而不是「读到了但为空」）→ 让上层 503；前端用通用起步兜底并明示非个性化。
  if (signals.sourceErrors.length > 0 && Object.values(signals.reads).every((v) => v !== true)) {
    const error = new Error('suggestions.sources_unavailable');
    error.code = 'suggestions.sources_unavailable';
    error.sourceErrors = signals.sourceErrors.slice();
    throw error;
  }
  const out = suggestionsFromSignals(signals, opts);
  out.readErrors = signals.sourceErrors.slice();
  return out;
}

/** 路由/query 参数规范化（API 与测试共用）。 */
export function parseSuggestionQuery(searchParams) {
  const get = (key) => (searchParams && typeof searchParams.get === 'function' ? searchParams.get(key) : (searchParams && searchParams[key] != null ? searchParams[key] : null));
  const q = get('limit');
  const num = Number(q);
  const limit = Number.isFinite(num) ? Math.max(MIN_LIMIT, Math.min(MAX_LIMIT, Math.floor(num))) : DEFAULT_LIMIT;
  const surfaceRaw = cleanText(get('surface') || 'inspiration');
  const surface = SURFACES.includes(surfaceRaw) ? surfaceRaw : 'inspiration';
  const refreshRaw = cleanText(get('refresh') || '');
  const refresh = refreshRaw === '1' || refreshRaw === 'true';
  const seed = cleanText(get('seed') || '').slice(0, 64);
  const exclude = parseExclude(get('exclude') || '');
  return { limit, surface, refresh, seed, exclude };
}

export default { buildSuggestions, suggestionsFromSignals, collectOwnerSuggestSignals, parseSuggestionQuery, checkSuggestionRoute, validateSourceRefs, isEligibleFact, deriveTopic, businessDayBounds, businessDayDiff };
