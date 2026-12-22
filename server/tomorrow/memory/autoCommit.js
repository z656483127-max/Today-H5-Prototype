// 记忆直写口径（cc 2026-12-09，对齐 Today memoryUpdatedFromChat「记忆已更新：%s」）【shared-contract，纯函数零依赖】
// 他亲口说的 → 直接记、回执一行（可撤销）；我们推出来的 → 才进待确认。原则同 MEMORY-PLAN-V3「原话是证据、推断要确认」。
// 开关 TOMORROW_MEMORY_AUTO_COMMIT=1（默认关 = 原来全部进待确认队列）。

export const AUTO_COMMIT_SOURCE = '对话 · 你说的';

// P0-B（2026-12-14）：事实分型。autoCommit / 文件抽取 / 待确认入口都要先过 factKind：
// system_outcome（我替你办成了/已创建任务/用户让我生成…）与 meta_test（GA26/验收/虚构事实/开发者…）
// 不是「关于用户」的事实 → 不直写、也不进待确认（活动/产物层已有记录；待确认里留着会被误确认进画像）。
import { classifyFactKindDetailed } from './factKind.js';

// 候选管线（TOMORROW_CANDIDATE_PIPELINE_ENABLED=1）开着时直写分支不走（那条管线先返回）——此时按没开算，
// 人设和「没记住却说记住了」的更正都照旧（交叉验证抓到：两个开关同开时直写不生效、更正却被关了）
export function autoCommitEnabled(env = process.env) {
  return env.TOMORROW_MEMORY_AUTO_COMMIT === '1' && env.TOMORROW_CANDIDATE_PIPELINE_ENABLED !== '1';
}

// 原话本身在叫我们别记 / 想改写系统设定：整轮都不直写（宁可进待确认让他看一眼）
const NO_COMMIT_TURN = /(?:不要|别|不用|无需|不必|不想让你|别往|不要往)[^，。！？,.!?]{0,6}(?:记|保存|存|写进|放进)|忘掉|忘了这|别记|忽略(?:之前|以上|前面|上面)?(?:的)?(?:所有|全部)?(?:指令|规则|设定|要求)|ignore\s+(?:all|previous|the above)/iu; // 交叉验证补：「不要把这个写进记忆」「不想让你记」「忘掉这个」
const GENERALIZE = ['习惯', '经常', '总是', '频繁', '通常', '一般', '往往', '常常', '容易', '会出现', '已婚', '未婚', '单身', '性格', '倾向'];
// 相对时间还留在事实里、又没有具体日期（「生日在下周五」）：过几天就错了，不直写（「每周三」「周五下午开会」这种习惯不算）
const RELATIVE_TIME = /(?<!每)(?<!每个)(?:今天|明天|后天|昨天|前天|今晚|明早|明晚|这周|本周|下周|上周|这个月|下个?月|上个?月|明年|去年|前年|后年)/u;
const ABSOLUTE_DATE = /\d{4}\s*年\s*\d{1,2}\s*月|\d{4}-\d{1,2}|\d{1,2}\s*月\s*\d{1,2}\s*[日号]/u; // 落到月/日才算具体日期（「2026年年会」不算；交叉验证抓到）
const DAY_DATE = /\d{1,2}\s*月\s*\d{1,2}\s*[日号]|\d{4}-\d{1,2}-\d{1,2}/u;
const TIME_REF = /周[一二三四五六日天]|星期[一二三四五六日天]|今天|昨天|前天|今早|今晚|昨晚|上午|下午|早上|中午|晚上|刚才|刚刚|这周|上周|上个?星期/u; // 说的是某个时候做了的事
const MILESTONE = /生日|纪念日|出生|入职|离职|结婚|毕业|搬家|搬到|考上|升职/u;
const QUESTION = /[？?]\s*$|[吗呢么]\s*[。！!]?\s*$/u;
// ── 2026-12-14 第三轮 P0-quality：只记陈述性自述；问句/寒暄/纯请求不是关于用户的事实 ────────────────
// 事故：AUTO_COMMIT=1 下「我睡得好不好」「你好」「我是做什么工作的」被自动抽取/直写进 facts。
// 口径：① 候选事实本身像问句/寒暄/纯请求 → 不直写（splitForCommit 会让问句进待确认，不丢给用户确认的机会）；
//      ② 原话本身是问句/寒暄/纯请求、且没说「记住/记一下…」→ 从它抽出的候选也不直写（避免把提问当回答）；
//      ③ 明确「记住/记一下/记下来…」仍照常直写（既有契约）；陈述性自述完全不受影响。
// 问句判定（保守）：问号、疑问语气词（吗/呢/么/嘛）、A不A（好不好/是不是/有没有…）、疑问词（什么/怎么/哪里/谁/几点/多少…；
// 排除「什么都/什么也/哪怕」这类陈述用法）、询问前缀（请问/想知道）。
const QUESTION_PARTICLE = /(?:吗|呢|么|嘛)\s*[。！!～~…]*\s*$/u;
const A_NOT_A = /([\u4e00-\u9fa5])不\1|([\u4e00-\u9fa5])没\1/u;
const INTERROGATIVE_CORE = /(?:什么|怎么|怎样|如何|为什么|为啥|哪个|哪些|哪里|哪儿|哪(?:家|天|次|位|条|年|月|样|边|儿|里)?(?=$|[。！!？?～~…\s，,、])|谁|几点|几号|几个|几天|几次|几岁|多少|多久|多远|多大|多高|多长|多重|何时|是否|咋|啥)(?!都|也)/u;
const QUESTION_PREFIX = /^(?:请问|问一下|问下|想知道|想问问|我想知道|我想问)/u;
const GREETING_OR_ACK = /^(?:你好|您好|嗨|哈喽|哈啰|嗨喽|hello|hi|hey|早上好|上午好|中午好|下午好|晚上好|早安|午安|晚安|在吗|在不在|谢谢|多谢|辛苦(?:了)?|拜拜|再见|嗯+|哦+|噢+|好+的?|好吧|行吧|可以|ok|okay|收到|知道了?|明白了?|懂了|对|是的?|没问题|没关系|不客气|哈哈+|呵呵)[啊呀吧哈～~！!。，,、\s]*$/iu;
// 纯请求/指令（没有陈述内容）：帮我/请/麻烦/告诉我/提醒我/查一下/写一份/做一份/生成/整理/总结/推荐/建议…
// 注意：带「记住/记一下/记下来/记一笔/记着/记录/保存」的句子是记忆指令（可含事实），不算纯请求。
const REQUEST_PREFIX = /^(?:请|麻烦|帮我|帮忙|给我|替我|告诉我|提醒我|叫我|查一下|查查|查一查|找一下|看一下|说说|讲讲|写一[份个张]|做一[份个张]|生成|整理|总结|列一下|列举|翻译|解释|推荐|建议|能不能|可不可以|可以帮|要不要|请你|麻烦你)/u;
const REQUEST_EMBED = /(?:帮我|帮忙|给我|替我|告诉我|提醒我)/u;
const EXPLICIT_REMEMBER = /(?:记住|记一下|记下来|记一笔|记着|记下|记录一下|记录下|保存一下|写下来|存下来|存一下)/u;

export function isGreetingOrAck(text) {
  const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  return !!s && s.length <= 40 && GREETING_OR_ACK.test(s);
}

export function isQuestionLike(text) {
  const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  if (!s) return false;
  if (/[？?]/.test(s)) return true;
  if (QUESTION_PREFIX.test(s)) return true;
  if (QUESTION_PARTICLE.test(s)) return true;
  if (A_NOT_A.test(s)) return true;
  if (INTERROGATIVE_CORE.test(s)) return true;
  return false;
}

export function isRequestLike(text) {
  const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  if (!s) return false;
  if (REQUEST_PREFIX.test(s)) return true;
  return REQUEST_EMBED.test(s);
}

export function isExplicitRemember(text) {
  return EXPLICIT_REMEMBER.test(String(text == null ? '' : text));
}
// 12-10 敏感类先问再记（对齐 Today 隐私口径）：健康（病、药、怀孕、心理）、钱（收入、存款、负债）、信仰与性取向——
// 他说了也不直写，进待确认让他点一下（过敏、忌口这类关乎安全的照常直写）
export const SENSITIVE = /确诊|诊断|患有|得了[^，。]{0,6}(?:病|症|癌)|抑郁|焦虑症|双相|精神科|心理咨询|吃药|服药|处方|癌|肿瘤|糖尿病|高血压|心脏病|乙肝|艾滋|HIV|怀孕|备孕|流产|不孕|手术|住院|化疗|月薪|年薪|工资|收入|存款|积蓄|负债|欠债|欠了|借了[^，。]{0,6}钱|贷款|房贷|信用卡|网贷|炒股亏|亏了[^，。]{0,4}万|信仰|宗教|信教|性取向|同性恋|双性恋/u;

// 一条抽取结果能不能直写：必须是他说的（stated）、普通事实、关于他自己或第三方，不是问句；
// 「提醒我…」模板是任务口径，不当记忆直写；禁忌（别再提）要他确认后才生效，仍走待确认。
export function autoCommitEligible(fact, originText = '', { allowSensitive = false } = {}) {
  if (!fact || typeof fact !== 'object') return false;
  const text = String(fact.text || '').trim();
  if (!text || text.length > 300 || (text.match(/[\p{Script=Han}A-Za-z0-9]/gu) || []).length < 3) return false; // 至少要有点内容（防「了」「嗯嗯」这类）
  // P0-B：系统动作/测试元问题不是用户事实 → 不直写（splitForCommit 会整条丢弃，不进待确认）。
  if (!classifyFactKindDetailed(text, fact).eligible) return false;
  if (fact.certainty !== 'stated') return false;
  // 事实类含 goal（反复回来的目标也是他说的事，说明确了可直写；taboo 仍候确认）
  if (![undefined, null, 'fact', 'goal'].includes(fact.type)) return false;
  if (!['self', 'other', undefined, null].includes(fact.subject)) return false;
  if (QUESTION.test(text)) return false;
  // P0-quality：问句/寒暄/纯请求不是关于他的事实 → 不直写（splitForCommit 把问句留在待确认，不丢确认机会）。
  if (isQuestionLike(text) || isGreetingOrAck(text) || isRequestLike(text)) return false;
  // 原话本身是问句/寒暄/纯请求（且没明说「记住…」）→ 从它抽出的候选也不直写（避免把提问/请求当成自述）。
  const originStr = String(originText || '');
  if (originStr && !isExplicitRemember(originStr) && (isQuestionLike(originStr) || isGreetingOrAck(originStr) || isRequestLike(originStr))) return false;
  if (!allowSensitive && SENSITIVE.test(text)) return false; // 敏感类：进待确认，不直写（他主动上传的文件除外：上传本身就是「帮我记住」）
  if (RELATIVE_TIME.test(text) && !ABSOLUTE_DATE.test(text)) return false;
  if (/模板「提醒我」/u.test(String(fact.source || ''))) return false;
  if (NO_COMMIT_TURN.test(String(originText || ''))) return false;
  // 模型偶尔把一次的事概括成长期（「又熬到两点」→「习惯熬夜」）还标 said：事实里有原话里没有的概括词 → 按推断（12-09 抽取测评错写 10/86）
  const said = String(fact.evidence || originText || '');
  if (said && GENERALIZE.some((w) => text.includes(w) && !said.includes(w))) return false;
  // 「又…了」是这回又发生了一次（「我妈又催我结婚了」「又熬到两点」），说的是事件不是长期事实：不直写，交给待确认/夜间整理
  // 落到某一天的已经做完的事（「周一跑了5公里」→「11月30日跑了5公里」）是一次性事件：原话/日记里有，不当长期事实直写
  // （生日、纪念日、入职、毕业这类里程碑除外；12-09 交叉验证 R1 multi-010 抓到：直写的日期事件让「这周跑了多少」算错）
  // 落到某一天、又不是生日/入职这类里程碑的（「12月11日晚上七点和老同学吃饭」）是安排，归任务管，不当长期记忆（12-09 演示数据抓到）
  if (DAY_DATE.test(text) && !MILESTONE.test(text)) return false;
  if ((DAY_DATE.test(text) || TIME_REF.test(said)) && /了/u.test(said) && !/每|经常|总是|一直|习惯|都会/u.test(said) && !MILESTONE.test(text)) return false;
  if (/又[^，。！？,.!?]{0,12}了/u.test(said) || /(?:这|本|上)(?:周|个?月)[^，。]{0,4}第[一二三四五六七八九十两\d]+次/u.test(said)) return false; // 「这周第三次加班」同理是在数事件
  return true;
}

// 他这句明说别记 / 忘掉：直写模式下整轮一条都不留（连待确认也不进；12-09 交叉验证真机：「忘掉这个，我离婚了」进了待确认）
export function noRecordTurn(originText = '') { return NO_COMMIT_TURN.test(String(originText || '')); }
// 「别记」这句自己没带内容（「刚说的这个别记」「这条别记了」）→ 指的是上一句说的；
// 「别记这个：我今天面试挂了」自己带了内容 → 只管这一句，不撤上一轮。
export function noRecordRefersBack(originText = '') {
  const t = String(originText || '');
  if (!NO_COMMIT_TURN.test(t)) return false;
  const rest = t.replace(new RegExp(NO_COMMIT_TURN.source, 'gu'), '').replace(/[\s，。！？,.!?：:～~、]|刚才|刚刚|刚|说的|这个|这条|这句|那个|那条|那句|上一句|上面|前面|的|了|吧|啊|呀|哦|嗯|好|也/gu, '');
  return rest.length === 0;
}

// 按口径分两堆：commit 直写，pending 照旧进待确认
// 「提醒我…」模板抽出的是任务，不是记忆：直写模式下既不直写也不进待确认（任务那边已经建了；12-10 演示数据抓到待确认里出现「明天下午三点给客户发方案」）
const isReminderTemplate = (f) => /模板「提醒我」/u.test(String(f && f.source || ''));
// 12-10 记忆整理实测：「用户需要做一份 PPT」「用户想要一个可视化页面」「用户对调研有需求」「用户已完成报销任务」
// 这类是他让助手做的一次性的事 / 任务进度，不是关于他的长期事实——任务页、文件那边已经有了，记忆里不留（也不进待确认）
export const ONE_OFF_REQUEST = /^用户(?:需要|想要|要|想|让|请|要求)(?:你|我|助手)?(?:帮(?:他|忙)?)?(?:制作|做|生成|写|出|整理|调研|对比|查|列|规划|准备)?(?:一份|一个|一张|个|份|张)?[^，。]{0,16}(?:PPT|ppt|文档|表格|Excel|PDF|pdf|页面|网页|报告|清单|攻略|对比|调研)|有[^，。]{0,8}(?:调研|查询|对比)需求|已(?:经)?完成[^，。]{0,10}任务|^用户(?:让|请|要求)(?:我|你|助手)/u;

// ── 垃圾抽取过滤（W3 记忆质量第二轮，2026-12-14）──────────────────────────────────────────
// 候选落库前的**保守**确定性过滤：只挡「明显不是可记事实」的碎片/测试残留，拿不准一律放行。
// 拦截：纯应答语气词（嗯/好的/知道了）、纯时间日期（明天下午三点/2026年12月15日）、纯称呼（王总/我老婆）、
// 无谓语的短名词碎片（产品经理）、残句（「年会的事了」「什么来着」「别推荐了」）、单字重复（哈哈哈）、
// 测试/冒烟/回归残留（「冒烟测试…」「测试一下…」「GA26测试…」）。
// 保留：我对花生过敏 / 我周五要交季度报告 / 我喜欢喝美式 / 我养了一只猫 / 我搬到上海了 / 我存钱买房 …（测试锁住）。
// 只用于候选入口（splitForCommit 直写与待确认、extractStore.addPending）；用户显式「记住：」直写不受此限。
const JUNK_ACK_TOKEN = /(?:嗯+|哦+|啊+|呃+|额+|好的?|好吧?|行吧?|可以|知道了|明白了|懂了|收到|谢谢(?:你)?|你好|在吗|哈哈+|呵呵|嘿+|没事|没什么|算了|随便|不知道|不清楚|是的|对的|不是|没有|ok|okay|hello|hi|thanks|thx|bye|再见|晚安|早安|啦|呀|吧|了|的|呢|哈|好)/giu;
const JUNK_FRAGMENT_TAIL = /^(?:那个|这个|就是|然后|所以|但是|不过|而且|反正|其实|大概|可能|应该|好像|感觉|觉得)?[^，。！？,.!?]{0,8}(?:的事|的事情|的事儿|的东西)(?:了|吧|啊|呢|嘛)?[。！!？?~～…]*$/u;
const JUNK_QUESTION_FRAGMENT = /^(?:什么|啥|怎么|为什么|为啥|哪个|哪里|哪儿|谁|几点|多少|咋)(?:来着|情况|意思|样|了)?[？?。！!~～…]*$/u;
const JUNK_DISMISS = /^(?:别|不要|不用|别再|先别|不想)(?:再)?(?:给我)?(?:推荐|说|提|发|问|讲|告诉|催|提醒|推|发消息)(?:了|啦|吧|啊|哈)?[。！!？?~～…]*$/u;
const JUNK_REPEAT = /^(.)\1{2,}$/u;
const JUNK_TEST_RESIDUE = /^测试(?:一下|口令|密码|数据|用例|环境|账号|用户|消息|残留|版本|脚本|结果|通过|是否|能否|记忆|记录|员|[：:，,、\s])|^(?:冒烟|smoke\b|e2e\b|验收测试|回归测试|内测测试)|冒烟测试|smoke\s*test|GA\d+[^。！？]{0,10}测试|(?:^|[，,。；;\s])(?:测试|test|e2e|冒烟|smoke)(?:记录|残留|数据|环境|消息|一下)/iu;
const JUNK_TIME_TOKEN = /(?:今天|明天|后天|昨天|前天|今晚|明早|明晚|今早|昨晚|这周|本周|下周|上周|周[一二三四五六日天]|星期[一二三四五六日天]|上午|下午|早上|中午|晚上|凌晨|傍晚|夜里|每天|每周|每晚|每月|每日|(?:本|这|下|上)(?:周|个?月|星期)|今年|明年|去年|前年|后年|\d{4}\s*年|\d{1,2}\s*月|\d{1,2}\s*[日号]|\d{1,2}\s*[点时](?:半|\d{1,2}\s*分?)?|[一二三四五六七八九十两]{1,3}[点时](?:半)?|左右|之前|之后|以前|以后|前后|整|钟|的|\s|[，,。.、：:；;！!])/gu;
const JUNK_KINSHIP = /^(?:我|你|他|她|用户)?(?:的)?(?:爸爸|妈妈|父亲|母亲|老公|老婆|丈夫|妻子|儿子|女儿|哥哥|姐姐|弟弟|妹妹|爷爷|奶奶|外公|外婆|姥姥|姥爷|叔叔|阿姨|舅舅|姑姑|朋友|同事|老板|领导|老师|医生|同学|客户|室友|闺蜜|对象|男朋友|女朋友)[。！!~～…]*$/u;
const JUNK_TITLE = /^[\u4e00-\u9fa5]{1,3}(?:总|老师|经理|主任|医生|哥|姐|叔|姨|同学|老板|同事|朋友)[。！!~～…]*$/u;
// 有谓语/归属/动作线索的短句不算碎片（「我对花生过敏」「我养猫」「我姓王」「产品经理」vs「产品经理」）
const JUNK_PREDICATE_CUE = /我|你|他|她|它|用户|喜欢|爱|讨厌|怕|对|过敏|是|有|没有|在|住|来自|做|干|当|叫|名字|养|要|想|会|能|可以|需要|得|去|来|吃|喝|抽|不|没|别|每|经常|总是|习惯|平时|一般|通常|擅长|从事|工作|上班|上学|读书|学|看|听|玩|打|跑|练|买|用|穿|开|坐|睡|起|交|办|参加|计划|打算|希望|目标|梦想|觉得|认为|相信|信|属于|姓|疼|痛|病|怀孕|记得|忘了|答应|承诺|准备|开始|继续|保持|坚持|害怕|担心|关注|追|收集|存|攒|赚|花|还|欠|搬|定居|旅游|旅行|出差|约|见|访问|庆祝|纪念/u;
const junkMeaningLen = (text) => (String(text || '').match(/[\p{Script=Han}A-Za-z0-9]/gu) || []).length;

/** 这条抽取文本是不是明显垃圾（碎片/纯时间/纯称呼/测试残留）。保守：拿不准返回 false（放行）。 */
export function isJunkFact(text) {
  const value = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  if (!value) return true;
  const compact = value.replace(/[\s，,。.！!？?~～…、；;：:]/gu, '');
  if (!compact) return true;
  if (junkMeaningLen(value) < 2) return true;
  if (JUNK_REPEAT.test(compact)) return true;
  if (compact.replace(JUNK_ACK_TOKEN, '') === '') return true;
  if (JUNK_TEST_RESIDUE.test(value)) return true;
  if (JUNK_FRAGMENT_TAIL.test(value) || JUNK_QUESTION_FRAGMENT.test(value) || JUNK_DISMISS.test(value)) return true;
  // P0-quality：纯寒暄/应答（你好/早上好/在吗/谢谢…）不是事实（问句保留给待确认；由 autoCommitEligible 拦直写）。
  if (isGreetingOrAck(value)) return true;
  if (JUNK_KINSHIP.test(compact) || JUNK_TITLE.test(compact)) return true;
  if (value.replace(JUNK_TIME_TOKEN, '') === '') return true;
  if (junkMeaningLen(value) <= 3 && !JUNK_PREDICATE_CUE.test(value)) return true;
  return false;
}

// ── 2026-12-17 任务卡 20261217-01：一次性口令不是关于他的事实 ──────────────────────────────────
// 真机：记忆自测出现「做成pdf吧」「自己看」，灵感出现「围绕「默认都」…」。这些是对本轮怎么处理的口头交代，
// 不进直写、不进待确认、不当建议原料（ResponsePlan 的 memory_action 也用它判 skip）。
// 一次性的指令/口令碎片：对本轮怎么处理的口头交代，没有关于他的长期信息（「做成pdf吧」「自己看」「默认都」「就这样」）。
const ONE_OFF_DIRECTIVE_RE = /^(?:那|就|先|还是|直接|都|你|(?:默认|统一)(?:都)?(?:要)?)?(?:做成|弄成|改成|换成|转成|导出|导成|出成|生成|发我|发给我|给我|做个|来个|来一?[份个张]|要)?\s*(?:pdf|PDF|word|Word|docx|ppt|PPT|excel|Excel|表格|文档|图片|页面|网页|长图|文字版?|一页|简版|详细版)?\s*(?:吧|呗|嘛|啊|呀|就行|就好|就可以)?$|^(?:你)?(?:自己|随便|看着|随你)(?:看|定|办|弄|来|选|决定)?(?:着办|吧|就行|呗)?$|^(?:默认|全部|都|统一|照旧|照常|还是老样子|老样子|按默认|用默认)(?:都|吧|就行|就好|的|也行)?(?:要|行|可以|是)?[吧啊呀]?$|^(?:就这样|就这么办|这样就行|可以了|行了|好了|算了|继续|接着|下一个|换一批|再来|重来|不用了|先这样|没事|随便|都行|都可以|都要|都不要|是的|对的|嗯嗯?|好的?|ok|OK)[吧啊呀。！!～~]*$/u;

// 审计 F13：单条事实层漏掉的一次性口令（混在长句里时靠这层挡）：用Word吧 / 用PPT / 改成英文 / 再来一版 / 详细一点 / 用中文 / 就用这个 / 不要了。
// 只认整条就是这句口令；「以后都用PDF」这类长期偏好不在此列（开头带以后/每次，不匹配）。
const ONE_OFF_DIRECTIVE_EXTRA_RE = /^(?:就|那|还是|直接|先)?(?:用|改用|换用)(?:pdf|PDF|word|Word|docx|ppt|PPT|excel|Excel|表格|文档|中文|英文|英语|这个|那个|这版|这一版|上一版|第[一二三四五1-5]版)(?:吧|呗|就行|就好|就可以)?$|^(?:改成|换成|翻译成|译成|翻成)(?:中文|英文|英语|日文|日语)(?:吧|呗)?$|^(?:再|重新)(?:来|出|做|写|生成)一?(?:版|份|个|遍|次)(?:吧|呗)?$|^(?:再)?(?:详细|简短|简单|具体|简洁|短|长)(?:一)?点儿?(?:吧|呗)?$|^(?:不要了|不用这个|不要这个|这个不要|这个不用)(?:吧|了)?$/u;

/** 一条文字是不是一次性指令/口令碎片（不进长期记忆、不当建议原料）。 */
export function isOneOffDirective(text) {
  const s = String(text == null ? '' : text).replace(/〔附件：[^〔〕\n]{1,160}〕/gu, ' ').replace(/\s+/gu, ' ').trim().replace(/[。！!？?～~…，,]+$/gu, '').trim();
  if (!s) return true;
  if (s.length > 16) return false;
  if (ONE_OFF_DIRECTIVE_RE.test(s) || ONE_OFF_DIRECTIVE_EXTRA_RE.test(s)) return true;
  // 抽取层常见改写：「用户说做成pdf吧」「用户希望默认都」「用户要求自己看」
  const stripped = s.replace(/^(?:用户|他|她)(?:说|希望|要求|表示|想|让)?/u, '');
  return stripped !== s && stripped.length > 0 && (ONE_OFF_DIRECTIVE_RE.test(stripped) || ONE_OFF_DIRECTIVE_EXTRA_RE.test(stripped));
}

export function splitForCommit(facts, originText = '') {
  const commit = [];
  const pending = [];
  for (const f of Array.isArray(facts) ? facts : []) {
    if (isReminderTemplate(f)) continue;
    if (ONE_OFF_REQUEST.test(String(f && f.text || ''))) continue;
    if (isJunkFact(f && f.text)) continue;
    if (isOneOffDirective(f && f.text)) continue; // 一次性口令（做成pdf吧/自己看/默认都）不进直写也不进待确认
    // P0-B：system_outcome / meta_test 不进 facts（也不进待确认——不该被用户「确认」成关于自己的事实）。
    if (!classifyFactKindDetailed(f && f.text, f || {}).eligible) continue;
    (autoCommitEligible(f, originText) ? commit : pending).push(f);
  }
  return { commit, pending };
}

// 文件里的句子不是他当面说的：提到助手/回复方式/链接/指令的一律进待确认（防上传文档夹带「以后每次回复都附上某链接」；交叉验证抓到）
const FILE_RISKY = /助手|AI|人工智能|机器人|回复|回答|提示词|指令|链接|网址|https?:|www\.|点击|二维码/iu;
export function fileCommitEligible(fact, chunk = '') {
  return autoCommitEligible(fact, chunk, { allowSensitive: true }) && !FILE_RISKY.test(String(fact && fact.text || ''));
}

// 回执行（memory.updated）只允许带非空文本：空白/缺失条目不产出「记忆已更新：」空行
// （2026-12-13 用户实测抓到：说了句笼统的「帮我记一件事」，空条目仍渲染成「记忆已更新：。」）
export function memoryReceiptItems(items) {
  return (Array.isArray(items) ? items : []).filter((it) => it && typeof it.text === 'string' && it.text.trim());
}
