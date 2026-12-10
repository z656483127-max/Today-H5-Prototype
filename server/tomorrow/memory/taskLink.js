// 任务联动记忆生命周期（记忆成熟度 #2，2026-12-11）【shared-contract，纯函数】。
// Today 依据：记忆三类生命周期「②有时效——任务结束前必须保留」。我方原状：任务做完/取消，和它同一件事的计划类记忆不动，
// 「带爸妈去杭州泡温泉」去完了还被当计划提，只能等 21 天后打「可能变了」。
// 判定：记忆是进行中的事（freshness.ONGOING：计划/打算/准备…）且与任务标题的二元组重合度 ≥ 阈值 → 视为同一件事。
import { ONGOING } from './freshness.js';

export const TASK_LINK_THRESHOLD = 0.5;
const norm = (t) => String(t || '').replace(/^用户(的)?|^我(的)?/, '').replace(/[，。、；：！？,.;:!?\s（）()「」"'“”]/g, '')
  .replace(/计划|打算|准备|正在|考虑|想要|想|要|了|的|呢|吧|啊/g, '');
function grams(t) { const s = norm(t); const g = new Set(); for (let i = 0; i < s.length - 1; i++) g.add(s.slice(i, i + 2)); return g; }

/** 记忆正文与任务标题是不是同一件「进行中的事」 */
export function taskMatchesFact(title, factText, { threshold = TASK_LINK_THRESHOLD } = {}) {
  if (!ONGOING.test(String(factText || ''))) return false;
  const a = grams(title); const b = grams(factText);
  if (a.size < 2 || !b.size) return false;
  let n = 0; for (const x of a) if (b.has(x)) n++;
  return n / a.size >= threshold;
}

