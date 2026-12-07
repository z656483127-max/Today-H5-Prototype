// M1 对话压缩（cc 2026-12-06）：窗口外旧轮 → 「前情」摘要（纯规则、零模型、零 IO）。
// Today 依据：历史以摘要进上下文（forensic-rest §11.9「system prompt + 历史摘要」），不是硬裁剪丢弃。
// 我方原状：chat/turn 只取最近 10 条，更早的直接丢 → 第 1 轮说的事第 6 轮就忘。
// 口径：
//   · 只压用户说过的话（事实/计划/偏好都在用户轮里；助手轮是对它的回应，丢了可再生）；
//   · 去掉寒暄与纯应答（好的/嗯/谢谢…），去重；单条 ≤ ITEM_MAX 字；
//   · 从新到旧装箱，总长 ≤ maxChars，装不下的计入 omitted（不静默省略，同 inject.js 硬约束④）；
//   · 输出按时间正序，便于模型读出先后。
export const DIGEST_MAX_CHARS = 600;
export const DIGEST_ITEM_MAX = 60;
export const DIGEST_SOURCE_LIMIT = 50; // = messageStore MESSAGE_PAGE_LIMIT（单页上限）

const FILLER_RE = /^(?:好的?|好吧|嗯+|哦+|噢|啊|行|可以|ok|okay|收到|知道了|明白了?|谢谢?你?|谢了|多谢|没事了?|没有了?|拜拜|再见|晚安|早安?|哈+|呵+|对|是的?|不用了?|算了)[。！!~～.，,？?\s]*$/i;

function clip(s, n) {
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

/**
 * @param {Array<{role:string, content?:string, text?:string}>} earlier 窗口之外的旧消息（时间正序）
 * @returns {{text:string, kept:number, omitted:number, truncated:boolean}}
 */
export function buildEarlierDigest(earlier, { maxChars = DIGEST_MAX_CHARS } = {}) {
  const empty = { text: '', kept: 0, omitted: 0, truncated: false };
  if (!Array.isArray(earlier) || !earlier.length) return empty;
  const lines = [];
  const seen = new Set();
  for (const m of earlier) {
    if (!m || m.role !== 'user') continue;
    const raw = String(m.content ?? m.text ?? '').replace(/\s+/g, ' ').trim(); // 单行：用户原话进 system 长不出新的节（S06）
    if (raw.length < 2 || FILLER_RE.test(raw)) continue;
    const key = raw.replace(/[。！!？?，,.~～\s]/g, '');
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(clip(raw, DIGEST_ITEM_MAX));
  }
  if (!lines.length) return empty;
  const picked = [];
  let used = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const cost = lines[i].length + 3;
    if (used + cost > maxChars) break;
    picked.unshift(lines[i]);
    used += cost;
  }
  const omitted = lines.length - picked.length;
  if (!picked.length) return { ...empty, omitted, truncated: omitted > 0 };
  const head = '【前情】这段对话更早时他说过（按先后，窗口外已压缩' + (omitted ? '，更早还有 ' + omitted + ' 条未列出' : '') +
    '）。回答时要接得上这些，别当没听过；他没再提的不用主动复述：';
  return { text: head + '\n' + picked.map((l) => '- ' + l).join('\n'), kept: picked.length, omitted, truncated: omitted > 0 };
}
