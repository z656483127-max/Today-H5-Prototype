// 方式：核对三个可定位的观察点和原始记录中的前后关联。
// 类型：可验证的可能路径，结论仍交由用户。
// 时间：必须有严格先后顺序，缺任一节点就降为无依据。
// 权重：至少两种判断维度；顺序和关联不能单独证明因果。
// 呈现：用问题引出，原样引用依据，同时明确还要验证什么。
const DIMENSIONS = new Set(['body', 'mind', 'task', 'relationship']);
const PREACHING = /你应该|建议你|要记得/u;
const id = value => typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= 128;
const timestamp = value => typeof value === 'number' && Number.isFinite(new Date(value).getTime());
const missing = reason => ({ ok: false, chain: [], wording: null, reason });

export function buildCausalChain({ evidence } = {}) {
  if (!Array.isArray(evidence) || evidence.length !== 3) return missing('missing_evidence');
  if (evidence.some(point => !id(point?.id) || !DIMENSIONS.has(point.dimension) || !timestamp(point.at) ||
      typeof point.text !== 'string' || !point.text.trim() || point.text.length > 160 || PREACHING.test(point.text))) {
    return missing('invalid_evidence');
  }
  const [start, middle, current] = [...evidence].sort((a, b) => a.at - b.at);
  if (new Set(evidence.map(point => point.id)).size !== 3 || start.at >= middle.at || middle.at >= current.at ||
      new Set(evidence.map(point => point.dimension)).size < 2 || start.linkedFrom != null ||
      middle.linkedFrom !== start.id || current.linkedFrom !== middle.id) {
    return missing('unverified_links');
  }
  const chain = [start, middle, current].map(({ id, dimension, at, text }) => ({ id, dimension, at, text }));
  const quotes = chain.map(point => '「' + point.text + '」').join(' → ');
  return {
    ok: true,
    chain,
    wording: '这几项变化是否常一起出现？记录顺序：' + quotes +
      '。可以对照另一天的同类记录，核对先后是否重现，并检查其间有没有其他变化。',
  };
}
