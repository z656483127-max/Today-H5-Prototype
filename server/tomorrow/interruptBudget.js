// 统一打扰预算（cc 2026-12-10）【纯函数，零 IO】：三套口味（卡片 / 时机 / 回复风格）各学各的，但「他嫌打扰」应该一起生效。
// 汇总四路「嫌打扰」信号 → 一个档位，同时管：主动推送每天上限、每批今日卡最多几张。
//   ① 回复的「不对·太打扰」  ② 卡片「不想看」的比例  ③ 提醒时机「不合适」次数  ④ 今天打断 AI / 滑掉通知（interrupted）
// 到点提醒（他自己要的）不受影响；没有信号 = 原口径（推送 5 条/天、每批 3 张）。
export const BUDGET_LEVELS = Object.freeze({
  normal: { level: 'normal', pushCap: 5, cardsPerBatch: 3, label: '正常' },
  quiet: { level: 'quiet', pushCap: 3, cardsPerBatch: 2, label: '少打扰' },
  minimal: { level: 'minimal', pushCap: 1, cardsPerBatch: 1, label: '只说要紧的' },
});

/**
 * @param {{ intrusiveVotes?:number, cardShown?:number, cardDismissed?:number, timingPoor?:number, interruptedToday?:number }} s
 */
export function interruptBudget(s = {}) {
  const intrusive = Number(s.intrusiveVotes) || 0;
  const shown = Number(s.cardShown) || 0, dismissed = Number(s.cardDismissed) || 0;
  const dismissRate = shown >= 6 ? dismissed / shown : 0; // 看过至少 6 张才算比例
  const poor = Number(s.timingPoor) || 0;
  const interrupted = Number(s.interruptedToday) || 0;
  let score = 0; const why = [];
  if (intrusive >= 2) { score += intrusive >= 4 ? 2 : 1; why.push('回复被点过「太打扰」' + intrusive + ' 次'); }
  if (dismissRate >= 0.5) { score += dismissRate >= 0.75 ? 2 : 1; why.push('卡片 ' + Math.round(dismissRate * 100) + '% 被划掉'); }
  if (poor >= 3) { score += 1; why.push('提醒时机被说不合适 ' + poor + ' 次'); }
  if (interrupted >= 2) { score += 1; why.push('今天被打断/滑掉 ' + interrupted + ' 次'); }
  const base = score >= 3 ? BUDGET_LEVELS.minimal : score >= 1 ? BUDGET_LEVELS.quiet : BUDGET_LEVELS.normal;
  return { ...base, score, why };
}
