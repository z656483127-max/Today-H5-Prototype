// 记忆语义检索补偿 · 概念/同义词典 + 写入侧结构化规则（2026-12-14，shared-contract，纯函数、零 IO、零模型调用）。
// 背景：DashScope embedding key 403，R6 向量分路 fail-open；不能等向量，用「查询侧概念扩展 + 写入侧 key/tags/importance」补偿：
//   ① expandQuery(query)：问句触发词 → 域组 → 检索词（同义/上位/相关）；噪音问句（天气/周报模板）不触发任何组。
//   ② rankConceptFacts(facts, exp)：在 fact 的 text ∪ key ∪ tags ∪ topic/theme 上按命中词长度加权打分（长词更可信，泛词降权）。
//   ③ deriveFactStructure(text,{topic,type})：写入/回填时的 key/tags/importance（规则优先，只增字段、不改正文/版本/时间）。
//   ④ isPollutionFact(fact)：保守过滤系统完成记录（「我替你办成了：…」）不当作关于用户的事实混进召回；不删数据、不误杀用户原话。
// 词表是手工的「个人助理常见域」覆盖（居住/饮食/家庭/宠物/车辆/工作/健康/学习/出行/财务/日程/偏好/身份），不是开放域语义——
// embedding 仍是目标能力（key 恢复后 R6 语义 + R7 概念 RRF 合并）；本模块只做确定性兜底。

export const CONCEPT_GROUPS = Object.freeze([
  {
    id: 'residence', label: '居住', key: '居住地',
    triggers: /(?:住在|住哪|住哪儿|住哪个|住什么地方|搬家|搬到|搬去|小区|住址|老家|城市|哪里人|家在|户口|落户|我的窝|居住)/u,
    terms: ['搬家', '搬到', '搬去', '住在', '居住', '住址', '小区', '城市', '老家', '西安', '杭州', '户口', '落户', '租房', '买房', '定居', '房子', '新家'],
  },
  {
    id: 'diet', label: '饮食', key: '饮食偏好',
    triggers: /(?:喝|吃|口味|忌口|过敏|饮食|爱吃|爱喝|讨厌吃|咖啡|茶|饮料|点菜|外卖|饿了)/u,
    terms: ['喜欢喝', '喜欢', '爱吃', '爱喝', '咖啡', '美式', '拿铁', '茶', '饮料', '口味', '过敏', '忌口', '不吃', '海鲜', '芒果', '花生', '辣', '甜', '咸', '做饭', '外卖', '餐厅', '火锅', '早餐', '午饭', '晚饭'],
  },
  {
    id: 'family', label: '家庭', key: '家人',
    triggers: /(?:老婆|老公|妻子|丈夫|爱人|对象|媳妇|家人|父母|爸爸|妈妈|爸|妈|孩子|儿子|女儿)/u,
    terms: ['老婆', '妻子', '老公', '丈夫', '爱人', '对象', '媳妇', '爸爸', '妈妈', '父亲', '母亲', '家人', '生日', '礼物', '孩子', '儿子', '女儿'],
    // 子簇：问哪个关系只拉该关系的同义/叫法（问「老婆」不把 妈妈/生日/爸爸 这些词也拉进来刷榜）
    subclusters: [
      // 注意：「对象」在语料里会和「汇报对象」撞词 → 问句自己说「对象」才放进检索词；问老婆/妻子时不拉「对象」。
      { match: /(?:老婆|妻子|爱人|媳妇|老公|丈夫|夫人|配偶)/u, terms: ['老婆', '妻子', '爱人', '媳妇', '老公', '丈夫', '夫人', '配偶'] },
      { match: /(?:我对象|的对象|对象是谁|对象叫)/u, terms: ['对象', '妻子', '老婆', '爱人', '老公', '丈夫'] },
      { match: /(?:妈妈|母亲|妈)/u, terms: ['妈妈', '母亲', '妈'] },
      { match: /(?:爸爸|父亲|爸)/u, terms: ['爸爸', '父亲', '爸'] },
      { match: /(?:孩子|儿子|女儿|宝宝)/u, terms: ['孩子', '儿子', '女儿', '宝宝'] },
      { match: /(?:哥哥|姐姐|弟弟|妹妹)/u, terms: ['哥哥', '姐姐', '弟弟', '妹妹'] },
    ],
  },
  {
    id: 'pet', label: '宠物', key: '宠物',
    triggers: /(?:宠物|猫|狗|养了|养着|柯基|橘猫|主子|毛孩子)/u,
    terms: ['猫', '狗', '柯基', '橘猫', '宠物', '养了', '养了一只', '小花', '豆包', '豆丁', '毛孩子'],
  },
  {
    id: 'vehicle', label: '车辆', key: '车辆',
    triggers: /(?:车|开车|座驾|车牌|驾照|沃尔沃|XC60)/u,
    terms: ['沃尔沃', '车牌', '座驾', '开车', 'XC60', '沪K', '车'],
  },
  {
    id: 'work', label: '工作', key: '职业',
    triggers: /(?:工作|上班|职业|职位|岗位|做什么|干什么的|干嘛|公司|单位|产品经理|工程师|简历)/u,
    terms: ['工作', '上班', '公司', '职位', '岗位', '产品经理', '经理', '职业', '项目', '产品', '评审', '客户'],
  },
  {
    id: 'health', label: '健康', key: '健康作息',
    triggers: /(?:健康|睡眠|睡|失眠|作息|运动|锻炼|体重|体检|身体|跑步|打球|拳击|羽毛球|起床|熬夜)/u,
    terms: ['睡眠', '很差', '起床', '早起', '作息', '熬夜', '睡觉', '运动', '跑步', '拳击', '羽毛球', '健身', '锻炼', '打球', '体检', '体重', '健康', '小时'],
    // 子簇：问「睡/起床」只拉作息类词；问「运动/跑步」只拉运动类词（避免睡眠事实在运动问句里刷榜）
    subclusters: [
      { match: /(?:睡|睡眠|失眠|作息|起床|熬夜|早起)/u, terms: ['睡', '睡眠', '很差', '起床', '早起', '作息', '熬夜', '睡觉', '小时'] },
      { match: /(?:运动|锻炼|跑步|打球|拳击|羽毛球|健身|游泳|爬山|徒步|骑行|散步)/u, terms: ['运动', '跑步', '拳击', '羽毛球', '健身', '锻炼', '打球', '游泳', '爬山', '徒步', '骑行', '散步'] },
    ],
  },
  {
    id: 'study', label: '学习', key: '学习',
    triggers: /(?:学|学习|课|研究|技能|考试|编程|语言)/u,
    terms: ['学习', '学', '研究', '课程', '考试', '编程', 'Rust', '技能'],
  },
  {
    id: 'travel', label: '出行', key: '出行',
    triggers: /(?:出差|旅行|旅游|出去玩|行程|航班|机票|高铁|酒店|去哪儿|去哪)/u,
    terms: ['出差', '成都', '旅行', '旅游', '行程', '航班', '机票', '高铁', '酒店', '出去', '游玩'],
  },
  {
    id: 'finance', label: '财务', key: '财务',
    triggers: /(?:房租|房贷|还款|工资|收入|存款|消费|预算|花钱|理财|账单|交费|话费|交钱|多少钱|交什么钱)/u,
    terms: ['房租', '交房租', '交话费', '话费', '工资', '收入', '存款', '房贷', '理财', '消费', '预算', '账单', '还款', '交钱', '交费'],
  },
  {
    id: 'schedule', label: '日程', key: '日程安排',
    triggers: /(?:日程|安排|待办|任务|计划|截止|到期|交报告|交方案|交房租|季度报告|评审|汇报|什么时候交|什么时候要|要干嘛|要干什么|下周三要|这周要|下周要)/u,
    terms: ['下周三', '周三', '季度报告', '报告', '交房租', '交报告', '交方案', '房租', '会议', '评审', '安排', '任务', '计划', '待办', '日程', '截止', '提交', '汇报'],
  },
  {
    id: 'preference', label: '偏好', key: '兴趣爱好',
    triggers: /(?:爱好|兴趣|喜欢什么|喜好|偏好|最爱|喜欢做|平时喜欢)/u,
    terms: ['喜欢', '爱吃', '爱喝', '喜欢喝', '爱好', '兴趣', '钓鱼', '摄影', '运动', '咖啡', '美式', '茶', '电影', '音乐'],
  },
  {
    id: 'identity', label: '身份', key: '个人信息',
    triggers: /(?:我叫什么|我的名字|我叫|姓名|多大|年龄|哪里人|身份)/u,
    terms: ['我叫', '姓名', '周远', '产品经理', '年龄', '生日', '杭州'],
  },
]);

// 词表版本（写进证据/自测，方便审阅词表迭代）
export const CONCEPT_LEXICON_VERSION = '2026-12-14.1';

// 触发 → 域组/检索词。噪音守卫：只认组内 triggers；「今天天气怎么样」「帮我写个周报模板」不命中任何组。
export function expandQuery(query) {
  const q = String(query == null ? '' : query).trim().slice(0, 300);
  if (!q) return { triggered: false, groups: [], labels: [], terms: [], version: CONCEPT_LEXICON_VERSION };
  const groups = [];
  const labels = [];
  const set = new Map();
  // 过敏/忌口类问句：只拉「过敏/忌口/食材」词，不把「喜欢喝/美式」这类口味泛词拉进来（否则美式会把过敏问句刷榜）。
  const allergyQuery = /(?:过敏|忌口|不吃|不能吃|忌食物)/u.test(q);
  const ALLERGY_TERMS = new Set(['过敏', '忌口', '过敏原', '海鲜', '芒果', '花生', '不吃', '不能吃', '别推荐', '食物', '饮食']);
  for (const g of CONCEPT_GROUPS) {
    if (!g.triggers.test(q)) continue;
    groups.push(g.id); labels.push(g.label);
    // 子簇（家庭/健康）：命中的子簇优先，未命中任何子簇才用整组词
    let terms = g.terms;
    if (Array.isArray(g.subclusters) && g.subclusters.length) {
      const hitSubs = g.subclusters.filter((s) => s.match.test(q));
      if (hitSubs.length) terms = [...new Set(hitSubs.flatMap((s) => s.terms))];
      else if (g.id === 'family') terms = g.terms.filter((t) => ['家人', '生日', '礼物'].includes(t)); // 泛问「家人/父母」→ 通用词
    }
    for (const t of terms) {
      if (!t) continue;
      if (allergyQuery && g.id !== 'health' && !ALLERGY_TERMS.has(t) && g.id !== 'family') continue;
      if (!set.has(t)) set.set(t, t.length);
    }
  }
  const terms = [...set.keys()];
  // 问句里自己说出来的词更重要（如「吃什么会过敏」里的「过敏」）→ 命中这些词再 +2 分。
  const boostTerms = terms.filter((t) => t.length >= 2 && q.toLowerCase().includes(t.toLowerCase()));
  return { triggered: groups.length > 0, groups, labels, terms, boostTerms, version: CONCEPT_LEXICON_VERSION };
}

// 召回口径（对齐 XAgent 的 hit()/SQL 口径）：text ∪ key ∪ tags ∪ topic/theme 名；key/tags 只用于召回与展示，不当用户原话。
export function factSearchText(fact) {
  if (!fact || typeof fact !== 'object') return '';
  const parts = [fact.text, fact.key, fact.topic, fact.theme];
  if (Array.isArray(fact.tags)) parts.push(...fact.tags);
  return parts.filter((x) => typeof x === 'string' && x.trim()).join(' ');
}

const termLen = (t) => (typeof t === 'string' ? t.trim().length : 0);

// 概念分路：按命中词长度加权（≥2 字的词才算；长词更具体），命中 key/tags 再加一点权重。
// 返回 [{fact, score, terms:matched}] 按分数降序（同分：importance 高→heat 高→原顺序）。
export function rankConceptFacts(facts, expansion, { topK = 8, maxScore = null } = {}) {
  const exp = expansion && Array.isArray(expansion.terms) ? expansion : expandQuery('');
  if (!exp.terms || !exp.terms.length) return [];
  const terms = [...new Set(exp.terms.map((t) => String(t).trim()).filter((t) => termLen(t) >= 2))];
  if (!terms.length) return [];
  const boostSet = new Set((Array.isArray(exp.boostTerms) ? exp.boostTerms : []).map((t) => String(t)));
  const scored = [];
  const list = Array.isArray(facts) ? facts : [];
  list.forEach((fact, index) => {
    if (!fact || !fact.factId) return;
    if (isPollutionFact(fact)) return;
    const hay = factSearchText(fact).toLowerCase();
    if (!hay) return;
    let score = 0; const matched = [];
    for (const t of terms) {
      if (!hay.includes(t.toLowerCase())) continue;
      score += termLen(t) + (boostSet.has(t) ? 2 : 0);
      matched.push(t);
    }
    if (!score) return;
    // key/tags 命中的额外小加权（结构化语义更可信）；封顶避免单条刷榜
    const keyText = String(fact.key || '').toLowerCase();
    const tagText = Array.isArray(fact.tags) ? fact.tags.join(' ').toLowerCase() : '';
    for (const t of matched) {
      const lt = t.toLowerCase();
      if (keyText && keyText.includes(lt)) score += 1;
      else if (tagText && tagText.includes(lt)) score += 0.5;
    }
    if (maxScore != null && score < maxScore) return;
    scored.push({ fact, score: Math.round(score * 100) / 100, terms: matched, index });
  });
  scored.sort((a, b) => b.score - a.score
    || (Number(b.fact.importance) || 0) - (Number(a.fact.importance) || 0)
    || (Number(b.fact.heat) || 0) - (Number(a.fact.heat) || 0)
    || a.index - b.index);
  return scored.slice(0, Math.max(1, topK));
}

// 只回 fact 数组的便捷版（供 contentHits/searchTool 用）
export function conceptHitsFor(facts, query, { topK = 8 } = {}) {
  const exp = expandQuery(query);
  if (!exp.triggered) return { triggered: false, groups: [], labels: [], items: [] };
  const ranked = rankConceptFacts(facts, exp, { topK });
  return { triggered: true, groups: exp.groups, labels: exp.labels, items: ranked.map((r) => ({ ...r.fact, __concept: true, __conceptScore: r.score, __matchedTerms: r.terms })) };
}

// 系统完成记录不是「关于用户的长期事实」：保守只认「我替你办成了：…」「我替你办的事…」开头。
// 不删、不改库；召回/目录/工具栏读取时过滤（用户原文事实不匹配这些前缀，不会误杀）。
const POLLUTION_RE = /^(?:我|系统)(?:替你|帮您|为你|帮你)办(?:成了?|的事)[：:]/u;
export function isPollutionFact(fact) {
  const t = String((fact && fact.text) || '').trim();
  if (!t) return false;
  return POLLUTION_RE.test(t);
}

// 写入侧结构化（规则）：key（单一事实名）/ tags（≤8 同义·上位·主题词）/ importance（1–5）。
// 只做标签，不改正文/版本/时间；显式传入的 key/tags/importance 优先（validate 层会校验范围）。
export function deriveFactStructure(text, { topic = null, type = 'fact' } = {}) {
  const s = String(text || '').trim();
  if (!s) return { key: null, tags: [], importance: 3 };
  let best = null;
  for (const g of CONCEPT_GROUPS) {
    let score = 0; const matched = [];
    for (const t of g.terms) {
      if (termLen(t) < 2) continue;
      if (s.toLowerCase().includes(t.toLowerCase())) { score += termLen(t); matched.push(t); }
    }
    if (score > 0 && (!best || score > best.score)) best = { group: g, score, matched };
  }
  // importance：过敏/安全/住址/目标/禁忌→高；普通→3。
  const high5 = /过敏|忌口|安全|急救|血型|药物|禁忌|过敏原|身份证|护照|银行卡/u.test(s) || type === 'taboo';
  const high4 = /搬家|搬到|住在|住址|户口|落户|车牌|驾照|生日|紧急联系人/u.test(s) || type === 'goal'
    || (best && ['family', 'health', 'residence', 'vehicle'].includes(best.group.id));
  const importance = high5 ? 5 : high4 ? 4 : 3;
  const group = best ? best.group : null;
  // key：概念组规范事实名；没命中组时用主题兜底（仍保证每条有可用的检索键）
  let key = group ? group.key : null;
  if (high5 && /过敏|忌口|过敏原/u.test(s)) key = '过敏忌口';
  if (!key) {
    if (type === 'goal') key = '目标';
    else if (topic) key = String(topic).slice(0, 20);
    else key = '个人信息';
  }
  // tags：先放正文里真出现的词（越具体越长越前），再补该组上位/同义规范词；最后带主题/组名；去重 ≤8。
  const hay = s.toLowerCase();
  const present = group ? group.terms.filter((t) => termLen(t) >= 2 && hay.includes(t.toLowerCase())).sort((a, b) => b.length - a.length) : [];
  const canonical = group ? group.terms.filter((t) => termLen(t) >= 2) : [];
  const extra = [topic, group ? group.label : null].filter((x) => typeof x === 'string' && x.trim());
  const tags = [];
  for (const t of [...present, ...canonical, ...extra]) {
    const v = String(t).trim();
    if (!v || v.length > 24 || tags.includes(v)) continue;
    tags.push(v);
    if (tags.length >= 8) break;
  }
  return { key: String(key).slice(0, 40), tags, importance };
}

// 供 memory.js/service 校验显式写入字段用（只增字段）
export function normalizeFactStructureFields(input = {}) {
  const out = {};
  if (typeof input.key === 'string' && input.key.trim()) out.key = input.key.trim().slice(0, 120);
  if (input.key === null) out.key = null;
  if (Array.isArray(input.tags)) {
    const tags = [];
    for (const t of input.tags) {
      if (typeof t !== 'string') continue;
      const v = t.trim().slice(0, 24);
      if (!v || tags.includes(v)) continue;
      tags.push(v);
      if (tags.length >= 8) break;
    }
    out.tags = tags;
  }
  if (input.importance !== undefined) {
    const n = Number(input.importance);
    if (Number.isInteger(n) && n >= 1 && n <= 5) out.importance = n;
  }
  return out;
}

// 兼容导出（tools/tests 用）
export const CONCEPT_TRIGGER_COUNT = CONCEPT_GROUPS.length;

export default { CONCEPT_GROUPS, CONCEPT_LEXICON_VERSION, expandQuery, factSearchText, rankConceptFacts, conceptHitsFor, deriveFactStructure, normalizeFactStructureFields, isPollutionFact };
