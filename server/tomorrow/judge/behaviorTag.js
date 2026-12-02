import { personsOf, intentOf, lifecycleOf, sensitivityOf } from './eventDimensions.js';
import { normalizeTopicText } from './topicText.js';
import { localDayKey } from '../events/identity.js';
import { dueOf } from '../dueTime.js';

// behaviorTag.js —— A9 行为打标（判断层地基，2026-12-01）
// 语义（对齐原版）：判定一段内容属于 5 种行为标签之一——inform（告知）/ warn（提醒警告）/
//   feedback（反馈评价）/ answer（回答提问）/ wait（等待跟进）。这是后续"该不该给、给成什么形态"的基础。
// 实现：规则基线（白盒可查、可追溯）；后续可替换为 LLM 打标，契约不变。
// 红线：低置信只标低置信，不硬猜；basis 给依据；无文本 → behavior='' 不编。
export const BEHAVIORS = ['inform', 'warn', 'feedback', 'answer', 'wait'];

export const BEHAVIOR_LABEL = {
  inform: '告知',
  warn: '提醒',
  feedback: '反馈',
  answer: '答复',
  wait: '等待',
};

// 规则表：顺序即优先级（warn/feedback 这类"要行动"的往前排，避免被 inform 吃掉）
const RULES = [
  {
    behavior: 'feedback',
    why: '对某内容做出评价/表态（好/不对/有用/没用/喜欢/讨厌）',
    re: /(?:不对|错了|有用|没用|有帮助|没帮助|喜欢|不喜欢|讨厌|点赞|赞同|反对|说得对|说得好|不太好|不行|可以|满意|不满意)/,
  },
  {
    behavior: 'warn',
    why: '提醒/警告/风险/截止/注意（要用户行动）',
    re: /(?:注意|小心|警告|风险|危险|截止|到期|赶紧|别忘了|提醒你|要注意|可能会错|可能会漏|千万别)/,
  },
  {
    behavior: 'wait',
    why: '等待/跟进/待回复（有后续依赖）',
    re: /(?:等你|待你|等你回复|等你确认|稍后|过会儿|回头|跟进|待会儿|等你回话|还没回|在等你)/,
  },
  {
    behavior: 'answer',
    why: '回答提问（问答对里的答复）',
    re: /(?:答案是|回答是|因为|所以|是这样的|原因是|结论是|也就是说)/,
  },
  {
    behavior: 'inform',
    why: '告知/陈述/资讯（默认告知类）',
    re: /(?:今天|明天|下周|已经|正在|刚刚|通知|消息|显示|统计|新闻|发布|更新)/,
  },
];

// 打标：{text, role?} → {ok, behavior, label, confidence, basis}
// confidence：规则命中=low（规则拟合）；未命中=''（不猜）
export function tagBehavior({ text, role = '' } = {}) {
  const t = String(text || '').trim();
  if (!t) return { ok: false, behavior: '', label: '', confidence: '', basis: '' };
  // 问题句 → answer 的"提问方"没有答复内容，标记为 ask 场景不适用；直接按规则走
  for (const r of RULES) {
    const m = r.re.exec(t);
    if (m) {
      return {
        ok: true,
        behavior: r.behavior,
        label: BEHAVIOR_LABEL[r.behavior],
        confidence: 'low',
        basis: '规则命中「' + m[0] + '」：' + r.why,
      };
    }
  }
  // 无规则命中：不硬猜
  return { ok: true, behavior: '', label: '', confidence: '', basis: '没有明显的行为特征（不硬猜）' };
}

// 批量：卡片/消息列表 → 每条打标（保留原字段，additive）
export function tagBehaviorsOf(items = []) {
  return (Array.isArray(items) ? items : []).map((it) => {
    if (!it || typeof it !== 'object') return it;
    const tag = tagBehavior({ text: it.text || it.title || '', role: it.role || '' });
    return { ...it, behavior: tag.behavior, behaviorLabel: tag.label, behaviorBasis: tag.basis };
  });
}

// 统计：一组内容的五类分布（计数，不做评分）
export function behaviorCountsOf(items = []) {
  const counts = { inform: 0, warn: 0, feedback: 0, answer: 0, wait: 0, unknown: 0 };
  for (const it of Array.isArray(items) ? items : []) {
    const b = it && it.behavior;
    if (b && counts[b] !== undefined) counts[b] += 1;
    else counts.unknown += 1;
  }
  return counts;
}

// A9 also applies to direct writes with caller-supplied dimensions. Never mutate their object.
export function behaviorTagsOf(input, planRunText) {
  const supplied = input.tags;
  const tags = supplied && typeof supplied === 'object' && !Array.isArray(supplied) ? { ...supplied } : {};
  const text = input.channel === 'plan'
    ? [input.evidence?.sourceText, planRunText, input.text].find(value => typeof value === 'string' && value.trim())
    : input.text;
  const result = tagBehavior({ text });
  if (result.behavior) {
    tags.behavior = { value: result.behavior, label: result.label, confidence: result.confidence, basis: result.basis, source: 'rule' };
  } else {
    delete tags.behavior;
  }
  return tags;
}

// 通用标签构造（同步纯函数，不依赖模型）
export function buildTags({ text, when, domain, trust = 'spoken', channel, subject = 'self', type = 'fact' }) {
  const t = String(text || '');
  const intent = intentOf(t);
  const due = when ? dueOf(when).dueAt : null;
  const lifecycle = lifecycleOf({ intent, hasDueAt: !!when, expiresAt: null, decay: null, text: t, type });
  return {
    T1: { value: normalizeTopicText(t), why: '主题归一（复用 feedbackShadow）', source: 'rule' },
    T2: { value: personsOf(t), why: '人物规则抽取（含 resolved 标记）', source: 'rule' },
    T3: { value: due, dayKey: due ? localDayKey(due) : '', why: '时间锚（dueOf）', source: 'rule' },
    T4: { trust, channel, why: '来源可信度（写入口自明）', source: 'system' },
    T5: { value: intent, why: '行为意图规则', source: 'rule' },
    T7: { value: lifecycle, why: '生命周期规则', source: 'rule' },
    T9: { value: sensitivityOf(t, domain, subject), why: '敏感度规则', source: 'rule' },
  };
}

// 投影深度判定（纯函数，命中即停）——施工任务书 §1.5
// ① 产生了 记忆/关系/任务/日历/禁忌 任一投影，或 T9 ∈ {health,finance,others_privacy}（敏感必深，红线），
//    或 T8 情境适配明确命中 → deep
// ② 情绪词（你亲口说的「好累」）/ 情境切换 / 任意反馈 → mid
// ③ 其余 → shallow（事件 + 全局状态计数）
// 浅档绝不为零影响（零影响 = 独立信道 = 违宪）——由订阅表 state.counters 订阅全部三档保证。
export function depthOf({ hasProjection = false, tags = {}, channel = '' } = {}) {
  if (hasProjection) return 'deep';
  const sens = tags.T9 && tags.T9.value;
  if (sens === 'health' || sens === 'finance' || sens === 'others_privacy') return 'deep';
  const ctx = tags.T8 && tags.T8.value;
  if (Array.isArray(ctx) && ctx.length > 0) return 'deep';
  const intent = tags.T5 && tags.T5.value;
  if (intent === 'mood') return 'mid';
  if (channel === 'feedback') return 'mid';
  return 'shallow';
}
