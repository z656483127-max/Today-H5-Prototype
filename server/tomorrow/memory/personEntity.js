// KG-03 同人节点合并（读时并查集，不迁移存储）。
// 借 Graphiti dedup_helpers.py 四段式的前两段：① exact 归一（lower/去空白 + 亲属同义表）② 别名词典/共指
// （唯一亲属称谓当桥：「我老婆王丽」→ 王丽 label=老婆 ↔ 老婆 节点）。弃后两段（模糊 MinHash/LSH、LLM 消歧）：
// 我们只有十几条边，模糊只会误并（research §3① 明确"短名不参与、阈值要高"）。
// 关键纪律：只有 UNIQUE_KIN 里的"唯一亲属称谓"能当桥；同事/朋友/客户这类泛称永不当桥，否则所有同事会被并成一个人。
// 纯函数、零依赖（node:crypto 为内置）；不会写盘，relations.json 结构不变。
import { createHash } from 'node:crypto';

// 唯一亲属称谓白名单：只有这些「叫法」可以当"人"的名字，也才可以当合并的桥。
export const UNIQUE_KIN = new Set([
  '妈妈', '爸爸', '老婆', '老公', '儿子', '女儿', '哥哥', '姐姐', '弟弟', '妹妹',
  '爷爷', '奶奶', '外婆', '外公', '姥爷', '姥姥', '媳妇', '丈夫', '妻子', '爱人',
  '孩子', '伴侣', '闺女', '男友', '女友', '男朋友', '女朋友', '岳父', '岳母', '公公', '婆婆',
]);

// 亲属常见同义叫法（从 memory/relationExtract.js 迁来，全仓唯一一份）。
// 每组第 0 项是归一键；例如 我妈/老妈/母亲 都归一成「妈妈」，于是 [{to:'我妈'},{to:'妈妈'}] 并成一个人。
export const KIN_SYNONYMS = [
  ['妈妈', '我妈', '老妈', '母亲', '妈'], ['爸爸', '我爸', '老爸', '父亲', '爸'],
  ['哥哥', '我哥', '哥'], ['姐姐', '我姐', '姐'], ['弟弟', '我弟', '弟'], ['妹妹', '我妹', '妹'],
  ['老婆', '媳妇', '妻子', '爱人'], ['老公', '丈夫', '爱人'], ['女儿', '闺女'],
  ['爷爷', '我爷爷'], ['奶奶', '我奶奶'], ['外婆', '姥姥'], ['外公', '姥爷'],
];

const KIN_GROUP = new Map();
for (const group of KIN_SYNONYMS) for (const word of group) if (!KIN_GROUP.has(word)) KIN_GROUP.set(word, group[0]);
const KIN_ORIGINALS = new Set(KIN_SYNONYMS.flat());
const KIN_SYNONYMS_BY_KEY = new Map(KIN_SYNONYMS.map((group) => [normalizeName(group[0]), group]));

const DEPTH_RANK = { core: 3, peripheral: 2, stranger: 1 };
const SUFFIX_END = /[总工处师哥姐弟妹叔姨伯]$/;
const HAN_NAME = /^[\u3400-\u4dbf\u4e00-\u9fff]{2,4}$/u;

// L2 关系时效：边的生命周期（旧边缺省 active = 向后兼容）。
//   suppressed（来源事实被删/转禁忌）的人物整卡不展示；ended/superseded 的边保留人物（前同事/已结束），
// 但「叫法 label」「别名桥」只认 active 边——否则换伴侣后旧「老婆」仍会把王丽和李婷并成一人。
const EDGE_STATUS = new Set(['active', 'superseded', 'ended', 'suppressed']);
export function edgeStatus(edge) {
  const s = edge && edge.status;
  return EDGE_STATUS.has(s) ? s : 'active';
}
export const isActiveEdge = (edge) => edgeStatus(edge) === 'active';
const isSuppressedEdge = (edge) => edgeStatus(edge) === 'suppressed';

// 关系页时效文案：前同事 / 已结束 / 已抑制。
// 有「active 且带叫法」的边时这个人仍是现任关系（不加时效标签）；只剩不带叫法的观察边时，
// 若历史上有跳槽导致的前同事关系，仍显示「前同事」（叫法已被时效过滤掉，标签由历史状态补）。
export function relationStateText(edges) {
  const list = Array.isArray(edges) ? edges : [];
  const labeledActive = list.some((e) => isActiveEdge(e) && String((e && e.label) || '').trim());
  if (labeledActive) return '';
  if (list.some((e) => edgeStatus(e) === 'ended' && e && e.endedReason === 'job_change' && /同事|同僚/.test(String(e.label || '')))) return '前同事';
  if (!list.some(isActiveEdge)) return list.length ? '已结束' : '';
  return '';
}

// 一人（并查集组）的关系历史：旧叫法 + 生命周期变更（关系页详情展示，最多 10 条，按时间升序）。
function buildHistory(edges) {
  const rows = [];
  for (const edge of edges) {
    const base = {
      label: String(edge.label || ''),
      status: edgeStatus(edge),
      at: Number.isFinite(Number(edge.updatedAt)) ? Number(edge.updatedAt) : null,
      from: Number.isFinite(Number(edge.validFrom)) ? Number(edge.validFrom) : null,
      to: Number.isFinite(Number(edge.validTo)) ? Number(edge.validTo) : null,
      reason: edge.endedReason || edge.suppressReason || '',
    };
    for (const h of Array.isArray(edge.labelHistory) ? edge.labelHistory : []) {
      rows.push({ ...base, label: String(h.label || ''), status: 'superseded_label', at: Number.isFinite(Number(h.at)) ? Number(h.at) : null });
    }
    rows.push(base);
    for (const h of Array.isArray(edge.statusHistory) ? edge.statusHistory : []) {
      rows.push({ label: base.label, status: EDGE_STATUS.has(h && h.status) ? h.status : base.status, at: Number.isFinite(Number(h && h.at)) ? Number(h.at) : null, reason: (h && h.reason) || '' });
    }
  }
  rows.sort((a, b) => (a.at || 0) - (b.at || 0));
  return rows.slice(-10);
}

export function normalizeName(value) {
  return String(value == null ? '' : value).replace(/\s+/g, '').toLowerCase();
}

// 归一键：亲属同义词收敛到组头，其余只做大小写/空白归一。
export function kinKey(value) {
  const normalized = normalizeName(value);
  return KIN_GROUP.get(normalized) || normalized;
}

// 老边的来源推断：模型版 from='我'；规则版 from=actor；其余（关系页手建的 from 不是本人）按 manual。
export function originOf(edge, actor = '') {
  const from = String((edge && edge.from) || '').trim();
  if (from === '我') return 'model';
  if (actor && from === String(actor)) return 'rule';
  return 'manual';
}

const strengthOf = (edge) => {
  const n = Number(edge && edge.strength);
  return Number.isFinite(n) && n > 0 ? n : 1;
};

function kinAliases(word) {
  const normalized = normalizeName(word);
  if (!normalized) return [];
  const head = KIN_GROUP.get(normalized) || normalized;
  const group = KIN_SYNONYMS_BY_KEY.get(head);
  return group ? group.filter((x) => x !== word) : [];
}

// 展示名优先"像真人名"的（中文 2–4 字、不以称谓后缀结尾、不是亲属叫法），否则退回最亲的称呼。
function looksLikePersonName(name) {
  const text = String(name || '');
  if (!HAN_NAME.test(text)) return false;
  if (UNIQUE_KIN.has(text) || KIN_ORIGINALS.has(text)) return false;
  if (SUFFIX_END.test(text)) return false;
  return true;
}

function originPriority(origins) {
  if (origins.includes('manual')) return 'manual';
  if (origins.includes('model')) return 'model';
  return origins[0] || 'rule';
}

function keyOf(edges) {
  const keys = [...new Set(edges.map((e) => kinKey(e.to)))].sort();
  return 'per-' + createHash('sha256').update(keys.join('|')).digest('hex').slice(0, 16);
}

// 并查集：只拿「我 → 某人」和「actor → 某人」的边（关系页手动建的主题/地点节点不参与，免得把"工作"并进人）。
// 合并证据三类：
//   1) exact 归一：norm(nameA) === norm(nameB)（含亲属同义，如 妈妈/我妈/老妈）；
//   2) 别名桥：A.name === B.label 且 B.label ∈ UNIQUE_KIN（王丽（老婆） ↔ 老婆 节点）；
//   3) 双向传递：两条边都写同一个 UNIQUE_KIN 叫法时，经 2) 的桥自然并成一组。
// 不做模糊/拼音/编辑距离/LLM 消歧（research §3① 的四段式后两段；我们的数据量纯属风险）。
export function personEntities(edges, actor = '') {
  const list = (Array.isArray(edges) ? edges : []).filter((edge) => edge &&
    (edge.from === '我' || (actor && edge.from === actor)) &&
    edge.to && edge.to !== '我' && edge.to !== actor &&
    !isSuppressedEdge(edge));
  if (!list.length) return [];

  const parent = new Map();
  const find = (key) => {
    if (!parent.has(key)) parent.set(key, key);
    let root = key;
    while (parent.get(root) !== root) root = parent.get(root);
    let cursor = key;
    while (parent.get(cursor) !== root) {
      const next = parent.get(cursor);
      parent.set(cursor, root);
      cursor = next;
    }
    return root;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  // 顶点 = 边上的 to；唯一亲属称谓 label 也作为桥的顶点——但桥只认 active 边：
  // 失效的旧「老婆」边不能继续把新伴侣和旧人并成一人（L2 换伴侣场景）。
  for (const edge of list) {
    const nameKey = 'name:' + kinKey(edge.to);
    find(nameKey);
    const label = String(edge.label || '').trim();
    if (label && isActiveEdge(edge) && (UNIQUE_KIN.has(label) || UNIQUE_KIN.has(kinKey(label)))) union(nameKey, 'name:' + kinKey(label));
  }

  const groups = new Map();
  for (const edge of list) {
    const root = find('name:' + kinKey(edge.to));
    let group = groups.get(root);
    if (!group) {
      group = { edges: [], names: new Map(), labels: [], origins: [], updatedAt: 0 };
      groups.set(root, group);
    }
    group.edges.push(edge);
    const name = String(edge.to);
    group.names.set(name, (group.names.get(name) || 0) + strengthOf(edge));
    const label = String(edge.label || '').trim();
    // 叫法只取 active 边：失效的旧「老婆」不再显示在这个人身上（历史进 history）。
    if (label && isActiveEdge(edge) && !group.labels.includes(label)) group.labels.push(label);
    const origin = originOf(edge, actor);
    if (!group.origins.includes(origin)) group.origins.push(origin);
    const at = Number(edge.updatedAt);
    if (Number.isFinite(at) && at > group.updatedAt) group.updatedAt = at;
  }

  return [...groups.values()].map((group) => {
    let depth = 'stranger';
    for (const edge of group.edges) if (DEPTH_RANK[edge.depth] > DEPTH_RANK[depth]) depth = edge.depth;
    const depthOfName = (name) => group.edges
      .filter((edge) => String(edge.to) === name)
      .reduce((best, edge) => Math.max(best, DEPTH_RANK[edge.depth] || 0), 0);
    const entries = [...group.names.entries()];
    const realNames = entries.filter(([name]) => looksLikePersonName(name));
    const byStrength = (a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
    let name;
    if (realNames.length) {
      name = realNames.sort(byStrength)[0][0];
    } else {
      // 没有能当名字的：取 depth 最亲的称呼；同深度按强度，再按出现顺序。
      const ranked = entries.map((entry, index) => ({ entry, index, rank: depthOfName(entry[0]) }));
      ranked.sort((a, b) => b.rank - a.rank || byStrength(a.entry, b.entry) || a.index - b.index);
      name = ranked[0].entry[0];
    }

    const aliases = [];
    const pushAlias = (alias) => {
      const text = String(alias || '').trim();
      if (!text || text === name || aliases.includes(text)) return;
      aliases.push(text);
    };
    for (const [member] of entries) pushAlias(member);
    for (const label of group.labels) pushAlias(label);
    for (const source of [...entries.map(([member]) => member), ...group.labels]) for (const alias of kinAliases(source)) pushAlias(alias);

    const rep = group.edges
      .filter((edge) => String(edge.to) === name)
      .sort((a, b) => (DEPTH_RANK[b.depth] || 0) - (DEPTH_RANK[a.depth] || 0) || strengthOf(b) - strengthOf(a))[0]
      || group.edges.slice().sort((a, b) => (DEPTH_RANK[b.depth] || 0) - (DEPTH_RANK[a.depth] || 0) || strengthOf(b) - strengthOf(a))[0];
    const strength = Math.round(group.edges.reduce((sum, edge) => sum + strengthOf(edge), 0) * 1000) / 1000;
    const origin = originPriority(group.origins);
    const state = group.edges.some(isActiveEdge) ? 'active' : 'former';
    return {
      key: keyOf(group.edges),
      name,
      aliases,
      labels: [...group.labels],
      depth,
      strength,
      origins: [...group.origins],
      origin,
      edgeIds: group.edges.map((edge) => edge.id).filter((id) => typeof id === 'string' && id),
      updatedAt: group.updatedAt || undefined,
      // L2 时效：前同事/已结束 + 关系历史（旧叫法/labelHistory/生命周期变更）。
      status: state,
      statusText: relationStateText(group.edges),
      history: buildHistory(group.edges),
      validFrom: group.edges.reduce((min, edge) => Number.isFinite(Number(edge.validFrom)) && (!Number.isFinite(min) || Number(edge.validFrom) < min) ? Number(edge.validFrom) : min, NaN) || undefined,
      validTo: state === 'former'
        ? (group.edges.reduce((max, edge) => Number.isFinite(Number(edge.validTo)) && Number(edge.validTo) > max ? Number(edge.validTo) : max, 0) || undefined)
        : undefined,
      edge: rep ? {
        id: rep.id || '', from: rep.from, to: rep.to, kind: rep.kind, depth: rep.depth,
        strength: strengthOf(rep), ...(rep.label ? { label: rep.label } : {}),
      } : null,
    };
  });
}

/** 给 1 跳检索用的人物节点：名字 + 别名（含亲属同义展开）+ 实体键/边 id（trace 用）。 */
export function personNodes(edges, actor = '') {
  return personEntities(edges, actor).map((entity) => ({
    name: entity.name,
    aliases: entity.aliases,
    entityKey: entity.key,
    edgeIds: entity.edgeIds,
  }));
}
