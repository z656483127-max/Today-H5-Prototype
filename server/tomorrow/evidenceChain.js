// H4 证据链（OWN schema，仅借材料"可追溯/新鲜度"思想，不声称还原 Today candidates 算法）。
// evidence = {
//   sourceText: string,        // 原文（冻结不变）
//   quotes: string[],          // 逐项 sourceQuote（冻结不变）
//   refs: string[],            // 条目级引用（构建期生成，与 quotes 逐项对齐：'item:'+index）
//   url: string|null,          // 外部来源 URL；规则版=null（显式无外部来源，不编造）
//   occurredAt: string|null,   // 事件发生时间；规则版=用户输入时刻
//   freshUntil: string|null,   // 新鲜度到期；规则版=occurredAt+EVIDENCE_TTL_MS（OWN 常量，非材料算法）
// }
// 补答（clarifyRun）追加的说明行进 sourceText/quotes，不进 refs（refs 只描述原始条目）。
export const EVIDENCE_TTL_MS = 24 * 3600 * 1000;

export function evidenceFreshUntil(evidence, stored) {
  for (const value of [evidence?.freshUntil, stored]) {
    if (typeof value === 'string' && Number.isFinite(Date.parse(value))) return value;
  }
  const at = typeof evidence?.occurredAt === 'string' ? Date.parse(evidence.occurredAt) : NaN;
  const expires = new Date(at + EVIDENCE_TTL_MS);
  return Number.isFinite(expires.getTime()) ? expires.toISOString() : null;
}

export function buildEvidence({ sourceText, quotes, refs = [], url = null, occurredAt = null, now = Date.now }) {
  const occ = occurredAt || new Date(typeof now === 'function' ? now() : now).toISOString();
  return {
    sourceText: String(sourceText || ''),
    quotes: Array.isArray(quotes) ? quotes.filter((x) => typeof x === 'string') : [],
    refs: Array.isArray(refs) ? refs.filter((x) => typeof x === 'string') : [],
    url: typeof url === 'string' && url ? url : null,
    occurredAt: occ,
    freshUntil: evidenceFreshUntil({ occurredAt: occ }),
  };
}

// 兼容旧形状（只有 sourceText/quotes）与异常数据：补默认值，不抛错
export function normalizeEvidence(e) {
  if (!e || typeof e !== 'object') {
    return { sourceText: '', quotes: [], refs: [], url: null, occurredAt: null, freshUntil: null };
  }
  return {
    sourceText: typeof e.sourceText === 'string' ? e.sourceText : '',
    quotes: Array.isArray(e.quotes) ? e.quotes.filter((x) => typeof x === 'string') : [],
    refs: Array.isArray(e.refs) ? e.refs.filter((x) => typeof x === 'string') : [],
    url: typeof e.url === 'string' && e.url ? e.url : null,
    occurredAt: typeof e.occurredAt === 'string' && e.occurredAt ? e.occurredAt : null,
    freshUntil: evidenceFreshUntil(e),
  };
}
