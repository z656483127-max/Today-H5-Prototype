// M15：每个候选至少需要一处可在请求材料中定位的原文。计数供服务端诊断。
export const MISSING_TO_ACCEPTED_LIMIT = 1;
const MIN_ANCHOR_CHARS = 4;
const MAX_ANCHOR_CHARS = 300;
const METRIC_TEXT = /评分|百分比|风险等级|\d\s*[%％]/u;

// expected/accepted 是同一批候选的项标识。rejectedCount 是 missingAnchorCount 的子集，
// 用来区分没有提交引用与提交引用后未通过。
export function anchorAudit({ expected = [], accepted = [] } = {}) {
  const pending = new Set(expected);
  const verified = new Set();
  let rejectedCount = 0;

  for (const id of accepted) {
    if (verified.has(id)) continue;
    if (pending.delete(id)) verified.add(id);
    else rejectedCount++;
  }

  return {
    missingAnchorCount: pending.size,
    acceptedCount: verified.size,
    rejectedCount,
  };
}

function normalizedLine(s) {
  return s.trim().replace(/[^\S\r\n]+/gu, ' ');
}

/** 仅匹配实际发给模型的材料，不能跨行拼接。未经验证的候选和引用均不展示。 */
export function checkModelAnchors(items, source, field) {
  const lines = source.split(/\r?\n/u).map(normalizedLine);
  const expected = items.map((_, index) => index);
  const submitted = [];
  const grounded = [];

  for (const [index, item] of items.entries()) {
    const value = item[field];
    const quotes = Array.isArray(value) ? value : [value];
    const hasEvidence = quotes.some((quote) => typeof quote === 'string' && quote.trim());
    const matches = new Set();
    for (const quote of quotes) {
      if (typeof quote !== 'string' || quote.length > MAX_ANCHOR_CHARS) continue;
      const candidate = normalizedLine(quote);
      if ((candidate.match(/[\p{L}\p{N}]/gu) || []).length < MIN_ANCHOR_CHARS) continue;
      if (lines.some((line) => line.includes(candidate))) matches.add(candidate);
    }

    if (!matches.size) {
      if (hasEvidence) submitted.push(null);
      continue;
    }

    const evidence = [...matches];
    const safeItem = { ...item, [field]: Array.isArray(value) ? evidence : evidence[0] };
    if (Object.values(safeItem).flat().some((v) => typeof v === 'string' && METRIC_TEXT.test(v))) {
      submitted.push(null);
      continue;
    }
    submitted.push(index);
    grounded.push(safeItem);
  }

  const anchorCount = anchorAudit({ expected, accepted: submitted });
  if (anchorCount.missingAnchorCount > anchorCount.acceptedCount * MISSING_TO_ACCEPTED_LIMIT) {
    return { ok: false, code: 'insufficient_anchors', message: '模型输出缺少可核对的原文依据', anchorCount };
  }

  return { ok: true, items: grounded, anchorCount };
}
