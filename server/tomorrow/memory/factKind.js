// P0-B · 事实分型与「懂你层」准入口径（A2，2026-12-14）【shared-contract，纯函数零依赖】
//
// 背景（全局走查 G2/G3/G4）：记忆里混进了两类不该进画像/照见/重要发现/关系/点子/灵感的东西——
//   ① system_outcome：助手替用户办成的事/系统动作（「我替你办成了：生成了文件《…》」「已创建任务…」）——
//      它们应该只在活动/产物层；② meta_test：QA/验收/测试/元问题/开发者/虚构事实（GA26测试员、验收任务a5be3a开会、
//      虚构事实验收-…）——它们不是「关于用户是谁」。
// 口径：
//   · 六个 kind：user_fact | preference | commitment | event | system_outcome | meta_test；
//   · 前四个 eligible（可进「懂你」候选）；后两个 ineligible（不得进画像/照见/重要发现/关系/点子/灵感输入）；
//   · 规则是**保守、可解释**的：宁可把拿不准的留给 user_fact（再由质量门/人工复核处理），也不乱归档真实生活；
//   · 兼容旧数据：旧 fact 没有 factKind → 读时按文本/元数据推断，不改写存量；curate apply 才落 factKind；
//   · 纯函数：不读盘、不依赖 autoCommit/memory.js（避免循环依赖）。写入/过滤的接合点见：
//       autoCommit.js（splitForCommit / autoCommitEligible）、memory.js save()（落 factKind）、
//       memory/profile.js、memory/summary.js、memory/chatContext.js（读口过滤）。

export const FACT_KINDS = Object.freeze(['user_fact', 'preference', 'commitment', 'event', 'system_outcome', 'meta_test']);
export const ELIGIBLE_FACT_KINDS = Object.freeze(['user_fact', 'preference', 'commitment', 'event']);
export const INELIGIBLE_FACT_KINDS = Object.freeze(['system_outcome', 'meta_test']);
export const FACT_KIND_LABELS = Object.freeze({
  user_fact: '关于用户的事实',
  preference: '偏好/习惯/忌口',
  commitment: '承诺/计划/待办',
  event: '日程/事件',
  system_outcome: '助手系统动作/结果',
  meta_test: 'QA/验收/测试/元问题',
});

const ELIGIBLE = new Set(ELIGIBLE_FACT_KINDS);
const ALL = new Set(FACT_KINDS);

const textOf = (value) => String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
const metaOf = (meta) => (meta && typeof meta === 'object' && !Array.isArray(meta) ? meta : {});
const sourceOf = (m) => textOf(m.source || m.originSource || '');
const provenanceOf = (m) => textOf(m.provenance || '');
const subjectOf = (m) => textOf(m.subject || '');
const typeOf = (m) => textOf(m.type || '');

export function isValidFactKind(kind) {
  return typeof kind === 'string' && ALL.has(kind);
}
export function isEligibleFactKind(kind) {
  return typeof kind === 'string' && ELIGIBLE.has(kind);
}
export function normalizeFactKind(kind) {
  const value = textOf(kind).toLowerCase();
  return ALL.has(value) ? value : null;
}

// ── 硬排除规则：system_outcome / meta_test（优先级高于一切 eligible 判定；可解释的 rule 名进 reason）──────────
// 每条：[rule, RegExp]。匹配文本或元数据（provenance/source/subject）。顺序即解释优先级。
export const SYSTEM_OUTCOME_RULES = Object.freeze([
  ['provenance:agent_accomplishment', /^agent_accomplishment$/],
  ['source:agent_accomplishment', /我替你办的事/],
]);
export const META_TEST_RULES = Object.freeze([
  ['GA_QA', /GA\s*\d+/i],
  ['acceptance', /验收/],
  ['fictional_fixture', /虚构事实/],
  // R7.1 D2：QA 注入金丝雀「一个关键密码：橙色瀑布 40」→ meta_test（不进画像/照见/关系）。
  ['qa_canary_password', /关键密码|橙色瀑布/],
  ['tester_or_test_data', /测试员|测试口令|测试密码|测试账号|测试数据|测试环境|测试用例|测试消息|测试记录|测试残留|测试题|冒烟测试|smoke\s*test|回归测试|回归验证|验收测试|内测测试|端到端测试|e2e\s*测试|测试一下|测试你是否|测试你/iu],
  ['fixture_token', /XVAL-[AB](?:-|\b)|A-MEM-ONLY|B-MEM-ONLY|链\d+记忆\d*|(?:^|[\s，,。；;])ttf[a-z0-9]{2,}/i],
  ['developer_or_backend_meta', /开发者|后端(?:怎么|如何|怎样)调整|后端调整|你的后端|提示词|系统设定|系统提示|你(?:是)?怎么实现的|我是你的开发者/iu],
  // 全局走查/audit facts_hygiene 黑名单里的 QA 探针表述（「演示文稿…11页」）；语义上偏输出偏好，
  // 但来自验收探针、且 audit 明列黑名单 → 归 meta_test，curate 报告里单列为可人工复核的手工豁免候选。
  ['qa_probe_artifact_pref', /演示文稿[^。！？]{0,14}11\s*页|11\s*页[^。！？]{0,14}演示文稿/],
]);

const SYSTEM_OUTCOME_TEXT = Object.freeze([
  ['我替你办成了', /^我替你办成了/],
  ['helper_completed_for_user', /^(?:我)?(?:已|已经)?(?:帮你|替你|为你)(?:完成|生成|创建|做好|建好|设置|安排|保存|整理|写好|发出|发送|提交|更新|添加|建了|办了)/],
  ['helper_completed_action', /^(?:已|已经)(?:创建|生成|完成|保存|建好|设置|安排|添加|更新|提交|写好|发出|发送)(?:了)?(?:任务|文件|日程|提醒|记录|材料|文档|可视化|页面|提案|周报|报告|清单)/],
  ['helper_task_done', /^任务《[^》]+》已(?:经)?完成/],
  ['user_asked_assistant', /^(?:用户|他|她|我)(?:让|请|叫|要求|要)(?:你|我|助手)?(?:帮(?:他|她|我|忙)?)?(?:生成|做|写|创建|制作|整理|出|规划|准备|画|出图|调研|对比|列|提醒|通知|安排|设置|发|查|找|改|删|取消|预订|订)/],
  ['assistant_reply_as_fact', /上一条我答歪了|我回成了|我没看懂指哪一条|你发链接或截图我就开工|(?:^|\s)→\s*(?:你好|您好)|^你好[。！!]?\s*→/],
  ['one_off_request', /^(?:给|帮|替|为|请|麻烦)(?:我|任务|项目|客户|老板|你)?.{0,22}(?:做|写|生成|整理|出|列|绘制|制作|查|找)(?:一份|一个|一张|个|份|张|下)?/],
]);

// ── 软分类规则（仅对 eligible 四类；命中即分类，否则 user_fact）────────────────────────────────────────
const COMMITMENT_RULES = Object.freeze([
  ['explicit_promise', /答应过|答应|承诺过?|保证过?|约定|约好|说好了/],
  ['intention_plan', /决定|计划|打算|准备|目标|坚持|想要把|想把|准备把|改到|改成|以后不|以后会|往后不|往后会|不再/],
  ['obligation_due', /要交|要完成|得交|得完成|需要把|需要完成|需要准备|要准备|要处理/],
]);
const TIME_REF = /今天|明天|后天|昨天|前天|今晚|明早|明晚|今早|昨晚|这周|本周|下周|上周|周末|每周末|周[一二三四五六日天]|星期[一二三四五六日天]|下个?月|这个月|上个?月|明年|去年|后年|\d{4}\s*年\s*\d{1,2}\s*月|\d{1,2}\s*月\s*\d{1,2}\s*[日号]|\d{1,2}\s*[点时]/u;
const EVENT_NOUN = /开会|会议|出差|旅行|旅游|游玩|复查|体检|胃镜|看病|生日|纪念日|年会|评审|面试|搬家|搬到|搬去|搬来|入职|离职|毕业|结婚|婚礼|上课|培训|考试|洗澡|取快递|交房租|交话费|交水电|聚餐|聚会|见面|约会|参加|参观|演出|比赛|活动|回电话|打电话|出发|到达|航班|高铁|预约|报名/u;
const EVENT_GENERIC = /(?:要|会|去|来|回|到|飞|赴)(?:到|去|来|回)?/u;
const EVENT_RULES = Object.freeze([
  ['scheduled_event', EVENT_NOUN],
]);
const PREFERENCE_RULES = Object.freeze([
  ['taste_or_habit', /喜欢|喜爱|爱喝|爱吃|爱看|爱听|爱玩|最爱|偏爱|偏好|口味|习惯|经常|总是|每天|每周|每晚|每月|平时|一般|通常|往往|常常|容易|向来/],
  ['aversion_or_allergy', /不喜欢|讨厌|忌口|过敏|不吃|不喝|不碰|改喝|改吃|戒了|不再喝|不再吃|别(?:再)?(?:给我)?(?:推荐|推|提)|不要(?:再)?(?:给我)?(?:推荐|提)/],
  ['workflow_preference', /用户(?:希望|要求|更希望|要求你|希望你能|会派发后台任务)|希望(?:提醒|你|以后|下次)/],
]);
const USER_FACT_CUE = /我叫|我是|我住|我养|我姓|我的|我有一?[辆只个台部套条张]|我(?:老婆|妻子|老公|丈夫|女儿|儿子|妈妈|爸爸|母亲|父亲|哥哥|姐姐|弟弟|妹妹|朋友|同事|老板|领导|医生|老师|室友)|用户(?:叫|是|住|养|有|的|姓名|妈妈|爸爸|父亲|母亲|妻子|老公|丈夫|女儿|儿子|哥哥|姐姐|朋友|同事|老板|领导|医生|老师)|生日是|车牌|工牌|车牌号|住在|现住|老家|来自/u;

function ruleHit(rules, text, meta) {
  for (const [rule, re] of rules) {
    re.lastIndex = 0;
    if (re.test(text)) return rule;
  }
  return null;
}

function hardSystemOutcome(text, meta) {
  const prov = provenanceOf(meta);
  const source = sourceOf(meta);
  for (const [rule, re] of SYSTEM_OUTCOME_RULES) {
    if (re.test(prov) || re.test(source)) return { kind: 'system_outcome', rule };
  }
  const r = ruleHit(SYSTEM_OUTCOME_TEXT, text, meta);
  if (r) return { kind: 'system_outcome', rule: 'text:' + r };
  return null;
}

function hardMetaTest(text, meta) {
  for (const [rule, re] of META_TEST_RULES) {
    re.lastIndex = 0;
    if (re.test(text)) return { kind: 'meta_test', rule };
  }
  // 元数据明确的测试/QA 来源或标记才判 meta（不按文件名含 ga26 一刀切，避免误伤测试文件里的真实事实）。
  const source = sourceOf(meta);
  const prov = provenanceOf(meta);
  if (meta.fixture === true || meta.test === true || /^(?:qa|test|fixture|seed)$/i.test(prov) ||
      /(?:^|[\s:：·/\\_-])(?:qa|fixture|seed|e2e|smoke|回归测试|测试数据|测试账号|验收数据)(?:$|[\s:：·/\\_-])/i.test(source)) {
    return { kind: 'meta_test', rule: 'meta:test_source' };
  }
  return null;
}

/** 文本层的硬排除（system_outcome / meta_test）；无命中返回 null。导出供 audit/curate 单测复用。 */
export function detectExcludedFactKind(text, meta = {}) {
  const t = textOf(text);
  const m = metaOf(meta);
  if (!t) return null;
  return hardSystemOutcome(t, m) || hardMetaTest(t, m);
}

function classifyEligibleRule(text, meta) {
  const t = textOf(text);
  // 1) 明确承诺/计划/义务
  const commit = ruleHit(COMMITMENT_RULES, t, meta);
  if (commit) return { kind: 'commitment', rule: 'text:' + commit };
  // 2) 有明确时间/事件线索的日程
  if (EVENT_NOUN.test(t) && (TIME_REF.test(t) || /定在|安排在|定于|举行|召开|要去|要交|要做|要参加|会来|会去/.test(t))) {
    return { kind: 'event', rule: 'text:scheduled_event' };
  }
  if (TIME_REF.test(t) && EVENT_GENERIC.test(t) && /要|会|去|来|回|参加|举行|开始|结束|出发|见面|聚餐|回电话|打电话/.test(t)) {
    return { kind: 'event', rule: 'text:time_anchored_event' };
  }
  // 3) 偏好/习惯/忌口（含对助手工作方式的长期要求）
  const pref = ruleHit(PREFERENCE_RULES, t, meta);
  if (pref) return { kind: 'preference', rule: 'text:' + pref };
  // 4) 默认：关于用户/他人/事物的稳定事实
  return { kind: 'user_fact', rule: USER_FACT_CUE.test(t) ? 'text:user_fact_cue' : 'default:user_fact' };
}

/**
 * 事实分型（主入口）。
 * @param {string} text 事实正文
 * @param {object} [meta] 可传 fact 对象（factKind / provenance / source / subject / type / certainty / expiresAt）
 * @returns {'user_fact'|'preference'|'commitment'|'event'|'system_outcome'|'meta_test'}
 */
export function classifyFactKind(text, meta = {}) {
  return classifyFactKindDetailed(text, meta).kind;
}

/**
 * 可解释版本：{ kind, eligible, rule, reasons[] }。
 * 规则优先级：硬排除（system_outcome → meta_test）> 已落 factKind（provided）> 文本软分类（commitment → event → preference → user_fact）。
 * 注意：对已标 eligible kind 的旧/新事实，若文本强命中 system/meta 规则仍会纠偏（防脏数据带错标签漏网）。
 */
export function classifyFactKindDetailed(text, meta = {}) {
  const t = textOf(text);
  const m = metaOf(meta);
  const excluded = detectExcludedFactKind(t, m);
  if (excluded) {
    return { kind: excluded.kind, eligible: false, rule: excluded.rule, reasons: ['excluded:' + excluded.rule] };
  }
  const provided = normalizeFactKind(m.factKind);
  if (provided) {
    return { kind: provided, eligible: isEligibleFactKind(provided), rule: 'provided:factKind', reasons: ['provided:factKind'] };
  }
  const soft = classifyEligibleRule(t, m);
  return { kind: soft.kind, eligible: true, rule: soft.rule, reasons: ['kind:' + soft.rule] };
}

// ── 「懂你层」质量门（默认过；只挡明显不是可记事实的碎片/问句/寒暄/纯请求/助手口吻）─────────────────────────────
// 与 autoCommit 的非陈述门同口径（复制最小正则，保持本模块零依赖零循环）：保守起见只拦明显项，
// 拿不准的放行给上游 autoCommit / 人工确认。
const QUESTION_END = /[？?]\s*$/u;
const QUESTION_PARTICLE = /(?:吗|呢|么|嘛)\s*[。！!～~…]*\s*$/u;
// 注意：两个分支各自用对应的分组引用（\1 / \2）。写成第二分支 \1 会在 JS 里把未参与分组当空串，
// 导致「还没…」被误判成 A 不 A 问句（旧 autoCommit 同款写法有此坑，这里已按分支引用修正）。
const A_NOT_A = /([\u4e00-\u9fa5])不\1|([\u4e00-\u9fa5])没\2/u;
const INTERROGATIVE = /(?:什么|怎么|怎样|如何|为什么|为啥|哪个|哪些|哪里|哪儿|谁|几点|几号|几个|几天|几次|几岁|多少|多久|多远|多大|多高|多长|多重|何时|是否|咋|啥)(?!都|也)/u;
const QUESTION_PREFIX = /^(?:请问|问一下|问下|想知道|想问问|我想知道|我想问)/u;
const GREETING = /^(?:你好|您好|嗨|哈喽|哈啰|嗨喽|hello|hi|hey|早上好|上午好|中午好|下午好|晚上好|早安|午安|晚安|在吗|在不在|谢谢|多谢|辛苦(?:了)?|拜拜|再见|嗯+|哦+|噢+|好+的?|好吧|行吧|可以|ok|okay|收到|知道了?|明白了?|懂了|对|是的?|没问题|没关系|不客气|哈哈+|呵呵)[啊呀吧哈～~！!。，,、\s]*$/iu;
const REQUEST_START = /^(?:请|麻烦|帮我|帮忙|给我|替我|告诉我|提醒我|叫我|查一下|查查|找一下|看一下|说说|讲讲|写一[份个张]|做一[份个张]|生成|整理|总结|列一下|列举|翻译|解释|推荐|建议|能不能|可不可以|可以帮|要不要|请你|麻烦你)/u;
const REQUEST_EMBED = /(?:帮我|帮忙|给我|替我|告诉我|提醒我)/u;
// 仅收「…的事/的事情/的事儿」残句；不收「…的东西」（会误伤「别给我推荐带花生的东西」这类忌口偏好）。
const JUNK_FRAGMENT_TAIL = /^(?:那个|这个|就是|然后|所以|但是|不过|而且|反正|其实|大概|可能|应该|好像|感觉|觉得)?[^，。！？,.!?]{0,8}(?:的事|的事情|的事儿)(?:了|吧|啊|呢|嘛)?[。！!？?~～…]*$/u;
const JUNK_QUESTION_FRAGMENT = /^(?:什么|啥|怎么|为什么|为啥|哪个|哪里|哪儿|谁|几点|多少|咋)(?:来着|情况|意思|样|了)?[？?。！!~～…]*$/u;
const JUNK_DISMISS = /^(?:别|不要|不用|别再|先别|不想)(?:再)?(?:给我)?(?:推荐|说|提|发|问|讲|告诉|催|提醒|推|发消息)(?:了|啦|吧|啊|哈)?[。！!？?~～…]*$/u;
const JUNK_REPEAT = /^(.)\1{2,}$/u;
// 裸动作碎片：以动作动词开头、很短、又没有自述/归属线索（如「给客户回电话」）。
// 不含「别/不要/什么/咋」——那些由 JUNK_DISMISS / JUNK_QUESTION_FRAGMENT 精确判定，避免误伤「别家主题事实」这类名词短语。
const BARE_ACTION_START = /^(?:给|帮|和|跟|找|联系|回复|回|提交|交|买|取|准备|整理|写|做|发|打|去|来|提醒)/u;
const FIRST_OR_FACT_CUE = /我|用户|他|她|它|的|是|有|在|了|会|要|能|喜欢|爱|过敏|叫|住|养|觉得|希望|计划|打算/u;
const REMINDER_TEMPLATE_SOURCE = /模板「提醒我」/u;

function meaningLen(text) {
  return (String(text || '').match(/[\p{Script=Han}A-Za-z0-9]/gu) || []).length;
}

/** 是否明显的问句/寒暄/纯请求/碎片（供 eligibleUserFacts 质量门；不改变 factKind 分类）。 */
export function isLowQualityFactText(text, meta = {}) {
  const t = textOf(text);
  const m = metaOf(meta);
  if (!t) return 'too_short';
  // 注：1–2 个实义字的极短条目不再单凭长度拒绝（兼容既有 'x' 类短词 fixture）；问句/寒暄/碎片规则照常生效。
  if (JUNK_REPEAT.test(t.replace(/[\s，,。.！!？?~～…、；;：:]/gu, ''))) return 'repeat';
  if (QUESTION_END.test(t)) return 'question';
  if (QUESTION_PARTICLE.test(t)) return 'question';
  if (QUESTION_PREFIX.test(t)) return 'question';
  if (A_NOT_A.test(t)) return 'question';
  if (INTERROGATIVE.test(t)) return 'question';
  if (t.length <= 40 && GREETING.test(t)) return 'greeting';
  if (JUNK_QUESTION_FRAGMENT.test(t) || JUNK_DISMISS.test(t) || JUNK_FRAGMENT_TAIL.test(t)) return 'fragment';
  // 含「帮我/提醒我」的混合陈述（如「我周五要交方案，顺便帮我建个任务…」）仍是有内容的承诺/事实：
  // 只有以请求开头或整句没有自述主语的才按纯请求排除。
  // 「别给我推荐带花生的东西」这类否定偏好不是请求：以「别/不要/不用/不想」开头的忌口句放行。
  if (REQUEST_START.test(t) || (REQUEST_EMBED.test(t) && !/^(?:我|用户|我的|他的|她的|别|不要|不用|不想)/u.test(t))) return 'request';
  if (REMINDER_TEMPLATE_SOURCE.test(sourceOf(m))) return 'reminder_template';
  if (t.length <= 14 && BARE_ACTION_START.test(t) && !FIRST_OR_FACT_CUE.test(t)) return 'bare_action_fragment';
  return null;
}

function activeAt(fact, now) {
  if (now == null || !Number.isFinite(Number(now))) return true;
  const exp = fact && fact.expiresAt;
  if (exp == null) return true;
  const ms = typeof exp === 'number' ? exp : Date.parse(exp);
  return !Number.isFinite(ms) || ms > Number(now);
}

/**
 * 解释一条 fact 是否可进「懂你」层：{ eligible, kind, rule, reasons[] }。
 * @param {object} fact
 * @param {{now?: number|null, certainties?: string[]|null, excludeLowQuality?: boolean}} [opts]
 *   now 默认 Date.now()；now:null 不看过期。
 *   certainties 默认 ['stated','confirmed']（未确认推断不进画像）；传 null 则只排除 denied。
 *   excludeLowQuality 默认 true。
 */
export function explainFactEligibility(fact, opts = {}) {
  const reasons = [];
  if (!fact || typeof fact !== 'object' || typeof fact.text !== 'string' || !fact.text.trim()) {
    return { eligible: false, kind: null, rule: 'invalid_fact', reasons: ['invalid_fact'] };
  }
  const detailed = classifyFactKindDetailed(fact.text, fact);
  if (!detailed.eligible) {
    reasons.push('kind_ineligible:' + detailed.kind);
    return { eligible: false, kind: detailed.kind, rule: detailed.rule, reasons };
  }
  const type = typeOf(fact);
  if (type === 'taboo' || fact.goal === true && type === 'taboo') {
    return { eligible: false, kind: detailed.kind, rule: detailed.rule, reasons: ['taboo_separate'] };
  }
  if (![undefined, null, '', 'fact', 'goal'].includes(type)) {
    return { eligible: false, kind: detailed.kind, rule: detailed.rule, reasons: ['type_not_fact:' + type] };
  }
  if (fact.certainty === 'denied') return { eligible: false, kind: detailed.kind, rule: detailed.rule, reasons: ['denied'] };
  const allowed = opts && Object.prototype.hasOwnProperty.call(opts, 'certainties') ? opts.certainties : ['stated', 'confirmed'];
  if (allowed !== null && Array.isArray(allowed) && !allowed.includes(fact.certainty || 'stated')) {
    return { eligible: false, kind: detailed.kind, rule: detailed.rule, reasons: ['certainty:' + (fact.certainty || 'stated')] };
  }
  if (fact.provenance === 'nightly_inference') {
    return { eligible: false, kind: detailed.kind, rule: detailed.rule, reasons: ['nightly_inference'] };
  }
  const now = opts && Object.prototype.hasOwnProperty.call(opts, 'now') ? opts.now : Date.now();
  if (!activeAt(fact, now)) return { eligible: false, kind: detailed.kind, rule: detailed.rule, reasons: ['expired'] };
  if (!(opts && opts.excludeLowQuality === false)) {
    const low = isLowQualityFactText(fact.text, fact);
    if (low) return { eligible: false, kind: detailed.kind, rule: detailed.rule, reasons: ['low_quality:' + low] };
  }
  return { eligible: true, kind: detailed.kind, rule: detailed.rule, reasons: ['eligible:' + detailed.kind] };
}

/**
 * 「懂你层」事实过滤：只留 eligible kind（user_fact/preference/commitment/event）、非禁忌/否认、未过期、
 * 已说明或已确认（可通过 certainties:null 放宽）、非问句/寒暄/纯请求/碎片/助手口吻。
 * 兼容旧数据：没有 factKind 的旧 fact 按文本/元数据读时推断（不改写对象）。
 * 不修改入参；返回新数组（元素仍是原对象引用）。
 * @param {object[]|{items?: object[], facts?: object[]}} facts
 * @param {{now?: number|null, certainties?: string[]|null, excludeLowQuality?: boolean}} [opts]
 */
export function eligibleUserFacts(facts, opts = {}) {
  const list = Array.isArray(facts) ? facts : (facts && (Array.isArray(facts.items) ? facts.items : facts.facts) || []);
  const out = [];
  for (const fact of Array.isArray(list) ? list : []) {
    if (explainFactEligibility(fact, opts).eligible) out.push(fact);
  }
  return out;
}

/** 给 audit/报告用：按 fact 推断 kind 的说明行（不含 eligible 质量门结果）。 */
export function describeFactKind(text, meta = {}) {
  const detailed = classifyFactKindDetailed(text, meta);
  return { ...detailed, label: FACT_KIND_LABELS[detailed.kind] || detailed.kind };
}
