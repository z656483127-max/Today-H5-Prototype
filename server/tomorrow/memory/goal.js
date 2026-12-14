// 记忆目标类判定（记忆架构补强 #2，2026-12-11）。
// Today Living Memory 第四类：「反复回来的目标」（带爸妈去杭州、减肥、备考、学一门语言、存钱买房…），
// 不是一次性安排，也不是「住哪/在哪上班/喜欢什么」这类已经是事实的状态。
// 判定三路信号（与抽取提示词同口径，模型判定之外再由本模块做确定性兜底/升级）：
//   ① 反复提及：和已有记忆里同一件事（相似度够）再出现一次；
//   ② 有期限：长期期限（今年/明年/年内/半年/三个月/到几岁/到某年），不是「下周五」这种单次日期；
//   ③ 有目标词：目标/坚持/一定要/减肥/备考/攒钱/学会… 这类明确指向持续要做的事。
// 纯函数，无 IO；提示词里也写同一套判定，两边口径由测试锁住。
const GOAL_WORD = /目标|计划|打算|想要|希望|争取|坚持|一定要|决心|立志|准备(?:考|做|去|学)|想(?:要|去|学|减|攒|存|考|带|练|把)/u;
// 强目标词：单独出现就足以判为目标（这些词本身指向「持续一段时间要做的事」）
const GOAL_STRONG = /目标|坚持|一定要|减肥|减重|减到|备考|考研|考公|考证|攒钱|存钱|攒够|存够|还清|戒烟|戒酒|健身|练出|跑完|学会|学好|买房|环游/u;
// 长期期限：只认「一段时间/长期节点」，不认「下周五/明天/下个月」这种单次安排
const DEADLINE = /今年|明年|年底|年前|年内|(?:这|下)?半年|三个月|两年内|到\s*\d{4}\s*年|\d{4}\s*年(?:前|底)|到\s*\d{1,2}\s*岁|\d{1,2}\s*岁(?:前|之前)|月底(?:前|之前)|期限|截止/u;
// 明确的一次性/已完成，拿不准时不要判目标
const ONE_OFF = /已经|办完|做完|完成了|取消了|这次|明天|后天|下周[一二三四五六日天]|下个?月[一二三四五六日天]|今天/u;

function norm(text) {
  return String(text ?? '').replace(/^用户(的)?|^我(的)?/u, '')
    .replace(/[，。、；：！？,.;:!?\s（）()「」"'“”·\-—]/gu, '')
    .replace(/[了的呢吧啊]/gu, '');
}
function bigrams(text) {
  const s = norm(text);
  const set = new Set();
  for (let i = 0; i + 1 < s.length; i++) set.add(s.slice(i, i + 2));
  return set;
}
/** 两句话是不是同一件事（目标反复提及判定）：包含关系或二元组相似度 ≥ 0.45。 */
export function sameGoalText(a, b) {
  const x = norm(a), y = norm(b);
  if (x.length < 3 || y.length < 3) return false;
  if (x.includes(y) || y.includes(x)) return true;
  const ga = bigrams(a), gb = bigrams(b);
  if (!ga.size || !gb.size) return false;
  let hit = 0;
  for (const g of ga) if (gb.has(g)) hit++;
  return hit / Math.min(ga.size, gb.size) >= 0.45;
}

/** 纯规则判定：{ goal, reasons[], signals }。priorTexts = 已有记忆正文（判断反复提及）。 */
export function judgeGoal(text, { priorTexts = [] } = {}) {
  const t = String(text ?? '');
  const strong = GOAL_STRONG.test(t);
  const word = strong || GOAL_WORD.test(t);
  const deadline = DEADLINE.test(t) && !ONE_OFF.test(t);
  const repeated = (Array.isArray(priorTexts) ? priorTexts : []).some((p) => sameGoalText(t, p));
  const reasons = [];
  if (word) reasons.push(strong ? '目标词' : '目标词');
  if (deadline) reasons.push('有期限');
  if (repeated) reasons.push('反复提及');
  // 判定：强目标词直接算；普通计划词要有长期期限或反复提及（单次「下周五去杭州」不算目标）。
  const goal = strong || (word && (deadline || repeated));
  return { goal, reasons: [...new Set(reasons)], signals: { strong, word, deadline, repeated } };
}

/**
 * 模型判定 + 规则兜底：模型说 true 就认；模型没判或判 false 时，规则只升级「强目标词」或
 * 「计划词 + 长期期限/反复提及」的条目（避免把一次性安排误标成目标）。
 * 返回 { goal, reasons }，reasons 里保留「模型判定」来源，便于记忆页解释。
 */
export function refineGoal(modelGoal, text, { priorTexts = [] } = {}) {
  const rule = judgeGoal(text, { priorTexts });
  const byModel = modelGoal === true;
  const goal = byModel || rule.goal;
  const reasons = [...new Set([...(byModel ? ['模型判定'] : []), ...rule.reasons])];
  return { goal, reasons, signals: rule.signals };
}

/** 落库口径：goal=true 的事实类型统一记 type='goal'（历史数据只有 fact/taboo，读路径按 fact 同口径处理）。 */
export function goalFactType(type, goal) {
  if (type === 'taboo') return 'taboo';
  return type === 'goal' || goal === true ? 'goal' : 'fact';
}

// Conservative fallback when extraction did not supply a topic. Scope is independent.
const topicRules = [
  ['工作', /工作|项目|客户|公司|报告|产品评审|同事|面试/],
  ['学习成长', /学习|学会|备考|考研|考证|考试|读书|英语|课程/],
  ['健康运动', /健康|运动|健身|跑步|游泳|减重|减肥|过敏|睡眠|戒烟/],
  ['饮食', /饮食|吃|喝|咖啡|口味|香菜/],
  ['出行旅行', /出差|旅行|旅游|机票|高铁|酒店/],
  ['钱和消费', /存钱|攒钱|预算|还清|消费|房贷/],
  ['家人朋友', /妈妈|爸爸|父亲|母亲|夫人|老婆|女儿|儿子|朋友/],
  ['兴趣爱好', /爱好|摄影|钓鱼|电影|音乐|绘画/],
  ['居住生活', /住在|搬家|租房|买房|家里/],
  ['日程安排', /每周|周[一二三四五六日天]|明天|日程|生日/],
];
export function inferLabels(text, subject = 'self') {
  const topic = topicRules.find(([, pattern]) => pattern.test(text))?.[0];
  const goal = subject === 'self' && !/不想|不再|放弃|不是|没有|别再|取消|他要|她要/.test(text)
    && /^(?:我(?:的)?(?:目标|计划|想|要|希望|打算|决定|今年|明年)|目标是)/.test(text)
    && refineGoal(false, text).goal;
  return { topic, goal };
}
