// P1-D 记忆 ↔ 工作 写入侧链接 helper（L4 · 2026-12-14）
// 职责（纯读 + 只回值，不直接写存储；写由调用方走各自既有写入口）：
//   ① selectRelevantMemoryRefs：按「用户本轮原文 / 任务标题」从本人当前生效记忆里取 topN 真实 fact（与 searchOwnerMemory 同口径：
//      store.search(FTS) + 主题事实，要求词面二元组重合；仅 fact/goal；排除污染/失效/被取代/过期/taboo/denied）。
//      返回带 label/excerpt/topic/type/source 的明细，调用方落盘到 task.result.memoryRefs / memoryLinks。
//   ② taskMemoryLinks / taskMemoryRefIds：从已落盘的 task.result.memoryLinks / result.memoryRefs（兼容 task.memoryLinks / task.memoryRefs）
//      读出 factId 明细（去重保序、有界），供读口 workMemory / memoryAnchors 复用。
//   ③ resolveWorkLink：确定性的「任务/项目上下文」解析——只认 (a) 显式传入且属于本人的 id、(b) 文本中出现完整任务标题且唯一、
//      (c) 文本中出现完整项目名且唯一；多候选/短标题/歧义一律不猜。返回 taskLinkBasis / projectLinkBasis 供落盘留痕。
//   ④ assignTaskProject：任务归属项目走 taskGraphStore.updateTaskOrganization（既有写入口；失败返回 ok:false，不抛）。
// 分层：application(L4) → memory(L3)/authn ownerStore(L3)/projects(L3) 相邻；不写库、不调模型。
import { createMemoryStore, tokenizeCjkBigrams, currentAffirmedFacts } from '../memory.js';
import { isPollutionFact } from '../memory/conceptLexicon.js';
import { storeForOwner } from '../authn/ownerStore.js';
import { listProjects } from '../projects/projectStore.js';
import { updateTaskOrganization } from '../projects/taskGraphStore.js';

export const TASK_MEMORY_REFS_MAX = 3;
export const TASK_MEMORY_LINKS_MAX = 20;
export const TASK_LINK_LABEL_MAX = 80;
export const TASK_LINK_EXCERPT_MAX = 200;
export const WORK_LINK_TEXT_MAX = 2000;
export const WORK_LINK_NAME_MIN = 3; // 任务标题至少 3 字才参与文本包含匹配（避免「开会」这类短词误配）
export const PROJECT_LINK_NAME_MIN = 2;
// R8（2026-12-15）：产物（artifact）的记忆来源要比任务更严——最多 4 条、且必须命中 ≥2 个「非泛词」二元组。
export const ARTIFACT_MEMORY_REFS_MAX = 4;
export const ARTIFACT_MEMORY_MIN_HITS = 2;
// 泛词二元组：只说明「要什么形态 / 怎么做 / 什么时候」的词，不代表内容主题。
// 反例（线上实测）：用户说「帮我做一个今日ai动态的可视化材料」，单靠「材料 / 做成」就把无关记忆「做成材料」登记成唯一来源。
// 这些词不能单独构成记忆相关；artifact strict 模式还要求至少 2 个非泛词命中。
export const GENERIC_RELEVANCE_BIGRAMS = new Set([
  // 产出物形态 / 材料名词
  '材料', '文档', '页面', '报告', '周报', '月报', '日报', '简报', '总结', '汇报', '方案', '计划', '清单',
  '表格', '演示', '幻灯', '灯片', '可视', '视化', '看板', '仪表', '表盘', '图片', '图表', '格式', '版本',
  '内容', '文件', '文本', '文字', '纪要', '白皮书', '企划', '提案', '复盘', '评审', '草稿', '输出', '产物', '作品',
  // 请求 / 动作
  '帮我', '帮忙', '麻烦', '请你', '给我', '我想', '我要', '想要', '需要', '可以', '生成', '整理', '做成',
  '做一', '做份', '做个', '一份', '一个', '写一', '写份', '写个', '出一', '出份', '弄一', '来个', '准备',
  '起草', '梳理', '汇总', '盘点', '列出', '列一', '导出', '转成', '改成', '改为', '换成', '更新', '补充',
  '加上', '压缩', '扩写', '精简', '润色', '改写', '换一', '加一', '补一', '看看', '一下',
  // 时间 / 泛化限定
  '今日', '今天', '每日', '每天', '本周', '这周', '最近', '近期', '当前', '最新', '现在', '当日', '关于',
  '有关', '以及', '并且', '然后', '这个', '那个', '哪些', '什么', '怎么', '如何', '是否', '具体', '相关',
  '主要', '一些', '进行', '给我', '我要',
  // 研究 / 资讯泛词（真正的主题由其它二元组承担）
  '动态', '新闻', '资讯', '要闻', '热点', '快讯', '早报', '晚报', '头条', '报道', '消息', '趋势', '行情',
  '调研', '研究', '分析', '盘点',
  // 英文泛词（小写）
  'ai', 'ppt', 'pdf', 'word', 'excel', 'app', 'h5', 'top', 'new', 'daily', 'news', 'report', 'update',
  'make', 'the', 'and', 'for', 'with', 'from',
]);
export function isGenericRelevanceBigram(token) {
  const t = String(token == null ? '' : token).toLowerCase();
  return t.length < 2 || GENERIC_RELEVANCE_BIGRAMS.has(t);
}

const cleanInline = (v, max = 200) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const strArray = (v) => (Array.isArray(v) ? v : []);

/**
 * 本轮原文 / 标题 → 本人当前生效的相关记忆 topN（真实 factId，不猜）。
 * 与 searchOwnerMemory 的词面分路同口径：store.search(scope=global) + 主题事实，二元组有重合才收。
 * 失败/无命中一律返回 []（不阻断调用方的主流程）。
 */
export function selectRelevantMemoryRefs(actor, { query, limit = TASK_MEMORY_REFS_MAX, now = Date.now(), store = null, strict = false } = {}) {
  if (typeof actor !== 'string' || !actor.trim()) return [];
  const q = cleanInline(query, 200);
  if (!q) return [];
  const terms = new Set(tokenizeCjkBigrams(q).filter((w) => w.length >= 2));
  if (!terms.size) return [];
  const nowMs = Number.isFinite(now) ? now : Date.now();
  const lim = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 10) : (strict ? ARTIFACT_MEMORY_REFS_MAX : TASK_MEMORY_REFS_MAX);
  const minHits = strict ? ARTIFACT_MEMORY_MIN_HITS : 1;
  let mem = store;
  try { if (!mem) mem = createMemoryStore(); } catch { return []; }
  const candidates = [];
  try {
    const found = mem.search({ actor, scope: 'global', q, limit: 12 });
    if (found && found.ok === true && Array.isArray(found.items)) candidates.push(...found.items);
  } catch { /* 检索失败只少一类候选 */ }
  try {
    const snap = mem.profileSnapshot(actor);
    if (snap && snap.ok === true && snap.state && Array.isArray(snap.state.facts)) {
      for (const f of snap.state.facts) if (f && f.scope === 'theme' && (f.actor === undefined || f.actor === actor)) candidates.push(f);
    }
  } catch { /* 主题事实读失败只少一类候选 */ }
  let active = [];
  try { active = currentAffirmedFacts(candidates); } catch { active = []; }
  const out = [];
  const seen = new Set();
  for (const f of active) {
    if (!f || typeof f.factId !== 'string' || !f.factId) continue;
    if (f.actor !== undefined && f.actor !== actor) continue;
    if (f.type === 'taboo' || isPollutionFact(f)) continue;
    if (f.supersededBy) continue;
    if (f.expiresAt != null && f.expiresAt <= nowMs) continue;
    if (f.certainty === 'denied') continue;
    if (seen.has(f.factId)) continue;
    const text = String(f.text || '').trim();
    if (!text) continue;
    // R8：只认「非泛词」二元组重合；strict（artifact）还要 ≥2 个不同命中——「做成材料 / 材料 / 今日动态」不再单独拉来源。
    const hits = new Set(tokenizeCjkBigrams(text).filter((w) => terms.has(w) && !isGenericRelevanceBigram(w)));
    if (hits.size < minHits) continue;
    seen.add(f.factId);
    out.push({
      factId: f.factId,
      label: cleanInline(text, TASK_LINK_LABEL_MAX),
      excerpt: cleanInline(text, TASK_LINK_EXCERPT_MAX),
      topic: typeof f.topic === 'string' && f.topic ? f.topic.slice(0, 40) : null,
      type: f.type === 'goal' ? 'goal' : 'fact',
      source: typeof f.source === 'string' && f.source ? cleanInline(f.source, 80) : null,
      matchedBy: 'memory_search_lexical',
    });
    if (out.length >= lim) break;
  }
  return out;
}

/** 从任务已落盘字段读 memoryRefs 明细（兼容字符串 factId 与对象 {factId|memoryId|id}；去重保序）。 */
export function taskMemoryLinks(task) {
  if (!task || typeof task !== 'object') return [];
  const result = task.result && typeof task.result === 'object' ? task.result : null;
  const raw = [];
  for (const src of [result, task]) {
    if (!src) continue;
    if (Array.isArray(src.memoryLinks)) raw.push(...src.memoryLinks);
    if (Array.isArray(src.memoryRefs)) raw.push(...src.memoryRefs);
  }
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    let factId = '';
    let detail = null;
    if (typeof item === 'string') factId = cleanInline(item, 120);
    else if (item && typeof item === 'object' && !Array.isArray(item)) {
      detail = item;
      factId = cleanInline(item.factId || item.memoryId || item.id || '', 120);
    }
    if (!factId || seen.has(factId)) continue;
    seen.add(factId);
    out.push({
      factId,
      label: cleanInline(detail && (detail.label || detail.excerpt) || '', TASK_LINK_LABEL_MAX) || null,
      excerpt: cleanInline(detail && (detail.excerpt || detail.label) || '', TASK_LINK_EXCERPT_MAX) || null,
      topic: detail && typeof detail.topic === 'string' && detail.topic ? detail.topic.slice(0, 40) : null,
      type: detail && typeof detail.type === 'string' && detail.type ? detail.type.slice(0, 20) : null,
      source: detail && typeof detail.source === 'string' && detail.source ? cleanInline(detail.source, 80) : null,
      matchedBy: detail && typeof detail.matchedBy === 'string' && detail.matchedBy ? detail.matchedBy.slice(0, 40) : null,
    });
    if (out.length >= TASK_MEMORY_LINKS_MAX) break;
  }
  return out;
}

export function taskMemoryRefIds(task) {
  return taskMemoryLinks(task).map((x) => x.factId);
}

/** 按 (owner, taskId) 读任务存储的完整行再取 memoryLinks（getTaskGraph 等组织投影不含 result，这里直接走 owner store）。 */
export function loadTaskMemoryLinks(actor, taskId) {
  if (typeof actor !== 'string' || !actor.trim() || !taskId) return [];
  try {
    const t = storeForOwner(actor).tasks.get(String(taskId));
    return t ? taskMemoryLinks(t) : [];
  } catch { return []; }
}

function pickUniqueByLongestName(candidates, nameOf) {
  const list = (candidates || []).filter((x) => x).slice().sort((a, b) => nameOf(b).length - nameOf(a).length || String(a.id).localeCompare(String(b.id)));
  if (!list.length) return null;
  if (list.length === 1) return list[0];
  // 仅当最长名严格长于其余候选时才认为唯一（同长度不同对象 = 歧义，不猜）
  return nameOf(list[0]).length > nameOf(list[1]).length ? list[0] : null;
}

/**
 * 确定性的任务/项目上下文解析（只读）。
 * - 显式 id：必须属于本人且存在，否则忽略（不把越权 id 写进关联）；
 * - 文本匹配：完整任务标题（≥3 字，排除已取消）唯一出现在文本中 → 任务；完整项目名（≥2 字）唯一 → 项目；歧义不猜；
 * - 任务命中时其 projectId 一并带出（若调用方未显式给 projectId）。
 * 返回 { taskId, projectId, taskLinkBasis, projectLinkBasis }；basis ∈ explicit|task_title_match|project_name_match|task|null。
 */
export function resolveWorkLink(actor, { text = '', taskId = null, projectId = null, allowTaskMatch = true } = {}) {
  const out = { taskId: null, projectId: null, taskLinkBasis: null, projectLinkBasis: null };
  if (typeof actor !== 'string' || !actor.trim()) return out;
  let store = null;
  try { store = storeForOwner(actor); } catch { return out; }
  let tasks = [];
  try { const rows = store.tasks.list({ limit: 1000 }); tasks = Array.isArray(rows) ? rows : []; } catch { tasks = []; }
  let projects = [];
  try { const rows = listProjects(actor); projects = Array.isArray(rows) ? rows : []; } catch { projects = []; }

  const explicitTask = cleanInline(taskId, 100);
  if (explicitTask) {
    let t = null;
    try { t = store.tasks.get(explicitTask) || tasks.find((x) => x && String(x.id) === explicitTask) || null; } catch { t = null; }
    if (t && t.id) { out.taskId = String(t.id); out.taskLinkBasis = 'explicit'; }
  }
  const explicitProject = cleanInline(projectId, 100);
  if (explicitProject && projects.some((p) => p && String(p.id) === explicitProject)) {
    out.projectId = explicitProject; out.projectLinkBasis = 'explicit';
  }

  const body = cleanInline(text, WORK_LINK_TEXT_MAX).toLowerCase();
  if (body) {
    if (allowTaskMatch && !out.taskId) {
      const hits = tasks.filter((t) => {
        if (!t || !t.id) return false;
        const name = String(t.name || t.title || '').trim();
        if (name.length < WORK_LINK_NAME_MIN) return false;
        if (t.disposition === 'cancelled' || t.status === 'cancelled' || t.status === 'canceled') return false;
        return body.includes(name.toLowerCase());
      });
      const picked = pickUniqueByLongestName(hits, (t) => String(t.name || t.title || '').trim());
      if (picked) {
        out.taskId = String(picked.id); out.taskLinkBasis = 'task_title_match';
        if (!out.projectId && picked.projectId) { out.projectId = String(picked.projectId); out.projectLinkBasis = 'task'; }
      }
    }
    if (!out.projectId) {
      const hits = projects.filter((p) => {
        if (!p || !p.id) return false;
        const name = String(p.name || '').trim();
        if (name.length < PROJECT_LINK_NAME_MIN) return false;
        return body.includes(name.toLowerCase());
      });
      const picked = pickUniqueByLongestName(hits, (p) => String(p.name || '').trim());
      if (picked) { out.projectId = String(picked.id); out.projectLinkBasis = 'project_name_match'; }
    }
  }
  if (out.taskId && !out.projectId) {
    const t = tasks.find((x) => x && String(x.id) === out.taskId) || null;
    if (t && t.projectId) { out.projectId = String(t.projectId); out.projectLinkBasis = 'task'; }
  }
  return out;
}

/** 任务归属项目（既有 taskGraphStore 写入口；best-effort，失败不抛、不阻断建任务）。 */
export function assignTaskProject(actor, taskId, projectId) {
  if (!actor || !taskId || !projectId) return { ok: false, code: 'invalid_input' };
  try { return updateTaskOrganization(actor, taskId, { projectId }); } catch { return { ok: false, code: 'storage_error' }; }
}

export default {
  selectRelevantMemoryRefs,
  taskMemoryLinks,
  taskMemoryRefIds,
  loadTaskMemoryLinks,
  resolveWorkLink,
  assignTaskProject,
  TASK_MEMORY_REFS_MAX,
  TASK_MEMORY_LINKS_MAX,
  TASK_LINK_LABEL_MAX,
  TASK_LINK_EXCERPT_MAX,
  ARTIFACT_MEMORY_REFS_MAX,
  ARTIFACT_MEMORY_MIN_HITS,
  GENERIC_RELEVANCE_BIGRAMS,
  isGenericRelevanceBigram,
};
