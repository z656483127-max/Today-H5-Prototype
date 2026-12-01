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
