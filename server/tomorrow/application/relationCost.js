// 方式：任务原话与已知关系节点。类型：家庭、商务、心情、未知。
// 时间：每次候选送出前重判。权重：比较误说和漏说的代价，不存新画像。呈现：克制尺度与可核对依据。
const costs = {
  family: { wrongCost: 'low', silenceCost: 'high', stance: 'say_more', minConfidence: 0.55 },
  business: { wrongCost: 'high', silenceCost: 'medium', stance: 'say_less', minConfidence: 0.85 },
  mood: { wrongCost: 'high', silenceCost: 'uncertain', stance: 'think_first', minConfidence: 0.9 },
  unknown: { wrongCost: 'uncertain', silenceCost: 'uncertain', stance: 'say_less', minConfidence: 0.85 },
};

export function costTable(category) {
  return { ...costs[Object.hasOwn(costs, category) ? category : 'unknown'] };
}

const roles = {
  family: /家人|父母|爸妈|妈妈|爸爸|母亲|父亲|伴侣|孩子|爷爷|奶奶/u,
  business: /客户|供应商|合同|签约|报价|商务|老板|合作方/u,
  mood: /心情|情绪|不开心|难过|焦虑|伤心/u,
};

const explicitContext = {
  family: /(?:我|你|他|她)(?:妈|爸)(?!的?老板|的?客户)/u,
  business: /团队(?:里|内|中)[^。！？；\n]{0,10}(?:想走|离职|辞职|离开团队)/u,
  mood: /(?:我|你|他|她)(?:最近|这几天|是不是|会不会|感觉|好像|现在){0,3}(?:工作|生活|心理)?压力(?:太大|很大|有点大|过大)/u,
};

export function relationCostOf({ text, scene, relations = [] } = {}) {
  const source = typeof text === 'string' ? text : '';
  const nodes = Array.isArray(relations) ? relations.filter(node => typeof node?.name === 'string' && node.name.trim() &&
    node.name.length >= 2 && source.includes(node.name) && Object.hasOwn(roles, node.category)) : [];
  const categories = new Set(nodes.map(node => node.category));
  for (const [category, pattern] of Object.entries(roles)) {
    if (pattern.test(source) || explicitContext[category].test(source)) categories.add(category);
  }
  const category = categories.size === 1 ? [...categories][0] : 'unknown';
  const basis = categories.size > 1 ? 'conflicting_evidence' : category === 'unknown' ? 'insufficient_evidence' :
    nodes.length ? 'matched_relation' : 'explicit_wording';
  return { category, ...costTable(category), basis, scene: scene ?? null };
}

export function relationCostNodes(edges) {
  return edges.flatMap(({ kind, from, to }) => {
    if (kind !== 'fact') return [];
    // The store persists labels on endpoints and graph depth separately.
    const categoryOfRole = node => Object.entries(roles).find(([, pattern]) => pattern.exec(node)?.[0] === node)?.[0];
    const fromRole = categoryOfRole(from), toRole = categoryOfRole(to);
    if (Boolean(fromRole) === Boolean(toRole)) return [];
    const name = fromRole ? to : from;
    if (!name || /^(?:本人|自己|我|用户)$/u.test(name)) return [];
    return [{ name, category: fromRole || toRole }];
  });
}
