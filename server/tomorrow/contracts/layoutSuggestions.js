export const VALID_LAYOUT_AREAS = ['tab-order', 'visibility', 'emphasis'];

// 白名单校验（纯函数）：模型输出 suggestions → 合法条目（area 三值白名单、字符串清洗、上限 10 条）。
export function validLayoutSugs(arr) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const s of arr) {
    if (!s || typeof s !== 'object') continue;
    const area = typeof s.area === 'string' ? s.area.trim() : '';
    if (!VALID_LAYOUT_AREAS.includes(area)) continue;
    out.push({
      area,
      change: typeof s.change === 'string' ? s.change.trim() : '',
      reason: typeof s.reason === 'string' ? s.reason.trim() : '',
    });
  }
  return out.slice(0, 10);
}
