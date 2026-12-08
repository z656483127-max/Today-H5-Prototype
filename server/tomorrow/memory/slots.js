// 记忆槽位（cc 2026-12-06）【shared-contract，纯函数零依赖】——同一件"关于我"的事只该有一个当前值。
// 思路来源：Today 素材的 identityKey（"是不是同一件事"）+ mergeTarget（并入已有）；Mem0 的
// ADD/UPDATE/NOOP 判定（新说法与旧记忆比对后决定新增还是更新）；Graphiti 的"失效不删除"
// （旧事实标 expiresAt=新说法时刻，历史保留可追溯，不再注入/不进卡片）。
// 规则版只认最常见、可确定的 4 个槽；认不出槽 = 普通新增（宁可两条并存，不误伤）。
export const MEMORY_SLOTS = Object.freeze({
  name: { label: '称呼', re: /我叫|我的名字(?:是|叫)|叫我[^，。]{1,6}就行|用户(?:名|的名字)?叫/u },
  city: { label: '所在城市', re: /住在|搬(?:到|去|家到)|定居|现居|(?:^|[，,]|我|用户)(?:现在|目前|已经)?在[一-龥]{2,6}?(?:上班|工作|生活|做|读书|上学)/u },
  job: { label: '工作', re: /(?:做|当|是)(?:一名|一个|个)?[一-龥A-Za-z]{0,6}(?:经理|工程师|设计师|老师|教师|医生|护士|律师|会计|程序员|产品|运营|销售|学生|研究员|公务员|自由职业)|换了?工作|跳槽|入职|辞职|离职|失业/u },
  diet: { label: '饮食/身材计划', re: /减肥|减脂|增肌|吃素|节食|戒糖|控糖|断食|不吃主食/u },
});

// 属性槽（cc 2026-12-07，按 Today identityKey：同一件"我的 X"只有一个当前值）。
// 真机交叉验证发现：「帮我记住我的车牌是沪K1」说三次换三个号，三条并存，模型只好反问"哪个是现在的？"。
// 「我的 车牌/生日/手机号/邮箱/地址/公司/学校/血型/工号/微信号 是 Y」→ 槽 attr:<规范名>，新值覆盖旧值。
// 只认"我的/我家的 + 白名单属性 + 是/为/改成/：+ 值"这一种句式；认不出不算槽（宁可并存，不误伤）。
const ATTR_ALIAS = Object.freeze({ 车牌: '车牌', 车牌号: '车牌', 生日: '生日', 手机: '手机号', 手机号: '手机号', 电话: '手机号', 电话号码: '手机号',
  邮箱: '邮箱', 住址: '住址', 家庭住址: '住址', 地址: '住址', 公司: '公司', 单位: '公司', 学校: '学校', 血型: '血型', 工号: '工号', 微信: '微信号', 微信号: '微信号' });
const ATTR_RE = /(?:^|[，,。；;\s])(?:我|本人|用户)?(?:的|家的?)(车牌号?|生日|手机号?|电话(?:号码)?|邮箱|家庭住址|住址|地址|公司|单位|学校|血型|工号|微信号?)(?:是|为|改成了?|换成了?|[：:])\s*([^，。；;！!？?\s]{1,30})/u;
function attrOf(text) {
  const m = ('，' + String(text ?? '')).match(ATTR_RE);
  return m ? { key: 'attr:' + ATTR_ALIAS[m[1]], value: m[2] } : null;
}
export const slotLabel = (k) => (MEMORY_SLOTS[k] ? MEMORY_SLOTS[k].label : String(k).startsWith('attr:') ? String(k).slice(5) : String(k));

// 「在 X 做/工作」的 X 不是地名（cc 2026-12-08 B4 真机交叉验证：「我在一家电商公司做产品经理」被认成城市槽，
// 把「我住在杭州西湖区」整条判失效）。只排除取得出值且明显是单位/量词开头的情况；「住在/搬到」照旧。
const NOT_PLACE_RE = /^(?:一|这|那|某|几|家里|家)|(?:公司|单位|学校|医院|银行|工厂|门店|部门|团队|集团|机构|项目|店|厂|所)$/u;
function notCity(s) {
  if (/住在|搬(?:到|去|家到)|定居|现居/u.test(s)) return false;
  const m = s.match(/在(?!在)([一-龥]{2,6}?)(?:市)?(?=上班|工作|生活|做|读书|上学)/u);
  return !!(m && NOT_PLACE_RE.test(m[1]));
}

/** 一条记忆正文命中哪些槽（只对"关于我"的全局事实有意义）。 */
export function slotsOf(text) {
  const s = String(text ?? '');
  const out = Object.entries(MEMORY_SLOTS).filter(([k, d]) => d.re.test(s) && !(k === 'city' && notCity(s))).map(([k]) => k);
  const a = attrOf(s);
  if (a) out.push(a.key);
  return out;
}

// 槽位取值（cc 2026-12-06 全链审计）：只判"有没有这个槽"会把同值复述当成更新——
// 「用户在杭州工作生活」会把旧记忆的城市标成过时，尽管城市没变。取不出值 = null（视为未知，按"可能变了"处理）。
const VALUE_RE = Object.freeze({
  name: /(?:我叫|我的名字(?:是|叫)|叫我|用户(?:名|的名字)?叫)([一-龥A-Za-z]{1,6}?)(?=[，,。；;、\s]|就行|$)/u,
  city: /(?:住在|搬(?:到|去|家到)|定居(?:在)?|现居(?:在)?|在(?!在))([一-龥]{2,6}?)(?:市)?(?=上班|工作|生活|做|读书|上学|居住|定居|住|了|[，,。；;]|$)/u,
  job: /(?:做|当|是)(?:一名|一个|个)?([一-龥A-Za-z]{0,6}(?:经理|工程师|设计师|老师|教师|医生|护士|律师|会计|程序员|产品|运营|销售|学生|研究员|公务员|自由职业))/u,
  diet: /(减肥|减脂|增肌|吃素|节食|戒糖|控糖|断食|不吃主食)/u,
});

/** 槽 → 当前值（取不出为 null）。只返回命中的槽。 */
export function slotValues(text) {
  const s = String(text ?? '');
  const out = {};
  for (const k of slotsOf(s)) {
    if (k.startsWith('attr:')) { out[k] = attrOf(s).value; continue; }
    const m = VALUE_RE[k] && s.match(VALUE_RE[k]);
    out[k] = m && m[1] ? m[1] : null;
  }
  return out;
}

const sameValue = (a, b) => a != null && b != null && a === b;

/**
 * 新说法 vs 旧记忆（Mem0 式判定，规则版）：
 *   - 旧记忆的槽全被新说法覆盖 → 'supersede'（旧的整体失效）；
 *   - 只部分重叠（如旧「我叫小林，在杭州做产品经理」 vs 新「我搬到上海了」）→ 'outdate'（旧的保留，
 *     标出过时的槽，注入/上卡时带一句"以新说法为准"，不丢名字和工作）；
 *   - 无重叠，或重叠的槽新旧值相同（复述，不是更新）→ null。
 */
export function reconcileSlots(newText, oldText) {
  const fresh = slotValues(newText);
  const freshKeys = Object.keys(fresh);
  if (!freshKeys.length) return null;
  const old = slotValues(oldText);
  const oldKeys = Object.keys(old);
  const overlap = oldKeys.filter((s) => freshKeys.includes(s) && !sameValue(fresh[s], old[s]));
  if (!overlap.length) return null;
  return overlap.length === oldKeys.length ? { op: 'supersede', slots: overlap } : { op: 'outdate', slots: overlap };
}

const FILLER_RE = /用户|本人|自己|我|他|她|的|是|了|已经|目前|现在|一直|在|也|都|和|并且|而且|[，,。．.；;：:、!！?？\s"'“”「」]/gu;
const norm = (t) => String(t ?? '').replace(FILLER_RE, '');

/**
 * 候选是否已被现有记忆覆盖（Mem0 的 NOOP；cc 2026-12-06 全链审计）：
 * 此前候选只和"待确认队列"比原文，不和已确认记忆比——确认过「我叫小林，在杭州做产品经理」后，
 * 下一句提到工作又冒出「用户是产品经理」「用户在杭州工作生活」让人再确认一遍。
 *   ① 去掉主语/虚词后，候选正文被某条记忆包含 → 已知；
 *   ② 候选的每个槽都能在记忆里找到同值（记忆里已标过时的槽不算），且槽以外几乎没有新内容（≤2 字，如「工作生活」的「生活」）→ 已知。
 * 宁可漏判（多问一次）也不误判（吞掉新信息）。
 */
export function isKnownFact(candidateText, memoryFacts = []) {
  const c = norm(candidateText);
  if (!c) return false;
  const facts = (Array.isArray(memoryFacts) ? memoryFacts : []).filter((f) => f && typeof f.text === 'string');
  if (facts.some((f) => norm(f.text).includes(c))) return true;
  const cv = slotValues(candidateText);
  const keys = Object.keys(cv);
  if (!keys.length || keys.some((k) => cv[k] == null)) return false;
  const known = {};
  for (const f of facts) {
    const stale = new Set(Array.isArray(f.outdatedSlots) ? f.outdatedSlots : []);
    for (const [k, v] of Object.entries(slotValues(f.text))) if (v != null && !stale.has(k)) (known[k] ||= new Set()).add(v);
  }
  if (!keys.every((k) => known[k]?.has(cv[k]))) return false;
  let rest = String(candidateText);
  for (const k of keys) rest = (MEMORY_SLOTS[k] ? rest.replace(MEMORY_SLOTS[k].re, '') : rest.replace(ATTR_RE, ' ').replace(/^，/, '')).replace(cv[k], '');
  return norm(rest).length <= 2;
}

/** 注入/上卡用的正文：部分过时的旧记忆加注。 */
export function factTextWithSlotNote(fact) {
  const text = String(fact?.text ?? '');
  const slots = Array.isArray(fact?.outdatedSlots) ? fact.outdatedSlots.filter((s) => MEMORY_SLOTS[s] || String(s).startsWith('attr:')) : [];
  if (!slots.length) return text;
  return text + '（其中' + slots.map(slotLabel).join('、') + '已有更新说法，以新的为准）';
}
