// 价值排序四条依据的工程化（优先级计算器 · 开发排期用）
// 依据：宪法 §五（价值排序四层）+ 设计团队长图终段「价值排序四条依据定下来，102 项功能
//       每一件的优先级都能算出来，判断机制就真的成形了」。
// 两层用法分开（宪法 §五）：本模块 = 功能开发排期 P0-P3（内部工程量化工具，不进用户界面）；
// 运行时判断仍走 judge/decide.js（不给用户看分数——红线：无评分/焦虑指标）。
// 裁决顺序：禁忌先筛 → 时机窗口×当前状态算紧急度 → 长期偏好微调。
export const WINDOW_WEIGHT = { today: 3, week: 2, month: 1, none: 0 };

// 输入：{ taboo, window:'today'|'week'|'month'|'none', irreversible, capacity:'ok'|'tight'|'full', pref }
// 输出：{ priority:'P0'|'P1'|'P2'|'P3', urgent:0-3, form:'full'|'one'|'later', why:string[] }
export function priorityOf({ taboo = false, window = 'none', irreversible = false, capacity = 'ok', pref = 0 } = {}) {
  const why = [];
  if (taboo) {
    return { priority: 'P3', urgent: 0, form: 'later', why: ['禁忌一票否决：不再提'] };
  }
  let urgent = WINDOW_WEIGHT[window] ?? 0;
  if (irreversible && urgent > 0) {
    urgent = 3; // 错过不可逆（截止/约定/生日）权重拉满
    why.push('错过不可逆，权重拉满');
  }
  const capAdj = { full: -1, tight: 0, ok: 1 }[capacity] ?? 0;
  const score = urgent + capAdj + pref;
  // 优先级映射（工程排期口径）
  let priority;
  if (urgent >= 3) priority = 'P0';
  else if (urgent >= 2 || (urgent >= 1 && capacity === 'full')) priority = 'P1';
  else if (urgent >= 1) priority = 'P2';
  else priority = 'P3';
  // 形态：容量满压形态不压存在
  const form = capacity === 'full' ? 'one' : (capacity === 'tight' ? 'one' : 'full');
  why.push('时机窗口=' + window + ' 容量=' + capacity);
  return { priority, urgent, form, why };
}

// 批量排期：功能列表（每项带上述属性 + id）→ 按优先级分组
export function priorityBoard(items = []) {
  const board = { P0: [], P1: [], P2: [], P3: [] };
  for (const it of items) {
    if (!it || typeof it !== 'object') continue;
    const p = priorityOf(it);
    board[p.priority].push({ id: it.id, ...p });
  }
  for (const k of Object.keys(board)) {
    board[k].sort((a, b) => b.urgent - a.urgent);
  }
  return board;
}
