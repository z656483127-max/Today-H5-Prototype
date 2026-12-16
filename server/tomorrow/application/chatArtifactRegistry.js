// 聊天文档/可视化 → work-artifacts 登记 helper（L4 · 2026-12-15 第六轮 P0-1 R3）。
// 目标：聊天 generate_document / generate_visual_page 成功生成后，把真实产物登记进既有 work-artifacts 登记表，
// 与任务面板/规则产物共用同一张表与同一批读口（/api/tomorrow/artifacts、taskWork/projectWork、work/trace、
// memory anchors.workRefs、judgments）。
// 口径：
//   · 只登记元数据（hash/kind/title/filename/downloadUrl/previewUrl/docId/docVersion/关联/有界 sources/sections 引用），
//     不存 markdown/HTML 正文；产物字节仍在 generate/service 内容寻址目录（downloadUrl/previewUrl 不变）。
//   · 关联只认 resolveWorkLink：显式 taskId/projectId（须本人）优先 → 本轮用户原文里完整且唯一的任务标题（≥3 字）
//     → 唯一项目名；挂不上/歧义/他人 id 一律不猜，登记为独立 artifact（taskId/projectId 为空，仍进列表）。
//     命中依据写入 taskLinkBasis / projectLinkBasis（explicit|task_title_match|project_name_match|task）。
//   · 去重（同 owner 内，先命中即复用旧条目，不覆盖/不追加/不重新关联）：
//       ① 按 hash：同字节产物（重试/规则或任务面板已登记同一产物）；
//       ② 按 docId：同一文档实体多版本（含任务面板已登记的同一 docId）；
//       ③ 按确定性 requestKey：
//            document：docId ? 'chat-doc:doc:<docId>' : 'chat-doc:<hash>'
//            visual  ：'chat-visual:<sha256(title|subtitle|markdown)>'
//          （visual HTML 内嵌生成时间、文件名带随机串 → 每次 hash 不同；用输入内容指纹保证同一页面重试幂等。）
//   · sources：若关联到任务，先取该任务已落盘的 result.memoryRefs/memoryLinks（真实关联），再并本轮原文检索到的
//     本人当前生效记忆（selectRelevantMemoryRefs，≤10），加 task/project 来源；统一经 sanitizeArtifactSources
//     （≤20 条、按 type:id 去重、label≤120/excerpt≤200/source≤80、写入前脱敏）。不命中就没有来源（不编）。
//   · sections：给一个汇总节（id='body'），sourceRefs = project/task/记忆来源 id（去重保序），供 anchors.workRefs
//     与 trace 反查（memoryAnchors 同时扫 sections[].sourceRefs 与 sources[].factId/memoryId）。
//   · fail-open：本函数不抛错（内部 try/catch 返回 {ok:false,code}）；调用方（chat route）另套 try/catch + console.warn，
//     登记/关联失败不阻断文档下载与聊天回执。
//   · 旧文档不回填：只在 generate_document / generate_visual_page 新生成成功路径调用；不扫文档库/旧产物。
// 分层：application(L4) → workArtifactStore(L3) / workMemoryLinks(L4) / authn ownerStore(L3) / projects projectStore(L3)；
//       route(L5) 调用本文件（L5→L4 相邻）。
import { CHAT_RESEARCH_REGISTRY_KEY } from '../contracts/chatResearchRegistry.js';
import { saveRevisionMarkdown } from '../revisionStore.js';
import { createHash } from 'node:crypto';
import {
  getWorkArtifact, findWorkArtifactByRequestKey,
  registerWorkArtifact, sanitizeArtifactSources,
} from '../workArtifactStore.js';
import { resolveWorkLink, selectRelevantMemoryRefs, loadTaskMemoryLinks, ARTIFACT_MEMORY_REFS_MAX } from './workMemoryLinks.js';
// R7.1 V2 发现：产物被保留 fact 引用时，必须把真实引用投影成 fact.workRefs（否则正常用一次 materials 后 coverage 必达边掉红）。
import { projectFactWorkRefs } from './tasks.js';
import { storeForOwner } from '../authn/ownerStore.js';
import { getProject } from '../projects/projectStore.js';

const HASH_RE = /^[A-Za-z0-9_-]{64}$/;
const DOC_ID_RE = /^doc-[A-Za-z0-9_-]{1,100}$/;
const ARTIFACT_URL_PREFIX = '/api/generate/v1/artifacts/';
const ORIGIN_OF = Object.freeze({ document: 'chat.document', visual: 'chat.visual' });
const MEMORY_QUERY_LIMIT = 10; // selectRelevantMemoryRefs 上限（其内部再钳到 10）；总 sources 由 sanitize 钳到 20
const CONTENT_TEXT_MAX = 200000;
// R8 材料研究前置（2026-12-15）：真实联网研究来源的登记（additive；不是记忆、不是同 owner 内部实体）。
// 写端在 chat/reply.js（L2，不能 import 本 L4 模块）：同轮研究后写入进程内 registry（同一 Symbol.for 键），
// 本函数在 generate_* → registerChatArtifact 时按 actor+turnId（或 actor+conversationId+同 userText）取回。
export { CHAT_RESEARCH_REGISTRY_KEY };
const RESEARCH_MATCH_TTL_MS = 30 * 60 * 1000;
const WEB_SOURCES_MAX = 8;

/** 取回本轮材料研究结果（纯读 globalThis；只认同 owner；先 actor+turnId 精确命中，再回退 actor+会话+同原文+30 分钟内）。 */
export function recallChatResearch(actor, { turnId = null, conversationId = null, userText = '', nowMs = Date.now() } = {}) {
  try {
    const owner = typeof actor === 'string' ? actor.trim() : '';
    if (!owner) return null;
    const bucket = globalThis[CHAT_RESEARCH_REGISTRY_KEY];
    if (!bucket || !(bucket.entries instanceof Map) || !bucket.entries.size) return null;
    const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
    let hit = null;
    if (typeof turnId === 'string' && turnId) {
      for (const e of bucket.entries.values()) {
        if (e && e.actor === owner && e.turnId === turnId) { hit = e; break; }
      }
    }
    if (!hit) {
      const text = String(userText || '').replace(/\s+/g, ' ').trim().slice(0, 300);
      if (text) {
        for (const e of bucket.entries.values()) {
          if (!e || e.actor !== owner) continue;
          if (String(e.conversationId || '') !== String(conversationId || '')) continue;
          if (Math.abs(now - Number(e.at || 0)) > RESEARCH_MATCH_TTL_MS) continue;
          if (String(e.userText || '').replace(/\s+/g, ' ').trim().slice(0, 300) !== text) continue;
          if (!hit || Number(e.at || 0) > Number(hit.at || 0)) hit = e;
        }
      }
    }
    if (!hit) return null;
    const r = hit.research && typeof hit.research === 'object' ? hit.research : {};
    return { ...r, at: hit.at, turnId: hit.turnId || null, conversationId: hit.conversationId || null, userText: hit.userText || '' };
  } catch { return null; }
}

/** 研究来源 → artifact.sources 的 web 条目（真实 URL；≤max 条；id=web:<url> 供 sections.sourceRefs 反查；url 由 workArtifactStore 保留）。 */
export function webSourcesFromResearch(research, { max = WEB_SOURCES_MAX } = {}) {
  const srcs = research && Array.isArray(research.sources) ? research.sources : [];
  const out = [];
  const seen = new Set();
  for (const s of srcs) {
    if (!s || typeof s !== 'object') continue;
    const url = typeof s.url === 'string' ? s.url.trim() : '';
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    const label = str(s.title || s.site || s.host || url, 120) || url.slice(0, 120);
    const excerpt = str(s.excerpt || s.body || s.snippet || '', 200);
    const source = str(s.site || s.host || '', 80);
    out.push({
      type: 'web', id: 'web:' + url, url, label,
      ...(excerpt ? { excerpt } : {}),
      ...(source ? { source } : {}),
    });
    if (out.length >= max) break;
  }
  return out;
}

const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const sha256 = (s) => createHash('sha256').update(String(s)).digest('hex');

/** visual 输入内容指纹（title+subtitle+markdown，仅用于幂等 requestKey；不落正文）。 */
export function visualContentFingerprint(content) {
  const c = content && typeof content === 'object' ? content : {};
  const norm = (v, max) => String(v == null ? '' : v).replace(/\r\n/g, '\n').slice(0, max);
  return sha256(JSON.stringify(['chat-visual/v1', norm(c.title, 200), norm(c.subtitle, 500), norm(c.markdown, CONTENT_TEXT_MAX)]));
}

/**
 * 登记一条聊天生成的文档/可视化产物（只增 work-artifacts 元数据；不动产物字节/回执）。
 * @param {object} input
 *   actor, kind('document'|'visual'), hash(64位), title, filename, downloadUrl, previewUrl?, docId?, docVersion?,
 *   conversationId?, turnId?, userText?(本轮用户原文，用于确定性关联与记忆检索),
 *   taskId?/projectId?(显式上下文，仍须属于本人；走 resolveWorkLink 校验), content?({title,subtitle,markdown}，visual 幂等指纹),
 *   source?('chat.document'|'chat.visual'), env?, nowMs?
 * @returns {{ok:true, registered:boolean, duplicate:boolean, dedupe:null|'hash'|'docId'|'requestKey', entry:object,
 *            taskId:string|null, projectId:string|null, taskLinkBasis:string|null, projectLinkBasis:string|null}
 *          |{ok:false, code:string, message?:string}}
 */
export function registerChatArtifact(input = {}) {
  try {
    const i = input && typeof input === 'object' ? input : {};
    const actor = typeof i.actor === 'string' ? i.actor.trim() : '';
    if (!actor || actor.length > 200) return { ok: false, code: 'artifact.invalid_input', message: 'owner required' };
    const kind = i.kind === 'document' || i.kind === 'visual' ? i.kind : null;
    if (!kind) return { ok: false, code: 'artifact.invalid_input', message: 'kind 必须是 document 或 visual' };
    const hash = typeof i.hash === 'string' ? i.hash : '';
    if (!HASH_RE.test(hash)) return { ok: false, code: 'artifact.invalid_input', message: 'hash 非法' };
    const downloadUrl = typeof i.downloadUrl === 'string' && i.downloadUrl.startsWith(ARTIFACT_URL_PREFIX) ? i.downloadUrl.slice(0, 300) : '';
    if (!downloadUrl) return { ok: false, code: 'artifact.invalid_input', message: 'downloadUrl 非法' };
    const previewRaw = typeof i.previewUrl === 'string' && i.previewUrl.startsWith(ARTIFACT_URL_PREFIX) ? i.previewUrl.slice(0, 300) : null;
    const env = i.env && typeof i.env === 'object' ? i.env : process.env;
    const nowMs = Number.isFinite(Number(i.nowMs)) ? Number(i.nowMs) : Date.now();
    const createdAt = new Date(nowMs).toISOString();
    const filename = str(i.filename, 200) || null;
    const title = str(i.title, 120) || str(filename, 120) || (kind === 'visual' ? '可视化页面' : '文档');
    const docIdRaw = typeof i.docId === 'string' ? i.docId.trim() : '';
    const docId = DOC_ID_RE.test(docIdRaw) ? docIdRaw : null;
    const docVersion = docId && i.docVersion !== null && i.docVersion !== undefined && Number.isFinite(Number(i.docVersion))
      ? Number(i.docVersion) : null;
    const conversationId = str(i.conversationId, 100) || null;
    const turnId = typeof i.turnId === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(i.turnId) ? i.turnId : null;
    const origin = i.source === 'chat.document' || i.source === 'chat.visual' ? i.source : ORIGIN_OF[kind];
    // R8：本轮材料研究来源（真实网页）；没有研究记录 → null（旧路径零变化）。
    const research = recallChatResearch(actor, {
      turnId, conversationId, userText: typeof i.userText === 'string' ? i.userText : '', nowMs,
    });
    const webSources = webSourcesFromResearch(research, { max: WEB_SOURCES_MAX });

    /* R7.1 D6（修订 R3「同 docId 只留首次版本」）：同一文档的**新版本**要进 /api/tomorrow/artifacts、任务材料、trace/W6，
       旧版本行保留（旧 hash 仍可下载、版本历史可查）。幂等键按「docId + 版本」：
         · document：有 docId → 'chat-doc:doc:<docId>:v<docVersion>'（缺 version 用 hash 后缀）；无 docId → 同 hash；
         · visual：输入内容指纹（HTML 含生成时间，hash 不稳定）。
       去重只按 ①同 hash（同字节产物/重试）②同 requestKey（同文档同版本重放）——不再按 docId 丢弃新版本。 */
    const requestKey = kind === 'document'
      ? (docId ? 'chat-doc:doc:' + docId + ':' + (docVersion !== null ? 'v' + docVersion : 'h' + hash.slice(0, 16)) : 'chat-doc:' + hash)
      : 'chat-visual:' + visualContentFingerprint(i.content);

    const dupOf = (entry, how) => ({
      ok: true, registered: false, duplicate: true, dedupe: how, entry,
      taskId: entry.taskId || null, projectId: entry.projectId || null,
      taskLinkBasis: entry.taskLinkBasis || null, projectLinkBasis: entry.projectLinkBasis || null,
    });
    const byHash = getWorkArtifact(actor, hash, { env });
    if (!byHash.ok) return { ok: false, code: byHash.code || 'artifact.storage_error', message: byHash.message };
    if (byHash.entry) return dupOf(byHash.entry, 'hash');
    const byKey = findWorkArtifactByRequestKey(actor, requestKey, { env });
    if (!byKey.ok) return { ok: false, code: byKey.code || 'artifact.storage_error', message: byKey.message };
    if (byKey.entry) return dupOf(byKey.entry, 'requestKey');

    // 关联：只认 resolveWorkLink（显式 id 须本人 → 文本唯一完整任务标题 → 唯一项目名；不猜）。
    let taskId = null; let projectId = null; let taskLinkBasis = null; let projectLinkBasis = null;
    try {
      const link = resolveWorkLink(actor, {
        text: typeof i.userText === 'string' ? i.userText : '',
        taskId: i.taskId || i.linkedTaskId || null,
        projectId: i.projectId || null,
      });
      if (link && typeof link === 'object') {
        taskId = link.taskId || null; projectId = link.projectId || null;
        taskLinkBasis = link.taskLinkBasis || null; projectLinkBasis = link.projectLinkBasis || null;
      }
    } catch { taskId = null; projectId = null; taskLinkBasis = null; projectLinkBasis = null; }

    // 归属校验：task 必须在本人 tasks 里；project 必须是本人项目；解析后不存在的关联一律丢弃（不硬挂）。
    let task = null; let project = null;
    if (taskId) {
      try { task = storeForOwner(actor).tasks.get(String(taskId)) || null; } catch { task = null; }
      if (!task || !task.id || (task.ownerId && task.ownerId !== actor)) {
        task = null; taskId = null; taskLinkBasis = null;
        if (projectLinkBasis === 'task') { projectId = null; projectLinkBasis = null; }
      }
    }
    if (projectId) {
      try { project = getProject(actor, projectId) || null; } catch { project = null; }
      if (!project || !project.id) { project = null; projectId = null; projectLinkBasis = null; }
    }
    if (task && !projectId && task.projectId) {
      try { project = getProject(actor, task.projectId) || null; } catch { project = null; }
      if (project && project.id) { projectId = String(project.id); projectLinkBasis = projectLinkBasis || 'task'; }
    }

    // 有界/脱敏 sources：project/task 元信息 + 任务已落盘 memoryLinks（优先）+ 本轮原文检索到的本人当前生效记忆。
    const rawSources = [];
    const seenSrc = new Set();
    const pushSrc = (s) => {
      if (!s || typeof s !== 'object' || !s.id) return;
      const key = String(s.type || '') + ':' + String(s.id);
      if (seenSrc.has(key)) return;
      seenSrc.add(key);
      rawSources.push(s);
    };
    if (project) pushSrc({ type: 'project', id: String(project.id), label: String(project.name || '').slice(0, 120), excerpt: '项目：' + String(project.name || '') });
    if (task) {
      const taskName = String(task.name || task.title || '未命名任务').slice(0, 120);
      pushSrc({ type: 'task', id: String(task.id), label: taskName, excerpt: '任务：' + taskName });
    }
    // 真实网页来源优先于记忆来源（研究材料的外部事实依据）。
    for (const w of webSources) pushSrc(w);
    const memRefs = [];
    if (taskId) {
      try { for (const m of loadTaskMemoryLinks(actor, taskId) || []) memRefs.push(m); } catch { /* 任务记忆读不到只少来源 */ }
    }
    try {
    // 2026-12-15：附件/任务材料标记不是主题词；剥掉再检索记忆，避免「我周五要交方案…」这类无关记忆冒充材料来源。
    const query = typeof i.userText === 'string'
      ? i.userText.replace(/〔附件：[^〔〕\n]{1,160}〕/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 2000) : '';
      /* R8：artifact 记忆来源比任务更严——strict（≥2 个非泛词 bigram 命中）且最多 ARTIFACT_MEMORY_REFS_MAX 条；
         研究材料轮只带 ≤2 条强相关记忆（避免「做成材料」这类泛词记忆冒充来源）。 */
      const memLimit = research ? Math.min(2, ARTIFACT_MEMORY_REFS_MAX) : ARTIFACT_MEMORY_REFS_MAX;
      if (query) for (const m of selectRelevantMemoryRefs(actor, { query, limit: memLimit, now: nowMs, strict: true }) || []) memRefs.push(m);
    } catch { /* 检索失败只少来源 */ }
    for (const m of memRefs) {
      if (!m || typeof m.factId !== 'string' || !m.factId) continue;
      const label = str(m.label || m.excerpt || m.factId, 120);
      const excerpt = str(m.excerpt || m.label || '', 200);
      pushSrc({
        type: 'memory', id: m.factId, factId: m.factId, memoryId: m.factId,
        label, excerpt, ...(m.source ? { source: str(m.source, 80) } : {}),
      });
    }
    const sources = sanitizeArtifactSources(rawSources);

    // sections 汇总节：sourceRefs = project/task/记忆来源 id（去重保序），供 anchors.workRefs / trace 反查。
    const refs = [];
    const seenRef = new Set();
    const addRef = (x) => { const s = String(x == null ? '' : x); if (!s || seenRef.has(s)) return; seenRef.add(s); refs.push(s); };
    if (projectId) addRef(projectId);
    if (taskId) addRef(taskId);
    for (const s of sources) addRef(s.type === 'memory' ? (s.factId || s.memoryId || s.id) : s.id);

    // R7.1 D5：材料缺口来自正文后处理（tidyMaterialMarkdownWithGaps）——与正文「需要你确认」条数一致；最多 3 条，集中一节。
    const materialGaps = (() => {
      // R8：研究不足/失败的局限说明也进 gaps（排在正文缺口前，≤3 条总上限）；没有研究记录 → 与旧行为逐字一致。
      const researchGaps = research && Array.isArray(research.gaps) ? research.gaps : [];
      const raw = [...researchGaps, ...(Array.isArray(i.gaps) ? i.gaps : [])];
      const out = [];
      for (const g of raw) {
        const need = (typeof g === 'string' ? g : (g && typeof g.need === 'string' ? g.need : '')).replace(/\s+/g, ' ').trim().slice(0, 160);
        // 聊天产物登记只有一节 sections=[{id:'body'}]：缺口 sectionId 记 'body'（与空节判定一致：有 declared gap 不算空节）。
        if (need && !out.some((x) => x.need === need)) out.push({ sectionId: 'body', need });
        if (out.length >= 3) break;
      }
      return out;
    })();
    // R9.0 修订底稿正文不进 work-artifacts（保持元数据表精简/不落正文）；只写 owner-scoped 修订存储。
    const revisionHas = typeof i.revisionMarkdown === 'string' && i.revisionMarkdown.trim();
    const revisionSaved = revisionHas ? saveRevisionMarkdown({ actor, hash, markdown: i.revisionMarkdown, env }) : null;
    const entry = {
      owner: actor,
      hash,
      kind,
      template: null, // 聊天文档/页面不走工作模板（不冒充 proposal/weekly 等）；UI 容忍 null
      title,
      filename: filename || title,
      downloadUrl,
      previewUrl: previewRaw,
      ...(docId ? { docId, docVersion } : {}),
      projectId,
      taskId,
      conversationId,
      requestKey,
      origin, // 'chat.document' | 'chat.visual'（只增字段；读口旧字段不变）
      ...(turnId ? { turnId } : {}),
      gaps: materialGaps,
      sourcesCount: sources.length,
      sections: [{ id: 'body', kind: 'text', title: '正文', sourceRefs: refs }],
      ...(sources.length ? { sources } : {}),
      ...(taskLinkBasis ? { taskLinkBasis } : {}),
      // R9.0：修订底稿在 revisionStore；登记表只留存在标记（不落正文）供「按用户描述修订」找到上一版。
      ...(revisionSaved && revisionSaved.ok ? { revisionStored: true } : {}),
      ...(projectLinkBasis ? { projectLinkBasis } : {}),
      createdAt,
    };
    const reg = registerWorkArtifact(entry, { env });
    if (!reg || reg.ok !== true) {
      return { ok: false, code: (reg && reg.code) || 'artifact.storage_error', message: (reg && reg.message) || '产物登记失败' };
    }
    // R7.1 D1 写侧：只把本产物真实引用且同 owner 存在的 fact 投影到 fact.workRefs（no-op/不造引用；失败 fail-open）。
    try {
      const refIds = [...new Set([...(Array.isArray(refs) ? refs : []), ...(Array.isArray(sources) ? sources.map((s) => s && (s.factId || s.id)) : [])])]
        .filter((x) => typeof x === 'string' && x.startsWith('fact-'));
      if (refIds.length) projectFactWorkRefs(actor, refIds, { type: 'artifact', id: (reg.entry && reg.entry.hash) || hash, basis: 'artifact_sources' });
    } catch { /* 投影失败不阻断产物登记/下载 */ }
    if (reg.duplicate) {
      return { ok: true, registered: false, duplicate: true, dedupe: 'requestKey', entry: reg.entry,
        taskId: reg.entry.taskId || null, projectId: reg.entry.projectId || null,
        taskLinkBasis: reg.entry.taskLinkBasis || null, projectLinkBasis: reg.entry.projectLinkBasis || null };
    }
    return {
      ok: true, registered: true, duplicate: false, dedupe: null, entry: reg.entry || entry,
      taskId, projectId, taskLinkBasis, projectLinkBasis,
    };
  } catch (e) {
    return { ok: false, code: 'artifact.storage_error', message: String((e && e.message) || e).slice(0, 200) };
  }
}

export default { registerChatArtifact, visualContentFingerprint };
