// 记忆主题分组 + 目标（记忆成熟度 #3，2026-12-11）【shared-contract，纯函数】。
// Today 依据：Living Memory 四类（日子 / 人 / 偏好 / 反复回来的目标）+ 记忆按主题分组成层级（旅行计划 / 健康 / 攀岩…），不是平铺。
// 我方原状：有 theme 作用域字段但抽取从不写，实数据全是 global 平铺；没有「目标」这一类。
// 做法：并进每轮记忆维护那一次调用——给还没归类（或正文改过）的条目打一个固定词表里的主题，并判是不是他长期在追的目标。
// 主题是标签（fact.topic），不是作用域：不改变可见性与注入口径。
import { MEMORY_THEMES, normalizeMemoryTheme, isMemoryTheme } from '../../../lib/memory-themes.js';
import { refineGoal } from './goal.js';
import { topicTask, topicSection } from '../prompts/maintenance.js';

export { topicSection };

export const TOPICS = MEMORY_THEMES; // 提示词与归类共用同一份词表（lib/memory-themes.js），避免两套口径
export const MAX_TOPICS_PER_CALL = 8;

// ── 主题规则兜底（W3 记忆质量第二轮，2026-12-14）────────────────────────────────────────────
// 背景：全量 owner 的 topic 覆盖约 34% 未标注（主要是 beta05 之外的账号 / 历史数据 / 非对话抽取写入）。
// 这里是**纯规则、保守、只读可预览**的补充词表：命中不了就留空（不写「其他」凑数）。
// 不改正文、不升版本；application/memoryQuality.js 在只读统计里用它算 before/after，
// 也可在副本上用 store.labelTopics(actor, items, { writer:'steward' }) 幂等回填（写 topic/topicAt，幂等）。
// 顺序 = 优先级：工作 > 学习成长 > 健康运动 > 饮食 > 出行旅行 > 钱和消费 > 居住生活 > 兴趣爱好 > 日程安排 > 家人朋友
// （"我周五要交季度报告" 归工作而不是日程；"我对花生过敏" 归健康而不是饮食；"我养了一只猫" 归居住生活）。
export const TOPIC_RULES = Object.freeze([
  ['工作', /工作|上班|加班|公司|同事|老板|领导|客户|甲方|乙方|供应商|项目|产品|需求|评审|开会|会议|汇报|季度报告|周报|月报|年度报告|报告|方案|提案|交付|合同|业绩|KPI|OKR|面试|简历|入职|离职|跳槽|工牌|工位|职位|产品经理|工程师|设计师|运营|销售|市场|财务|法务|行政|任务|文件|文档|PPT|表格|草案|发布|上线|排期|截止|催办|负责人|经理|总监|团队|部门|业务|报价|验收|迭代|版本更新|生成(?:了)?文件/iu],
  ['学习成长', /学习|学会|备考|考研|考公|考证|考试|读书|看书|英语|课程|上课|培训|讲座|作业|论文|毕业|大学|专业|技能|背单词|刷题/iu],
  ['健康运动', /健康|身体|运动|健身|跑步|游泳|爬山|徒步|骑行|瑜伽|羽毛球|篮球|足球|乒乓|拳击|锻炼|减肥|减重|减脂|减到|增肌|体重|公斤|睡眠|失眠|睡不着|作息|熬夜|早起|起床|睡觉|过敏|头疼|感冒|吃药|医院|医生|体检|看病|牙疼|血压|血糖|心率|焦虑|情绪|心理|怀孕|生病|药物|忌口/iu],
  ['饮食', /饮食|吃饭|吃|喝|咖啡|美式|拿铁|奶茶|饮料|酒|口味|香菜|花生|餐厅|外卖|做饭|菜|火锅|甜食|辣的|清淡/iu],
  ['出行旅行', /出差|旅行|旅游|机票|高铁|火车|酒店|住宿|景点|游玩|参观|行程|航班|机场|车站|行李|签证|护照|自驾|出去玩|度假/iu],
  ['钱和消费', /存钱|攒钱|预算|还清|消费|房贷|车贷|工资|收入|存款|理财|基金|股票|保险|花钱|付款|报销|贷款|信用卡|负债|省钱|还款|账单|养老金|价格|花了/iu],
  ['居住生活', /住在|搬家|搬到|定居|落户|租房|买房|家里|家具|装修|家务|打扫|水电|物业|邻居|小区|宠物|养了|养着|养了一只|猫|狗|仓鼠|兔子|我的车|车牌|驾照|开车/iu],
  ['兴趣爱好', /爱好|兴趣|摄影|钓鱼|电影|音乐|绘画|最爱|喜欢|游戏|追星|篮球鞋|收藏/iu],
  ['日程安排', /提醒|闹钟|叫醒|叫我起床|叫起床|日程|安排|预约|每周|每周末|周[一二三四五六日天]|星期[一二三四五六日天]|明天|后天|今晚|明早/iu],
  ['家人朋友', /妈妈|爸爸|父亲|母亲|妻子|老婆|丈夫|老公|夫人|女儿|儿子|孩子|宝宝|爷爷|奶奶|外公|外婆|姥姥|姥爷|哥哥|姐姐|弟弟|妹妹|亲戚|朋友|同学|闺蜜|室友/iu],
]);

/** 纯规则主题（保守）：命中即返回词表内主题，否则 null。只做标签，不改变任何正文/可见性；幂等。 */
export function ruleTopicFor(text) {
  const value = String(text || '').trim();
  if (!value) return null;
  for (const [topic, pattern] of TOPIC_RULES) {
    if (pattern.test(value)) return topic;
  }
  return null;
}

/** 只读预览：本人仍生效、全局、尚未有 topic 的普通事实/目标里，有多少能由规则补上主题（不写盘）。 */
export function ruleTopicPlan(facts, { now = Date.now() } = {}) {
  return (Array.isArray(facts) ? facts : [])
    .filter((f) => f && f.factId && !f.topic && (f.type === 'goal' || (f.type || 'fact') === 'fact') && f.scope === 'global'
      && f.certainty !== 'denied' && (f.expiresAt == null || f.expiresAt > now))
    .map((f) => ({ factId: f.factId, text: f.text, topic: ruleTopicFor(f.text) }))
    .filter((x) => x.topic);
}

// 提示词片段已集中到 prompts/maintenance.js（文本逐字未改）；词表仍由本模块的唯一口径传入。
export const TOPIC_TASK = topicTask(TOPICS);

/** 只认清单内编号与词表内主题；解析不了的留空（下次再归） */
export function parseTopics(value, facts) {
  const rows = value && Array.isArray(value.topics) ? value.topics : [];
  const out = new Map();
  for (const r of rows) {
    const m = r && typeof r.id === 'string' ? r.id.trim().match(/^t(\d{1,3})$/) : null;
    const f = m ? facts[Number(m[1]) - 1] : null;
    const topic = normalizeMemoryTheme(r && typeof r.topic === 'string' ? r.topic : '');
    if (f && topic && !out.has(f.factId)) {
      // 12-11 两线合并：维护时补归类也走抽取时同一套目标判定（模型判 + 规则兜底），两个入口口径一致
      const judged = refineGoal(r.goal === true, f.text);
      out.set(f.factId, { factId: f.factId, topic, goal: judged.goal, ...(judged.goal ? { reason: judged.reasons.join('·') || '目标词' } : {}) });
    }
  }
  return [...out.values()];
}

/** 还没归类（或正文改过）的条目，最近的优先 */
export function untopicedFacts(facts, { now = Date.now(), max = MAX_TOPICS_PER_CALL } = {}) {
  return (Array.isArray(facts) ? facts : []).filter((f) => f && (f.type === 'goal' || (f.type || 'fact') === 'fact') && f.scope === 'global' && f.certainty !== 'denied'
    && (f.expiresAt == null || f.expiresAt > now) && !(isMemoryTheme(f.topic) && f.topicText === f.text)).slice(-max);
}

/** 记忆页 / 导出用：按主题分组，目标单列在最前 */
export function groupByTopic(items) {
  const goals = []; const groups = new Map();
  for (const it of Array.isArray(items) ? items : []) {
    if (it && (it.goal === true || it.type === 'goal')) goals.push(it);
    const key = it && isMemoryTheme(it.topic) ? it.topic : '未归类';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(it);
  }
  const order = [...TOPICS, '未归类'];
  return { goals, groups: order.filter((k) => groups.has(k)).map((k) => ({ topic: k, items: groups.get(k) })) };
}
