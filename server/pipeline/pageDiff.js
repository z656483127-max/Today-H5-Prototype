// H11 网页监控 diff：纯函数页面差异算法（无 IO、无依赖、全程确定性：同输入同输出）。
// 思路对齐 OpenFuse page-diff（任务规格 H11）：先归一化屏蔽易变噪声，再三趟贪心配对；
// OpenFuse 原实现细节 UNKNOWN，本文件为自有实现。
//
// 三趟（multiset 语义，诚实计数）：
//   1) 精确行 multiset 配对 → unchanged（同原文出现次数取 min，与顺序无关）；
//   2) 剩余行按 normalizeLine 相等配对 → updated{old,new}（按 prev 中剩余行出现顺序）；
//   3) 余下 prev → removed、next → added（保持各自出现顺序；不去重，每条出现都保留）。

const RELATIVE_RE = /刚刚|\d+ ?(秒|分钟|小时|天)前/g;
const DIGIT_RE = /\d+/g;
const SPACE_RE = /\s+/g;

// 归一化一行：trim → 相对时间屏蔽 → 纯数字片段替换为 '#' → 连续空白压缩为单个空格。
export function normalizeLine(s) {
  return String(s)
    .trim()
    .replace(RELATIVE_RE, '<relative>')
    .replace(DIGIT_RE, '#')
    .replace(SPACE_RE, ' ');
}

// 统计 multiset 出现次数。
function countOf(lines) {
  const m = new Map();
  for (const line of lines) m.set(line, (m.get(line) || 0) + 1);
  return m;
}

export function diffPages(prevLines, nextLines) {
  const prev = [...prevLines];
  const next = [...nextLines];

  // ── 第一趟：精确行配对（multiset） ──
  const prevCount = countOf(prev);
  const nextCount = countOf(next);
  let unchanged = 0;
  for (const [line, pn] of prevCount) {
    unchanged += Math.min(pn, nextCount.get(line) || 0);
  }

  // 按原始顺序扣减已配对数量，得到剩余行。
  const quota = (line) => Math.min(prevCount.get(line) || 0, nextCount.get(line) || 0);
  const restPrev = [];
  const usedPrev = new Map();
  for (const line of prev) {
    const used = usedPrev.get(line) || 0;
    if (used < quota(line)) usedPrev.set(line, used + 1);
    else restPrev.push(line);
  }
  const restNext = [];
  const usedNext = new Map();
  for (const line of next) {
    const used = usedNext.get(line) || 0;
    if (used < quota(line)) usedNext.set(line, used + 1);
    else restNext.push(line);
  }

  // ── 第二趟：剩余行按归一化值分组配对 ──
  const prevByNorm = new Map(); // norm -> 剩余行（保持顺序）
  const normPrev = new Map();   // line -> norm（剩余 prev 行缓存）
  for (const line of restPrev) {
    const n = normalizeLine(line);
    normPrev.set(line, n);
    if (!prevByNorm.has(n)) prevByNorm.set(n, []);
    prevByNorm.get(n).push(line);
  }
  const nextByNorm = new Map();
  const normNext = new Map();
  for (const line of restNext) {
    const n = normalizeLine(line);
    normNext.set(line, n);
    if (!nextByNorm.has(n)) nextByNorm.set(n, []);
    nextByNorm.get(n).push(line);
  }
  const pairCount = new Map(); // norm -> 可配对数
  for (const [n, items] of prevByNorm) {
    pairCount.set(n, Math.min(items.length, (nextByNorm.get(n) || []).length));
  }

  // ── 第三趟：产出 updated / removed / added（保持原始出现顺序） ──
  const updated = [];
  const removed = [];
  const added = [];
  const usedUpd = new Map(); // norm -> prev 侧已消费配对数
  for (const line of restPrev) {
    const n = normPrev.get(line);
    const used = usedUpd.get(n) || 0;
    if (used < (pairCount.get(n) || 0)) {
      usedUpd.set(n, used + 1);
      const newLine = nextByNorm.get(n)[used];
      if (line === newLine) unchanged += 1; // 防御分支：理论不可达（相同原文已在第一趟配平）
      else updated.push({ old: line, new: newLine });
    } else {
      removed.push(line);
    }
  }
  const usedUpdNext = new Map();
  for (const line of restNext) {
    const n = normNext.get(line);
    const used = usedUpdNext.get(n) || 0;
    if (used < (pairCount.get(n) || 0)) usedUpdNext.set(n, used + 1);
    else added.push(line);
  }

  return { added, removed, updated, unchanged };
}
