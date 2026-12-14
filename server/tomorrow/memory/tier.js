// 记忆三档分档（纯函数，tier 不落库——按当前事实状态派生，避免陈旧）
// 依据：Claude《记忆三档注入设计》§一/§二/§五（2026-11-30）。
// 档位：'resident' 常驻（整段进 system）| 'index' 索引（一行一条）| 'ondemand' 按需（检索才取）。
// 硬条件（全部满足才常驻）：subject ∈ {self, agent}；certainty ∈ {stated, confirmed}；type=fact 或
//   （taboo 且只取主题名）；未过期；生命周期长期；decayScore ≥ 0.5。
// 红线：denied 永不进任何档；inferred 不得常驻；subject='other' 不得常驻。

import { strengthAt } from '../../store/factRetention.js';
import { DECAY_THRESHOLD } from '../contracts/memoryStrength.js';
import { slotValues } from './slots.js';

// 生命周期三类（cc 2026-12-06 M4，Today 团队口述：①只服务当次交互·用完即弃 ②有时效·任务结束前保留 ③长期保留）。
// 'turn' 当次（不落库——本函数遇不到，仅留枚举对齐）| 'timed' 有时效 | 'long' 长期 | 'expired' 已过期。
// 判定：禁忌恒长期；带 expiresAt 或挂在某个任务上（taskId / scope='task'）= 有时效；其余 = 长期。
export const LIFECYCLES = Object.freeze(['turn', 'timed', 'long', 'expired']);
export function lifecycleOf(fact, now = Date.now()) {
  if (!fact) return 'long';
  if (fact.type === 'taboo') return 'long';
  if (fact.expiresAt != null) {
    const t = typeof fact.expiresAt === 'number' ? fact.expiresAt : Date.parse(fact.expiresAt);
    if (Number.isFinite(t) && t <= now) return 'expired';
    return 'timed';
  }
  if (fact.taskId || fact.scope === 'task') return 'timed';
  return 'long';
}
// 头注硬条件「生命周期长期」此前只查了是否过期：有时效的（这周出差住哪、某任务的要求）也占常驻位。
// 现在按三类执行：只有长期的进常驻，有时效的进索引（仍可检索、仍按需注入，不删）。
function isLongLived(fact, now = Date.now()) {
  return lifecycleOf(fact, now) === 'long';
}

// 主体轴缺省：旧数据 → 'self'；确定度缺省：旧数据 → 'stated'（行为不变，见设计 §五）
export function subjectOf(fact) {
  return fact && (fact.subject === 'agent' || fact.subject === 'other' || fact.subject === 'self') ? fact.subject : 'self';
}
export function certaintyOf(fact) {
  return fact && ['stated', 'confirmed', 'inferred', 'denied'].includes(fact.certainty) ? fact.certainty : 'stated';
}

export function tierOf(fact, now = Date.now()) {
  if (!fact) return 'index';
  const cert = certaintyOf(fact);
  const subj = subjectOf(fact);
  if (cert === 'denied') return 'never'; // 永不注入（红线 3）
  if (cert === 'inferred') return 'index'; // 推断不得常驻
  if (subj === 'other') return 'index'; // 他人记忆不得常驻
  if (fact.type === 'taboo') {
    // taboo：只放主题名常驻（内容不注入）；无 theme 的 taboo 不常驻
    return fact.theme ? 'resident' : 'index';
  }
  // 置顶记忆（pinned）恒常驻：用户明确标记“重要、跨月不淘汰”，等价 3.0 pinned 注入 / xagent importance≥4 树干。
  // 红线仍在上方：denied/inferred/other 不受 pinned 影响。
  if (fact.pinned === true) return 'resident';
  if (!isLongLived(fact, now)) return 'index';
  // 遗忘衰减（Claude 审阅 B4：此前注释写了 decayScore ≥ 0.5，代码未执行）：
  // 衰减过弱的弱记忆降级进索引，不再每轮常驻。taboo 恒 1、无衰减系数者恒 1（见 memoryDecay）。
  const score = strengthAt(fact, now);
  if (score !== null && score < DECAY_THRESHOLD) return 'index';
  return 'resident';
}

// 常驻优先级（cc 2026-12-06）：常驻「关于你」只有 12 个位子，此前按存入先后占——先记的 12 条零碎偏好占满，
// 后来说的「我对花生过敏」只进索引、同主题多了还会被折叠成「共 N 条」，推荐零食时模型看不见 = 人工智障。
// 现在像人一样分轻重（Generative Agents：重要度 + 时近度；只调顺序，不删任何一条，挤出去的仍在索引里）：
//   3 关乎安全/健康/禁忌（过敏、忌口、疾病、孕期、用药、别再提的话题）
//   2 身份与身边人（称呼/城市/工作/饮食计划这些槽位、家人伴侣）
//   1 其他偏好；同档里最近被用到/更新的在前，再按存入先后。
const SAFETY_RE = /过敏|忌口|不能吃|不能喝|不吃|不喝|吃素|素食|清真|哮喘|糖尿病|高血压|心脏病|怀孕|孕期|哺乳|乳糖不耐|癫痫|用药|药物/;
const FAMILY_RE = /老婆|老公|妻子|丈夫|女朋友|男朋友|孩子|儿子|女儿|父母|爸爸|妈妈|我爸|我妈/;
export function residentPriority(fact) {
  if (fact && fact.pinned === true) return 4; // 置顶最优先，占常驻最前排
  const t = String((fact && fact.text) || '');
  if ((fact && fact.type) === 'taboo' || SAFETY_RE.test(t)) return 3;
  if (Object.keys(slotValues(t)).length || FAMILY_RE.test(t)) return 2;
  return 1;
}
const touchedAt = (f) => Math.max(Number(f.lastRefreshedAt) || 0, Date.parse(f.updatedAt || '') || 0, Date.parse(f.createdAt || '') || 0);

// 常驻名单（含裁剪优先级）：返回按 §2.2/§2.3 的候选列表（未裁剪，裁剪在 inject 层做），按常驻优先级排好
export function residentOf(facts, now = Date.now()) {
  return (facts || []).map((f, i) => ({ f, i })).filter(({ f }) => tierOf(f, now) === 'resident')
    .map((x) => ({ ...x, p: residentPriority(x.f), t: touchedAt(x.f) }))
    .sort((a, b) => b.p - a.p || b.t - a.t || a.i - b.i).map((x) => x.f);
}

// 索引名单：resident 之外、且非 never 的
export function indexOf(facts, now = Date.now()) {
  return (facts || []).filter((f) => {
    const t = tierOf(f, now);
    return t === 'index';
  });
}
