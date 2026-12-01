// textTruncate.js —— P6 自动截断（防上下文过载，2026-12-01）
// 语义（对齐原版）：按转义字节计上限 1 MiB；超限时强制保留「头 60% + 尾 40%」结构，丢弃中间。
// 用途：把长文本喂模型/存入投影前保底，避免上下文过载崩掉；截断必须显式标记（不静默丢内容）。
export const P6_MAX_BYTES = 1024 * 1024; // 1 MiB
export const P6_HEAD_RATIO = 0.6;
export const P6_TAIL_RATIO = 0.4;

// 估算转义后字节（JSON 字符串转义：引号/反斜杠/控制符会变长；中文按 UTF-8 3 字节）
export function escapedBytesOf(s) {
  const str = String(s == null ? '' : s);
  let bytes = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code === 0x22 || code === 0x5c) bytes += 2; // " 和 \
    else if (code < 0x20) bytes += 6; // \u00XX
    else if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) { bytes += 4; i++; } // 代理对（emoji 等）
    else bytes += 3;
  }
  return bytes;
}

// 中间截断：超上限 → 头 60% +「…（中间省略 N 字符）…」+ 尾 40%
// 返回 {ok, text, truncated, keptBytes, droppedBytes}
export function truncateMiddle(text, maxBytes = P6_MAX_BYTES) {
  const s = String(text == null ? '' : text);
  const total = escapedBytesOf(s);
  if (total <= maxBytes) return { ok: true, text: s, truncated: false, keptBytes: total, droppedBytes: 0 };
  // 标记本身占字节，必须从预算里扣（否则 keptBytes 会超上限——首轮测试抓出的 bug）
  const markerReserve = 56; // 「…（中间省略 <最多8位数> 字符）…」最坏约 50 字节
  const usable = Math.max(0, maxBytes - markerReserve);
  if (usable < 8) {
    // 预算过小：只保留开头一段（仍带标记）
    const head = s.slice(0, Math.max(0, Math.floor(maxBytes / 3) - 8));
    const out0 = head + '…';
    return { ok: true, text: out0, truncated: true, keptBytes: escapedBytesOf(out0), droppedBytes: s.length - head.length };
  }
  const headBudget = Math.floor(usable * P6_HEAD_RATIO);
  const tailBudget = usable - headBudget;
  // 按字符二分（保证按字符边界截，不切坏代理对）
  const fitChars = (from, budget, dir) => {
    let lo = 0, hi = dir > 0 ? s.length - from : from;
    let best = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const seg = dir > 0 ? s.slice(from, from + mid) : s.slice(from - mid, from);
      const b = escapedBytesOf(seg);
      if (b <= budget) { best = mid; lo = mid + 1; } else { hi = mid - 1; }
    }
    return best;
  };
  const headChars = fitChars(0, headBudget, +1);
  const tailChars = fitChars(s.length, tailBudget, -1);
  const head = s.slice(0, headChars);
  const tail = s.slice(s.length - tailChars);
  const dropped = s.length - headChars - tailChars;
  const marker = '…（中间省略 ' + dropped + ' 字符）…';
  const out = head + marker + tail;
  return { ok: true, text: out, truncated: true, keptBytes: escapedBytesOf(out), droppedBytes: dropped };
}
