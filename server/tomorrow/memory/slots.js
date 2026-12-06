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

/** 一条记忆正文命中哪些槽（只对"关于我"的全局事实有意义）。 */
export function slotsOf(text) {
  const s = String(text ?? '');
  return Object.entries(MEMORY_SLOTS).filter(([, d]) => d.re.test(s)).map(([k]) => k);
}

/**
 * 新说法 vs 旧记忆（Mem0 式判定，规则版）：
 *   - 旧记忆的槽全被新说法覆盖 → 'supersede'（旧的整体失效）；
 *   - 只部分重叠（如旧「我叫小林，在杭州做产品经理」 vs 新「我搬到上海了」）→ 'outdate'（旧的保留，
 *     标出过时的槽，注入/上卡时带一句"以新说法为准"，不丢名字和工作）；
 *   - 无重叠 → null（互不相干）。
 */
export function reconcileSlots(newText, oldText) {
  const fresh = slotsOf(newText);
  if (!fresh.length) return null;
  const old = slotsOf(oldText);
  const overlap = old.filter((s) => fresh.includes(s));
  if (!overlap.length) return null;
  return overlap.length === old.length ? { op: 'supersede', slots: overlap } : { op: 'outdate', slots: overlap };
}

/** 注入/上卡用的正文：部分过时的旧记忆加注。 */
export function factTextWithSlotNote(fact) {
  const text = String(fact?.text ?? '');
  const slots = Array.isArray(fact?.outdatedSlots) ? fact.outdatedSlots.filter((s) => MEMORY_SLOTS[s]) : [];
  if (!slots.length) return text;
  return text + '（其中' + slots.map((s) => MEMORY_SLOTS[s].label).join('、') + '已有更新说法，以新的为准）';
}
