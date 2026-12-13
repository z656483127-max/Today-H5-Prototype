// 记忆直写口径（cc 2026-12-09，对齐 Today memoryUpdatedFromChat「记忆已更新：%s」）【shared-contract，纯函数零依赖】
// 他亲口说的 → 直接记、回执一行（可撤销）；我们推出来的 → 才进待确认。原则同 MEMORY-PLAN-V3「原话是证据、推断要确认」。
// 开关 TOMORROW_MEMORY_AUTO_COMMIT=1（默认关 = 原来全部进待确认队列）。

export const AUTO_COMMIT_SOURCE = '对话 · 你说的';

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
// 12-10 敏感类先问再记（对齐 Today 隐私口径）：健康（病、药、怀孕、心理）、钱（收入、存款、负债）、信仰与性取向——
// 他说了也不直写，进待确认让他点一下（过敏、忌口这类关乎安全的照常直写）
export const SENSITIVE = /确诊|诊断|患有|得了[^，。]{0,6}(?:病|症|癌)|抑郁|焦虑症|双相|精神科|心理咨询|吃药|服药|处方|癌|肿瘤|糖尿病|高血压|心脏病|乙肝|艾滋|HIV|怀孕|备孕|流产|不孕|手术|住院|化疗|月薪|年薪|工资|收入|存款|积蓄|负债|欠债|欠了|借了[^，。]{0,6}钱|贷款|房贷|信用卡|网贷|炒股亏|亏了[^，。]{0,4}万|信仰|宗教|信教|性取向|同性恋|双性恋/u;

// 一条抽取结果能不能直写：必须是他说的（stated）、普通事实、关于他自己或第三方，不是问句；
// 「提醒我…」模板是任务口径，不当记忆直写；禁忌（别再提）要他确认后才生效，仍走待确认。
export function autoCommitEligible(fact, originText = '', { allowSensitive = false } = {}) {
  if (!fact || typeof fact !== 'object') return false;
  const text = String(fact.text || '').trim();
  if (!text || text.length > 300 || (text.match(/[\p{Script=Han}A-Za-z0-9]/gu) || []).length < 3) return false; // 至少要有点内容（防「了」「嗯嗯」这类）
  if (fact.certainty !== 'stated') return false;
  // 事实类含 goal（反复回来的目标也是他说的事，说明确了可直写；taboo 仍候确认）
  if (![undefined, null, 'fact', 'goal'].includes(fact.type)) return false;
  if (!['self', 'other', undefined, null].includes(fact.subject)) return false;
  if (QUESTION.test(text)) return false;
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

// 按口径分两堆：commit 直写，pending 照旧进待确认
// 「提醒我…」模板抽出的是任务，不是记忆：直写模式下既不直写也不进待确认（任务那边已经建了；12-10 演示数据抓到待确认里出现「明天下午三点给客户发方案」）
const isReminderTemplate = (f) => /模板「提醒我」/u.test(String(f && f.source || ''));
// 12-10 记忆整理实测：「用户需要做一份 PPT」「用户想要一个可视化页面」「用户对调研有需求」「用户已完成报销任务」
// 这类是他让助手做的一次性的事 / 任务进度，不是关于他的长期事实——任务页、文件那边已经有了，记忆里不留（也不进待确认）
export const ONE_OFF_REQUEST = /^用户(?:需要|想要|要|想|让|请|要求)(?:你|我|助手)?(?:帮(?:他|忙)?)?(?:制作|做|生成|写|出|整理|调研|对比|查|列|规划|准备)?(?:一份|一个|一张|个|份|张)?[^，。]{0,16}(?:PPT|ppt|文档|表格|Excel|PDF|pdf|页面|网页|报告|清单|攻略|对比|调研)|有[^，。]{0,8}(?:调研|查询|对比)需求|已(?:经)?完成[^，。]{0,10}任务|^用户(?:让|请|要求)(?:我|你|助手)/u;
export function splitForCommit(facts, originText = '') {
  const commit = [];
  const pending = [];
  for (const f of Array.isArray(facts) ? facts : []) {
    if (isReminderTemplate(f)) continue;
    if (ONE_OFF_REQUEST.test(String(f && f.text || ''))) continue;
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
