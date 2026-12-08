// B2 #58 养成（规则版，红线内）——纯函数：双计数 + 关系阶段定性词。
// 红线（A1 §16 打卡化/审判化 + 本任务红线）：输出严禁 评分/连续天数/完成率/进度条/排名——
//   只给「定性阶段词」起步/熟悉/默契。本模块不输出任何分数、天数、率或进度。
// 口径：
//   inertia（惯性）= 近 7 天「重复有效使用」的周计数：任务完成事件 + 反馈参与事件 的合计
//     （计数，不是连续天数、不是完成率）。
//   mutual（互相成长，全透明可见）= 系统记录被采纳(对)/被更正(不是)/被撤回 的次数，三项分别可见。
//   level（关系阶段定性词）= 由「被采纳」次数推（规则版阈值常量，可调；非评分、非等级数值）。
//   被采纳 = 用户在照见结局四态里选了「对，就是这样」——即「系统的判断准了一次」（B1 27b 口径）。

export const STAGES = ['起步', '熟悉', '默契'];
// 规则版阈值（可调常量；未校准，非真实 user_state 推断）：
export const STAGE_THRESHOLDS = { familiar: 2, tacit: 5 };

const clampInt = (x) => (Number.isFinite(x) ? Math.max(0, Math.floor(x)) : 0);

export function inertiaOf({ weekCompletions = 0, weekFeedbackParticipations = 0 } = {}) {
  return clampInt(weekCompletions) + clampInt(weekFeedbackParticipations);
}

export function mutualOf({ adopted = 0, corrected = 0, retracted = 0 } = {}) {
  const a = clampInt(adopted), c = clampInt(corrected), r = clampInt(retracted);
  return { adopted: a, corrected: c, retracted: r, total: a + c + r };
}

export function stageOf(mutual) {
  const a = mutual && Number.isFinite(mutual.adopted) ? clampInt(mutual.adopted) : 0;
  if (a >= STAGE_THRESHOLDS.tacit) return '默契';
  if (a >= STAGE_THRESHOLDS.familiar) return '熟悉';
  return '起步';
}

// 汇总：{inertia, mutual, level, note}——只这四个业务键（note 为诚实标注），无任何红线字段。
export function growthSummaryOf({ inertia = 0, mutual = {} } = {}) {
  const m = mutualOf(mutual);
  return {
    inertia: clampInt(inertia),
    mutual: m,
    level: stageOf(m),
    note: '关系定性（无评分/无连续天数/无进度条/无排名）',
  };
}
