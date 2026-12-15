// P0 全信息源关联 · 账号级工作记忆图 coverage 扫描 / work overview 读口（只读）。
// R7.1 D1 conditional 口径（2026-12-15，见 CONDITIONAL_RULES 与 docs/evidence/today-align-r7.1-20261215/p0/README.md）：
//   · 必达节点 = 最终 curated 基线保留对象；已归档/测试/owner=NULL 旧对象（在 curate_archive / memory.archive / status=archived / deleted_at / archived:true 等）不计。
//   · ownerOrphan=0；sourceOrphan=0：保留对象必须有 owner 内可核验来源；保留的旧 facts 允许 legacy（source/provenance/memory_event 投影），单列不计 sourceOrphan。
//   · fact.workRefs 仅对「工作引用事实」必达：被 task memoryRefs/memoryLinks、artifact sources / sections.sourceRefs 引用，或自身带 taskId / 已有 workRefs 的 fact；其余 fact informational，不得造 workRef。
//   · project.tasks：保留的真实项目须有 >=1 个保留的真实 task；空壳项目归档；task 无真实项目可归 inbox（不伪造 projectId）。
//   · task.source：保留任务须有真实来源（sourceText / 同 owner 真实 message/conversation / event_id / task_events 回填 / 写侧 sourceMessageId/sourceConversationId）；裸 sourceKind/sourceBasis 标签不算来源（防假来源）。
//   · 其他必达边：artifacts/calendar/scheduleEvents/routines/notifications/documents 保留对象须有可解析的真实来源/归属；引用必须同 owner、指向保留对象。
// 只读：不写任何文件、不创建目录；不返回消息原文 / fact 原文 / 来源 excerpt。
import fs from 'node:fs';
import path from 'node:path';

export const CONDITIONAL_RULES = Object.freeze({
  version: 'D1-r71-20261215',
  scope: 'final_curated_baseline_only',
  excludedFromRequiredNodes: [
    'tasks: id in curate_archive (domain=task) 或 status=archived 或 disposition in (archived,ignored)',
    'facts: id in memory.archive 或 archivedAt 或 factKind in (meta_test,system_outcome)',
    'artifacts: archived/archivedAt/status=archived 或不在 work-artifacts.items',
    'calendar: archived/archivedAt/status=archived 或不在 entries',
    'scheduleEvents: deleted_at 非空 或 archived/archivedAt',
    'routines: archived/archivedAt/status=archived',
    'projects: status != active',
    'documents: status != active',
    'agentTasks: 无归档标记（全部保留对象）',
    'notifications: archived/archivedAt/status=archived 或不在 items',
  ],
  legacyFacts: '保留的旧 facts 允许 legacy（source/provenance/createdAt 或有 memory_event 投影）：basis=legacy 单列，不计 sourceOrphan；有 messageId/turnId/origin 且同 owner 可解析 → explicit；有 memory_event 投影 → derived。',
  factWorkRefs: 'conditional：只对工作引用事实必达（task.result.memoryRefs/memoryLinks、task.result.memoryLinks、artifact.sources(memory)、artifact.sections[].sourceRefs(fact)、或 fact.taskId / 已有 workRefs）。反向 workRefs 必须是真实可达的保留 task/artifact/project 引用（同 owner）；其余事实不要求。',
  projectTasks: '保留 active 项目须有 >=1 个保留 task（tasks.project_id=project.id）；空壳项目应归档；无真实项目的 task 以 inbox 计（不伪造 projectId）。',
  taskSource: 'sourceText（derived）或 同 owner 真实 message/conversation/event_id/task_events（explicit）或写侧 sourceMessageId/sourceConversationId（须可解析）；裸 sourceKind/sourceBasis/source 标签不构成来源。',
  otherEdges: 'artifacts/calendar/scheduleEvents/routines/notifications/documents 的保留对象须有可解析的真实来源/归属（同 owner、目标存在/保留）；悬空或跨 owner 引用 → gap/crossOwner，不通过。',
  fakeSourceGuard: '写了 sourceMessageId/sourceConversationId/taskId/projectId/refId 等 id 但同 owner 目标不存在 → 不计覆盖并记 unresolved；mutation red-proof 覆盖删 owner、删来源、删 workRefs、伪造 messageId、伪造 refId、跨 owner、归档排除。',
});

const getSqlite = () => {
  try { return process.getBuiltinModule?.('node:sqlite')?.DatabaseSync || null; } catch { return null; }
};

const clip = (v, max = 80) => {
  const s = String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max) + '…' : s;
};
export function maskLabel(value, max = 80) {
  let s = clip(value, max);
  s = s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, (m) => m.slice(0, 1) + '***@' + m.split('@')[1]);
  s = s.replace(/(?<!\d)(1[3-9]\d)\d{4}(\d{4})(?!\d)/g, '$1****$2');
  s = s.replace(/(?<!\d)(\d{6})\d{8}(\d{3}[\dXx])(?!\d)/g, '$1********$2');
  s = s.replace(/\b(?:sk|pk|rk|ghp|gho|glpat|xox[baprs]|AKIA)[-_A-Za-z0-9]{10,}\b/g, '[已脱敏]');
  return s;
}

export function dataDirOf(env = process.env, override) {
  if (override) return path.resolve(String(override));
  return path.resolve(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'));
}

function readJsonFile(file, warnings, label) {
  try {
    if (!fs.existsSync(file)) { warnings.push(`${label}: missing(${path.basename(file)})`); return null; }
    const raw = fs.readFileSync(file, 'utf8');
    if (!raw.trim()) { warnings.push(`${label}: empty(${path.basename(file)})`); return null; }
    return JSON.parse(raw);
  } catch (e) {
    warnings.push(`${label}: unreadable(${path.basename(file)}): ${e && e.message ? e.message.slice(0, 120) : 'error'}`);
    return null;
  }
}

function openDbReadOnly(file, warnings, label) {
  const DatabaseSync = getSqlite();
  if (!DatabaseSync) { warnings.push(`${label}: node:sqlite unavailable`); return null; }
  try {
    if (!fs.existsSync(file)) { warnings.push(`${label}: missing(${path.basename(file)})`); return null; }
    return new DatabaseSync(file, { readOnly: true });
  } catch (e) {
    warnings.push(`${label}: cannot open(${path.basename(file)}): ${e && e.message ? e.message.slice(0, 120) : 'error'}`);
    return null;
  }
}

function rows(db, sql) {
  if (!db) return [];
  try { return db.prepare(sql).all(); } catch { return []; }
}
function parseJson(raw) {
  if (raw == null) return null;
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(raw); } catch { return null; }
}
const factIdOf = (r) => (typeof r === 'string' ? r : (r && (r.factId || r.id || r.memoryId)) ? String(r.factId || r.id || r.memoryId) : null);
const isArchivedFlag = (o) => !!(o && (o.archived === true || o.archivedAt || o.status === 'archived' || o.deletedAt));
const isArchivedTask = (t) => String(t.status || '') === 'archived' || ['archived', 'ignored'].includes(String(t.disposition || ''));

function parseWorkRef(raw) {
  if (raw == null) return null;
  if (typeof raw === 'string') {
    const s = raw.trim();
    if (!s) return null;
    const m = /^(task|artifact|project|memory|fact):(.+)$/.exec(s);
    if (m) return { type: m[1] === 'memory' ? 'fact' : m[1], id: m[2] };
    return { type: null, id: s };
  }
  if (typeof raw === 'object') {
    const id = raw.id || raw.taskId || raw.artifactId || raw.hash || raw.factId || raw.projectId;
    let type = raw.type || (raw.taskId ? 'task' : raw.artifactId ? 'artifact' : null);
    if (type === 'memory' || type === 'facts') type = 'fact';
    return id ? { type: type || null, id: String(id) } : null;
  }
  return null;
}
function storedWorkRefs(f) {
  const out = [];
  if (Array.isArray(f.anchors && f.anchors.workRefs)) for (const r of f.anchors.workRefs) { const p = parseWorkRef(r); if (p) out.push({ ...p, source: 'anchors.workRefs' }); }
  if (Array.isArray(f.workRefs)) for (const r of f.workRefs) { const p = parseWorkRef(r); if (p) out.push({ ...p, source: 'workRefs' }); }
  return out;
}

/**
 * 扫描数据目录，产出可复核的 D1 conditional 覆盖统计（只读）。
 * @param {{dataDir?: string, env?: object, owner?: string|null, now?: number}} opts
 */
export function scanWorkCoverage(opts = {}) {
  const env = opts.env || process.env;
  const dir = dataDirOf(env, opts.dataDir);
  const ownerFilter = opts.owner ? String(opts.owner) : null;
  const warnings = [];
  const unresolvedRefs = [];
  const crossOwnerSamples = [];
  let crossOwner = 0;
  const inScope = (o) => !ownerFilter || o === ownerFilter;

  const appDb = openDbReadOnly(path.join(dir, 'app.sqlite'), warnings, 'app.sqlite');
  const tdb = openDbReadOnly(path.join(dir, 'tomorrow.sqlite'), warnings, 'tomorrow.sqlite');
  const memory = readJsonFile(path.join(dir, 'memory.json'), warnings, 'memory');
  const messages = readJsonFile(path.join(dir, 'messages.json'), warnings, 'messages');
  const workArtifacts = readJsonFile(path.join(dir, 'work-artifacts.json'), warnings, 'workArtifacts');
  const calendar = readJsonFile(path.join(dir, 'calendar.json'), warnings, 'calendar');
  const routines = readJsonFile(path.join(dir, 'routines.json'), warnings, 'routines');
  const agentTasks = readJsonFile(path.join(dir, 'agent-tasks.json'), warnings, 'agentTasks');
  const notifications = readJsonFile(path.join(dir, 'work-notifications.json'), warnings, 'notifications');
  const judgments = readJsonFile(path.join(dir, 'judgments.json'), warnings, 'judgments');
  const relations = readJsonFile(path.join(dir, 'relations.json'), warnings, 'relations');

  // ---------- raw → live（D1：归档/测试/旧对象不计必达） ----------
  const taskRowsRaw = rows(appDb, 'select * from tasks');
  const curateArchiveRows = rows(appDb, 'select domain, id from curate_archive');
  const archivedTaskIds = new Set(curateArchiveRows.map((r) => String(r.id)));
  const activeTasksAll = taskRowsRaw.filter((t) => !archivedTaskIds.has(String(t.id)) && !isArchivedTask(t));
  const excludedTasks = taskRowsRaw.length - activeTasksAll.length;
  const excludedTasksScoped = ownerFilter ? taskRowsRaw.filter((t) => (archivedTaskIds.has(String(t.id)) || isArchivedTask(t)) && inScope(t.owner_id || null)).length : excludedTasks;

  const factRowsRaw = Array.isArray(memory && memory.facts) ? memory.facts : [];
  const archivedFactIds = new Set((Array.isArray(memory && memory.archive) ? memory.archive : []).map((r) => r && String(r.factId)).filter(Boolean));
  const archivedFacts = factRowsRaw.filter((f) => archivedFactIds.has(String(f.factId)) || isArchivedFlag(f));
  // 注意：不以 factKind 自动排除——A2 明确把「被存活 artifact 引用的 fact-9046（meta_test kind）」强制保留在 facts 以避免 dangling；
  // 归档由 memory.archive 决定（meta_test/system_outcome 由 curate 归档）；若未归档就仍是保留对象并计入必达/来源校验。
  const testKindFacts = factRowsRaw.filter((f) => !archivedFactIds.has(String(f.factId)) && !isArchivedFlag(f) && ['meta_test', 'system_outcome'].includes(String(f.factKind || '')));
  const activeFactsAll = factRowsRaw.filter((f) => !archivedFactIds.has(String(f.factId)) && !isArchivedFlag(f));
  const excludedFacts = factRowsRaw.length - activeFactsAll.length;
  const excludedFactsScoped = ownerFilter ? factRowsRaw.filter((f) => (archivedFactIds.has(String(f.factId)) || isArchivedFlag(f)) && inScope(f.actor || null)).length : excludedFacts;

  const artifactItemsRaw = Array.isArray(workArtifacts && workArtifacts.items) ? workArtifacts.items : [];
  const artifactItems = artifactItemsRaw.filter((a) => !isArchivedFlag(a));
  const excludedArtifacts = artifactItemsRaw.length - artifactItems.length;
  const excludedArtifactsScoped = ownerFilter ? artifactItemsRaw.filter((a) => isArchivedFlag(a) && inScope(a.owner || null)).length : excludedArtifacts;

  const calEntriesRaw = Array.isArray(calendar && calendar.entries) ? calendar.entries : [];
  const calEntries = calEntriesRaw.filter((e) => !isArchivedFlag(e));
  const excludedCalendar = calEntriesRaw.length - calEntries.length;
  const excludedCalendarScoped = ownerFilter ? calEntriesRaw.filter((e) => isArchivedFlag(e) && inScope(e.actor || e.ownerId || e.owner || null)).length : excludedCalendar;

  const schedRowsAll = rows(appDb, 'select * from tomorrow_schedule_events');
  const schedLive = schedRowsAll.filter((e) => !e.deleted_at && !isArchivedFlag(e));
  const excludedScheduleEvents = schedRowsAll.filter((e) => e.deleted_at || isArchivedFlag(e)).length;
  const excludedScheduleEventsScoped = ownerFilter ? schedRowsAll.filter((e) => (e.deleted_at || isArchivedFlag(e)) && inScope(e.owner_id || null)).length : excludedScheduleEvents;

  const routineItemsRaw = Array.isArray(routines && routines.routines) ? routines.routines : [];
  const routineItems = routineItemsRaw.filter((r) => !isArchivedFlag(r));
  const excludedRoutines = routineItemsRaw.length - routineItems.length;
  const excludedRoutinesScoped = ownerFilter ? routineItemsRaw.filter((r) => isArchivedFlag(r) && inScope(r.ownerId || r.owner || r.actor || null)).length : excludedRoutines;

  const projectRowsRaw = rows(appDb, 'select * from tomorrow_projects');
  const projectRows = projectRowsRaw.filter((p) => String(p.status || 'active') === 'active' && !isArchivedFlag(p));
  const excludedProjects = projectRowsRaw.length - projectRows.length;
  const excludedProjectsScoped = ownerFilter ? projectRowsRaw.filter((p) => !(String(p.status || 'active') === 'active' && !isArchivedFlag(p)) && inScope(p.owner_id || null)).length : excludedProjects;

  const docRowsAll = rows(appDb, 'select * from tomorrow_documents');
  const activeDocs = docRowsAll.filter((d) => d.status === 'active');

  const notificationRaw = notifications && Array.isArray(notifications.items) ? notifications.items : (notifications && notifications.items && typeof notifications.items === 'object' ? Object.values(notifications.items) : []);
  const notificationItems = notificationRaw.filter((n) => !isArchivedFlag(n));
  const excludedNotifications = notificationRaw.length - notificationItems.length;
  const excludedNotificationsScoped = ownerFilter ? notificationRaw.filter((n) => isArchivedFlag(n) && inScope(n.owner || n.actor || null)).length : excludedNotifications;

  const agentTaskItems = Array.isArray(agentTasks && agentTasks.tasks) ? agentTasks.tasks : [];

  // ---------- 索引（仅保留对象可被解析为来源目标；归档/悬空 = unresolved） ----------
  const taskById = new Map(activeTasksAll.map((t) => [String(t.id), t]));
  const factById = new Map(activeFactsAll.map((f) => [String(f.factId), f]));
  const projectById = new Map(projectRows.map((p) => [String(p.id), p]));
  const docById = new Map(activeDocs.map((d) => [String(d.doc_id), d]));
  const schedById = new Map(schedLive.map((e) => [String(e.id), e]));
  const artifactHashOwner = new Map();
  for (const a of artifactItems) {
    for (const key of [a.hash, a.docId]) if (key) artifactHashOwner.set(String(key), a.owner || null);
  }
  const artifactRefOwner = (id) => {
    if (artifactHashOwner.has(id)) return artifactHashOwner.get(id);
    const matches = [...artifactHashOwner.entries()].filter(([k]) => k.startsWith(id) && id.length >= 8);
    if (matches.length === 1) return matches[0][1];
    return undefined;
  };

  const convMap = new Map();
  const msgByIdActor = new Map();
  let messageTotal = 0;
  const msgConversations = (messages && Array.isArray(messages.conversations)) ? messages.conversations : [];
  for (const c of msgConversations) {
    const items = Array.isArray(c.items) ? c.items : [];
    messageTotal += items.length;
    convMap.set(String(c.actor) + '|' + String(c.conversationId), { actor: c.actor, conversationId: c.conversationId, items });
    for (const m of items) {
      const mk = String(c.actor) + '|' + String(m.id);
      if (!msgByIdActor.has(mk)) msgByIdActor.set(mk, { ...m, conversationId: c.conversationId });
    }
  }
  let sqliteMessageRows = 0;
  try { sqliteMessageRows = rows(tdb, 'select count(*) c from tm_messages')[0]?.c || 0; } catch { sqliteMessageRows = 0; }

  // events / fact memory_event projections
  const eventRows = rows(appDb, 'select event_id, actor, source_id, identity_key, channel from tomorrow_events');
  const eventActor = new Map(eventRows.map((e) => [String(e.event_id), e.actor || null]));
  const factEventIds = new Map();
  for (const e of eventRows) {
    const hay = String(e.source_id || '') + ' ' + String(e.identity_key || '');
    const m = hay.match(/fact-[0-9a-fA-F-]{20,}/);
    if (m && !factEventIds.has(m[0])) factEventIds.set(m[0], String(e.event_id));
  }
  const projRows = rows(appDb, "select target_id, event_id from tomorrow_projections where target = 'memory'");
  const factProjIds = new Map(projRows.map((p) => [String(p.target_id), String(p.event_id)]));

  // task_events evidence（经 task_attempts 关联 task_id）
  const attemptRows = rows(appDb, 'select id, task_id from task_attempts');
  const attemptHasEvents = new Set(rows(appDb, 'select distinct attempt_id from task_events').map((r) => String(r.attempt_id)));
  const tasksWithTaskEvents = new Set(attemptRows.filter((a) => attemptHasEvents.has(String(a.id))).map((a) => String(a.task_id)));

  const migrationRows = rows(appDb, 'select * from tomorrow_document_migration');
  const migrationDocIds = new Set(migrationRows.map((m) => String(m.doc_id)));
  const routineIds = new Set(routineItems.map((r) => String(r.id)));

  const noteCross = (domain, id, field, ref, expectedOwner, resolvedOwner) => {
    if (resolvedOwner && expectedOwner && resolvedOwner !== expectedOwner) {
      crossOwner++;
      if (crossOwnerSamples.length < 12) crossOwnerSamples.push({ domain, id, field, ref, refOwner: resolvedOwner, owner: expectedOwner });
    }
  };
  const noteUnresolved = (domain, id, field, ref) => {
    if (unresolvedRefs.length < 80) unresolvedRefs.push({ domain, id, field, ref: clip(ref, 60) });
  };

  // 通用来源证据：只接受可解析的同 owner 真实引用（不把裸标签当来源）。
  function collectSourceRefs(obj) {
    const out = [];
    if (!obj || typeof obj !== 'object') return out;
    const push = (field, kind, id) => { if (id != null && String(id).trim()) out.push({ field, kind, id: String(id).trim() }); };
    const g = (k) => obj[k];
    const first = (...ks) => { for (const k of ks) { const v = g(k); if (v != null && String(v).trim()) return v; } return null; };
    push('sourceConversationId', 'conversation', first('sourceConversationId', 'source_conversation_id', 'conversationId', 'conversation_id'));
    push('sourceMessageId', 'message', first('sourceMessageId', 'source_message_id', 'messageId', 'message_id'));
    if (Array.isArray(obj.sourceMessageIds)) for (const id of obj.sourceMessageIds) push('sourceMessageIds', 'message', id);
    push('taskId', 'task', first('sourceTaskId', 'source_task_id', 'taskId', 'task_id', 'userTaskId', 'linkedTaskId', 'workTaskId'));
    push('projectId', 'project', first('projectId', 'project_id'));
    for (const k of ['eventId', 'event_id', 'sourceEventId', 'source_event_id', 'derivedFrom', 'derived_from']) {
      const v = g(k);
      if (Array.isArray(v)) for (const id of v) push(k, 'event', id); else push(k, 'event', v);
    }
    for (const k of ['memoryRefs', 'memoryLinks', 'sourceRefs']) {
      const v = g(k);
      if (Array.isArray(v)) for (const r of v) {
        const id = factIdOf(r);
        if (id) push(k, 'memory', id);
      }
    }
    if (typeof obj.memory_refs_json === 'string' && obj.memory_refs_json.trim()) {
      try { const arr = JSON.parse(obj.memory_refs_json); if (Array.isArray(arr)) for (const r of arr) { const id = factIdOf(r); if (id) push('memory_refs_json', 'memory', id); } } catch {}
    }
    const origin = obj.origin;
    if (origin && typeof origin === 'object') {
      for (const [k, kind] of [['conversationId', 'conversation'], ['messageId', 'message'], ['taskId', 'task'], ['projectId', 'project'], ['eventId', 'event'], ['factId', 'memory'], ['artifactId', 'artifact'], ['docId', 'document']]) {
        if (origin[k]) push('origin.' + k, kind, origin[k]);
      }
      if (origin.id) {
        const t = String(origin.type || '').toLowerCase();
        const kind = /task/.test(t) ? 'task' : /fact|memory/.test(t) ? 'memory' : /event|cal/.test(t) ? 'event' : /project/.test(t) ? 'project' : /artifact|doc/.test(t) ? 'artifact' : /message/.test(t) ? 'message' : /conv/.test(t) ? 'conversation' : null;
        if (kind) push('origin.id', kind, origin.id);
      }
    }
    return out;
  }
  function validateRef(kind, id, owner) {
    switch (kind) {
      case 'conversation': return convMap.has(String(owner) + '|' + id);
      case 'message': return msgByIdActor.has(String(owner) + '|' + id);
      case 'task': { const t = taskById.get(id); return !!(t && t.owner_id === owner); }
      case 'project': { const p = projectById.get(id); return !!(p && p.owner_id === owner); }
      case 'event': return eventActor.has(id) && eventActor.get(id) === owner;
      case 'memory': { const f = factById.get(id); return !!(f && f.actor === owner); }
      case 'artifact': { const o = artifactRefOwner(id); return o !== undefined && o === owner; }
      case 'document': { const d = docById.get(id); return !!(d && d.owner_id === owner); }
      default: return false;
    }
  }
  function sourceEvidenceOf(obj, owner, domain, id, kinds = null) {
    const refs = collectSourceRefs(obj);
    const valid = [], invalid = [];
    for (const r of refs) {
      if (kinds && !kinds.includes(r.kind)) continue;
      if (validateRef(r.kind, r.id, owner)) valid.push(r);
      else { invalid.push(r); noteUnresolved(domain, id, r.field, r.id); }
    }
    return { valid, invalid, ok: valid.length > 0 };
  }
  function resolveOtherOwner(kind, id) {
    if (kind === 'task') { const t = activeTasksAll.find((x) => String(x.id) === id); return t ? t.owner_id || null : undefined; }
    if (kind === 'fact' || kind === 'memory') { const f = factRowsRaw.find((x) => String(x.factId) === id); return f ? f.actor || null : undefined; }
    if (kind === 'project') { const p = projectRowsRaw.find((x) => String(x.id) === id); return p ? p.owner_id || null : undefined; }
    return undefined;
  }

  const domains = {};
  const nodes = {};
  const edgeIndex = [];
  const addEdge = (domain, edge, total, covered, extra = {}) => {
    edgeIndex.push({
      domain, edge, from: extra.from || domain, to: extra.to || edge,
      total, covered, coverage: total > 0 ? Number((covered / total).toFixed(4)) : null,
      gateRequired: extra.gateRequired !== false,
      ...(extra.note ? { note: extra.note } : {}),
      ...(extra.missingIds ? { missingSamples: extra.missingIds.slice(0, 8) } : {}),
    });
  };
  function finishDomain(name, d, opts2 = {}) {
    d.gateRequired = opts2.gateRequired !== false;
    d.basis = d.basis || { explicit: 0, derived: 0, legacy: 0, none: 0 };
    d.ownerOrphan = Number.isFinite(d.ownerOrphan) ? d.ownerOrphan : 0;
    d.sourceOrphan = Number.isFinite(d.sourceOrphan) ? d.sourceOrphan : 0;
    d.orphan = d.ownerOrphan + d.sourceOrphan;
    d.legacy = d.basis.legacy;
    if (!Array.isArray(d.gaps)) d.gaps = [];
    d.gapCount = d.gaps.length;
    domains[name] = d;
  }
  const gap = (d, id, reason, summary) => { if (d.gaps.length < 15) d.gaps.push({ id: String(id), reason, summary: maskLabel(summary, 70) }); };
  const bump = (d, basis) => { d.basis[basis] = (d.basis[basis] || 0) + 1; };

  // 工作引用（fact → 入边）；只来自保留的 task/artifact 真实引用（用于 workRefs conditional 与回填投影）。
  const incomingWorkRefs = new Map(); // factId -> Map(key -> {type,id})
  const addIncoming = (factId, type, id) => {
    const fid = String(factId || ''); if (!fid) return;
    let m = incomingWorkRefs.get(fid); if (!m) { m = new Map(); incomingWorkRefs.set(fid, m); }
    m.set(type + ':' + String(id), { type, id: String(id) });
  };
  for (const t of activeTasksAll) {
    if (!t.owner_id) continue;
    const r = parseJson(t.result_json) || {};
    for (const arr of [r.memoryRefs, r.memoryLinks]) {
      if (Array.isArray(arr)) for (const ref of arr) { const fid = factIdOf(ref); if (fid) addIncoming(fid, 'task', t.id); }
    }
  }
  for (const a of artifactItems) {
    if (!a.owner) continue;
    const aid = String(a.hash || a.docId || a.title || '');
    for (const s of (Array.isArray(a.sources) ? a.sources : [])) {
      if (!s) continue;
      if (s.type === 'memory' || String(s.id || '').startsWith('fact-') || s.factId) { const fid = factIdOf(s); if (fid) addIncoming(fid, 'artifact', aid); }
    }
    for (const sec of (a.sections || [])) for (const ref of (sec.sourceRefs || [])) { const fid = factIdOf(ref); if (fid && fid.startsWith('fact-')) addIncoming(fid, 'artifact', aid); }
  }

  // ----- 1. tasks -----
  {
    const d = { total: 0, ownerOk: 0, ownerOrphan: 0, sourceOrphan: 0, basis: { explicit: 0, derived: 0, legacy: 0, none: 0 }, gaps: [], excluded: 0 };
    const scope = activeTasksAll.filter((t) => inScope(t.owner_id || null));
    d.excluded = excludedTasksScoped;
    const noSource = [];
    let explicitProject = 0, projectInvalid = 0, memRefCarriers = 0, memRefNonEmpty = 0, memRefInvalidCount = 0;
    let eventTotal = 0, eventCovered = 0, convTotal = 0, convCovered = 0;
    let messageLinked = 0, taskEventLinked = 0, sourceTextOnly = 0, explicitFields = 0;
    let taskWithArtifact = 0;
    const refsToTask = new Set();
    for (const a of artifactItems) {
      if (a.taskId) refsToTask.add(String(a.taskId));
      for (const s of a.sources || []) if (s.type === 'task') refsToTask.add(String(s.id));
      for (const sec of a.sections || []) for (const r of sec.sourceRefs || []) if (taskById.has(String(r))) refsToTask.add(String(r));
    }
    for (const t of scope) {
      d.total++;
      const owner = t.owner_id || null;
      const result = parseJson(t.result_json) || {};
      const title = result.title || t.name || t.id;
      const id = String(t.id);
      if (!owner) {
        d.ownerOrphan++; bump(d, 'none'); gap(d, id, 'owner_missing', title);
        continue;
      }
      d.ownerOk++;
      if (refsToTask.has(id)) taskWithArtifact++;
      // project/inbox：无 project_id → inbox（合规）；有则须解析同 owner 活跃项目
      let projectOk = true;
      if (t.project_id) {
        const p = projectById.get(String(t.project_id));
        if (p && p.owner_id === owner) explicitProject++;
        else {
          projectOk = false; projectInvalid++;
          const other = activeTasksAll.length ? undefined : undefined;
          noteUnresolved('tasks', id, 'project_id', t.project_id);
          gap(d, id, 'project_unresolved', title);
        }
      }
      // 来源证据
      const view = {
        sourceConversationId: result.sourceConversationId || result.conversationId || t.source_conversation_id || t.sourceConversationId || t.conversation_id || null,
        sourceMessageId: result.sourceMessageId || t.source_message_id || t.sourceMessageId || null,
        sourceMessageIds: result.sourceMessageIds || null,
        eventId: t.event_id || null,
        memoryRefs: result.memoryRefs || null,
        memoryLinks: result.memoryLinks || null,
        origin: result.origin || null,
      };
      const ev = sourceEvidenceOf(view, owner, 'tasks', id, ['message', 'conversation', 'event']);
      const validMsgConv = ev.valid.filter((r) => r.kind === 'message' || r.kind === 'conversation');
      const validEvent = ev.valid.filter((r) => r.kind === 'event');
      const hasMessageIdEvidence = ev.valid.some((r) => r.kind === 'message');
      const hasConversationIdEvidence = !!(t.conversation_id && convMap.has(owner + '|' + String(t.conversation_id)));
      if (t.conversation_id) { convTotal++; if (hasConversationIdEvidence) convCovered++; }
      if (t.event_id) { eventTotal++; if (validEvent.length) eventCovered++; }
      const taskEventEvidence = tasksWithTaskEvents.has(id);
      const sourceText = typeof result.sourceText === 'string' && result.sourceText.trim() ? result.sourceText.trim() : '';
      const srcKind = result.sourceKind || t.sourceKind || t.source_kind || null;
      const srcBasis = result.sourceBasis || t.sourceBasis || t.source_basis || null;
      // 让 crossOwner 可见：显式 id 指向其它 owner
      for (const r of ev.invalid) {
        const other = r.kind === 'task' ? undefined : undefined;
        if (r.kind === 'event') { const oa = eventActor.get(r.id); if (oa && oa !== owner) noteCross('tasks', id, r.field, r.id, owner, oa); }
        if (r.kind === 'conversation' || r.kind === 'message') {
          // 若该 id 在别 owner 的会话/消息里存在 → crossOwner
          if (r.kind === 'conversation' && [...convMap.keys()].some((k) => k.endsWith('|' + r.id) && !k.startsWith(owner + '|'))) noteCross('tasks', id, r.field, r.id, owner, 'other-owner');
          if (r.kind === 'message' && [...msgByIdActor.keys()].some((k) => k.endsWith('|' + r.id) && !k.startsWith(owner + '|'))) noteCross('tasks', id, r.field, r.id, owner, 'other-owner');
        }
      }
      // memoryRefs 校验 + 入边
      const memRefs = Array.isArray(result.memoryRefs) ? result.memoryRefs : null;
      if (memRefs) {
        memRefCarriers++;
        if (memRefs.length > 0) {
          let okAll = true;
          for (const ref of memRefs) {
            const fid = factIdOf(ref);
            if (!fid) { okAll = false; continue; }
            const f = factById.get(fid);
            if (f) { if (f.actor !== owner) { noteCross('tasks', id, 'memoryRefs', fid, owner, f.actor); okAll = false; } }
            else {
              okAll = false;
              const archivedF = factRowsRaw.find((x) => String(x.factId) === fid);
              const otherO = archivedF && archivedF.actor !== owner ? archivedF.actor : null;
              if (otherO) noteCross('tasks', id, 'memoryRefs', fid, owner, otherO);
              else noteUnresolved('tasks', id, 'memoryRefs', fid);
            }
          }
          if (okAll) memRefNonEmpty++; else memRefInvalidCount++;
        }
      }
      let basis = 'none';
      if (validMsgConv.length > 0 || validEvent.length > 0 || taskEventEvidence) basis = 'explicit';
      else if (sourceText) basis = 'derived';
      bump(d, basis);
      if (basis === 'none') {
        d.sourceOrphan++; noSource.push(id);
        const reason = (Object.keys(result).length === 0 && !t.event_id && !t.conversation_id) ? 'no_result_no_source' : ((srcKind || srcBasis) ? 'source_label_only_no_verifiable_ref' : 'no_source');
        gap(d, id, reason, title);
      } else if (hasMessageIdEvidence) { messageLinked++; if (sourceTextOnly || sourceText) explicitFields++; }
      else if (sourceText) sourceTextOnly++;
      else explicitFields++;
      if (taskEventEvidence) taskEventLinked++;
      if (!projectOk) {
        // task.source 仍可覆盖；projectOrInbox 边会少 1
        noteCross('tasks', id, 'project_id', t.project_id, owner, undefined);
      }
      // 记录占位：projectOk 统计
      t._projectOk = projectOk;
    }
    const projectCovered = scope.filter((t) => t.owner_id).filter((t) => !t.project_id || t._projectOk === true).length;
    addEdge('tasks', 'task.source', d.ownerOk, d.ownerOk - d.sourceOrphan, {
      to: 'message|conversation|event|task_events|sourceText', missingIds: noSource,
      note: 'sourceText=derived；同 owner 真实 message/conversation/event/task_events=explicit；裸 sourceKind/sourceBasis 标签不算来源',
    });
    addEdge('tasks', 'task.projectOrInbox', d.ownerOk, projectCovered, {
      to: 'project|inbox', note: `explicit project links=${explicitProject}; 无 project_id 的 task 归账号级 inbox（未归类，不伪造项目）；无效 project_id=${projectInvalid}`,
      missingIds: scope.filter((t) => t.owner_id && t.project_id && t._projectOk !== true).map((t) => String(t.id)),
    });
    addEdge('tasks', 'task.memoryRefs', memRefCarriers, memRefNonEmpty, {
      to: 'facts', gateRequired: false,
      note: '带 result.memoryRefs 载体的任务：空数组=无证据可挂；非空引用须逐条解析到同 owner 保留 fact；无效引用计入 gap',
    });
    addEdge('tasks', 'task.event', eventTotal, eventCovered, { to: 'tomorrow_events', gateRequired: false, note: 'event_id 须解析到同 owner tomorrow_events' });
    addEdge('tasks', 'task.conversation', convTotal, convCovered, { to: 'messages.conversations', gateRequired: false, note: 'conversation_id 须在 messages.json 同 owner 会话存在' });
    addEdge('tasks', 'task.artifact', refsToTask.size, Math.min(refsToTask.size, taskWithArtifact), { to: 'artifacts', gateRequired: false, note: '被保留 artifact 引用的 task 数（存在性校验）' });
    d.projectExplicit = explicitProject;
    d.messageLinked = messageLinked;
    d.taskEventLinked = taskEventLinked;
    d.sourceTextOnly = sourceTextOnly;
    d.explicitFields = explicitFields;
    d.memoryRefs = { carriers: memRefCarriers, nonEmpty: memRefNonEmpty, invalid: memRefInvalidCount };
    d.eventLinks = { total: eventTotal, covered: eventCovered };
    d.conversationLinks = { total: convTotal, covered: convCovered };
    d.artifactReferencedTasks = refsToTask.size;
    d.backfilledMessageLinked = messageLinked;
    d.excludedArchived = d.excluded;
    nodes.tasks = scope.filter((t) => t.owner_id).map((t) => {
      const r = parseJson(t.result_json) || {};
      return {
        id: String(t.id), title: maskLabel(r.title || t.name || '', 60),
        type: t.task_type || null, status: t.status || null, disposition: t.disposition || null,
        projectId: t.project_id || null, sourceMessageMatched: !!(r.sourceMessageId || r.sourceConversationId || r.sourceBasis),
        sourceBasis: (r.sourceText || r.sourceMessageId || t.event_id || t.conversation_id) ? 'derived' : 'none',
      };
    });
    finishDomain('tasks', d);
  }

  // ----- 2. facts (memory.json, live) -----
  {
    const d = { total: 0, ownerOk: 0, ownerOrphan: 0, sourceOrphan: 0, basis: { explicit: 0, derived: 0, legacy: 0, none: 0 }, gaps: [], excluded: 0 };
    const scope = activeFactsAll.filter((f) => inScope(f.actor || null));
    d.excluded = excludedFactsScoped;
    d.excludedArchived = ownerFilter ? 0 : archivedFacts.length;
    d.excludedTestKinds = ownerFilter ? 0 : testKindFacts.length;
    let withEvent = 0, withOrigin = 0, withMessage = 0, withTaskId = 0, referenced = 0, sourceTextFacts = 0;
    let workRefsRequired = 0, workRefsCovered = 0, workRefsInvalid = 0;
    const workRefsMissingIds = [], workRefsInvalidIds = [];
    const factRefs = new Set();
    for (const a of artifactItems) {
      for (const s of a.sources || []) if (s.type === 'memory' || String(s.id || '').startsWith('fact-') || s.factId) { const fid = factIdOf(s); if (fid) factRefs.add(fid); }
      for (const sec of a.sections || []) for (const r of sec.sourceRefs || []) if (factById.has(String(r))) factRefs.add(String(r));
    }
    for (const f of scope) {
      d.total++;
      const id = String(f.factId); const owner = f.actor || null;
      if (!owner) { d.ownerOrphan++; bump(d, 'none'); gap(d, id, 'owner_missing', id); continue; }
      d.ownerOk++;
      const stored = storedWorkRefs(f);
      const incoming = incomingWorkRefs.get(id) || new Map();
      const ownTaskId = f.taskId ? String(f.taskId) : null;
      const isWorkReferenced = incoming.size > 0 || !!ownTaskId || stored.length > 0;
      if (factRefs.has(id)) referenced++;
      // 来源：origin/messageId/turnId/conversationId 须同 owner 可解析（写了假 id 不算）
      const originStr = typeof f.origin === 'string' ? f.origin.trim() : (f.origin && typeof f.origin === 'object' ? 'object' : '');
      const hasOriginField = !!(originStr || f.messageId || f.sourceMessageId || f.turnId || f.conversationId || f.conversation_id);
      let originValid = false; let originInvalid = false;
      if (hasOriginField) {
        const ev = sourceEvidenceOf({
          conversationId: f.conversationId || f.conversation_id || (f.origin && typeof f.origin === 'object' ? f.origin.conversationId : null),
          messageId: f.messageId || f.sourceMessageId || (f.origin && typeof f.origin === 'object' ? f.origin.messageId : null),
          origin: (f.origin && typeof f.origin === 'object') ? f.origin : null,
        }, owner, 'facts', id, ['message', 'conversation', 'task', 'project', 'event', 'artifact', 'document']);
        // origin 字符串（如 'chat'/'migration'）作为来源类型标签：允许 explicit（旧/新来源类型），但不得伪装 messageId；
        // 若提供了 messageId/conversationId 则必须能解析。
        const hasIdFields = !!(f.messageId || f.sourceMessageId || f.conversationId || f.conversation_id || (f.origin && typeof f.origin === 'object' && f.origin.id));
        if (ev.ok && ev.valid.length > 0) originValid = true;
        else if (originStr && !hasIdFields) originValid = true;
        else if (originStr && ev.invalid.length === 0) originValid = true; // origin string label + no id fields
        else originInvalid = true;
      }
      if (originInvalid) noteUnresolved('facts', id, 'origin', (f.messageId || f.conversationId || 'origin'));
      const hasMessage = !!(f.messageId || f.sourceMessageId);
      if (hasMessage) withMessage++;
      if (originValid) withOrigin++;
      const memEv = factEventIds.get(id) || factProjIds.get(id) || null;
      if (memEv) withEvent++;
      if (ownTaskId) withTaskId++;
      const workRefs = (f.anchors && Array.isArray(f.anchors.workRefs) && f.anchors.workRefs.length) || (Array.isArray(f.workRefs) && f.workRefs.length) || 0;
      let basis = 'none';
      if (originValid) basis = 'explicit';
      else if (memEv) basis = 'derived';
      else if (f.provenance || f.source || f.createdAt) basis = 'legacy';
      bump(d, basis);
      if (basis === 'none') { d.sourceOrphan++; gap(d, id, 'no_source', id); }
      // workRefs conditional
      if (isWorkReferenced) {
        workRefsRequired++;
        let allValid = stored.length > 0;
        for (const wr of stored) {
          let ok = false;
          if (wr.type === 'artifact') ok = validateRef('artifact', wr.id, owner);
          else if (wr.type === 'task') ok = validateRef('task', wr.id, owner);
          else if (wr.type === 'project') ok = validateRef('project', wr.id, owner);
          else if (wr.type === 'fact') ok = validateRef('memory', wr.id, owner);
          else ok = validateRef('task', wr.id, owner) || validateRef('artifact', wr.id, owner) || validateRef('project', wr.id, owner);
          if (!ok) { allValid = false; workRefsInvalid++; noteUnresolved('facts', id, wr.source || 'workRefs', wr.id); }
        }
        if (allValid) workRefsCovered++; else { workRefsMissingIds.push(id); workRefsInvalidIds.push(id); }
      }
    }
    addEdge('facts', 'fact.source', d.ownerOk, d.ownerOk - d.sourceOrphan, {
      to: 'message|turn|origin|memory_event|source_label', missingIds: d.gaps.filter((g) => g.reason === 'no_source').map((g) => g.id),
      note: '旧保留 fact 允许 legacy（source/provenance/createdAt 或 memory_event 投影），单列不计 sourceOrphan；假 messageId/conversationId 不算 explicit',
    });
    addEdge('facts', 'fact.workRefs', workRefsRequired, workRefsCovered, {
      to: 'task|artifact|project (仅工作引用事实)', missingIds: workRefsMissingIds,
      note: `D1 conditional：total=工作引用事实数（task.memoryRefs/memoryLinks、artifact.sources/sections.sourceRefs、fact.taskId 或已有 workRefs）；其余 fact informational 不要求、不造 workRef；反向 workRefs 须指向同 owner 保留工作对象（invalid=${workRefsInvalid}）`,
    });
    addEdge('facts', 'fact.memoryEvent', d.total, withEvent, { to: 'tomorrow_events', gateRequired: false, note: 'fact ↔ memory_event 投影（source_id/identity_key）' });
    addEdge('facts', 'fact.messageId', d.total, withMessage, { to: 'messages', gateRequired: false, note: '带 messageId 的 fact 数（旧 facts 无 messageId 允许 legacy）' });
    addEdge('facts', 'fact.artifactRefs', factRefs.size, [...factRefs].filter((id) => factById.has(id) && inScope(factById.get(id).actor) && (inScope(factById.get(id).actor) || !ownerFilter)).length, { to: 'artifacts(保留)', gateRequired: false, note: '被保留 artifact.sources/sections.sourceRefs 引用的保留 fact 数' });
    d.memoryEventProjected = withEvent;
    d.withOrigin = withOrigin;
    d.withMessageId = withMessage;
    d.withTaskId = withTaskId;
    d.artifactReferenced = referenced;
    d.workRefs = { required: workRefsRequired, covered: workRefsCovered, invalid: workRefsInvalid, missingSamples: workRefsMissingIds.slice(0, 8), informationalFacts: d.ownerOk - workRefsRequired };
    nodes.facts = scope.filter((f) => f.actor).map((f) => {
      const id = String(f.factId);
      const originValid = !!(f.origin || f.messageId || f.sourceMessageId || f.turnId || f.conversationId);
      const basis = originValid ? 'explicit' : ((factEventIds.get(id) || factProjIds.get(id)) ? 'derived' : ((f.provenance || f.source || f.createdAt) ? 'legacy' : 'none'));
      return { id, provenance: f.provenance || null, subject: f.subject || null, factKind: f.factKind || null, basis, workReferenced: (incomingWorkRefs.get(id)?.size || 0) > 0 || !!f.taskId || storedWorkRefs(f).length > 0, workRefsCount: storedWorkRefs(f).length };
    });
    finishDomain('facts', d);
  }

  // ----- 3. artifacts (work-artifacts.json, retained) -----
  {
    const d = { total: 0, ownerOk: 0, ownerOrphan: 0, sourceOrphan: 0, basis: { explicit: 0, derived: 0, legacy: 0, none: 0 }, gaps: [], excluded: 0 };
    const scope = artifactItems.filter((a) => inScope(a.owner || null));
    d.excluded = excludedArtifactsScoped;
    let sourcesExpanded = 0, anchorCovered = 0, taskCovered = 0, docCovered = 0, sectionRecoverable = 0;
    const missingAnchor = [], missingSources = [];
    for (const a of scope) {
      d.total++;
      const owner = a.owner || null; const id = String(a.hash || a.docId || a.title || '?').slice(0, 24);
      if (!owner) { d.ownerOrphan++; bump(d, 'none'); gap(d, id, 'owner_missing', a.title); continue; }
      d.ownerOk++;
      const taskId = a.taskId ? String(a.taskId) : null;
      const projectId = a.projectId ? String(a.projectId) : null;
      const conversationId = a.conversationId ? String(a.conversationId) : null;
      const sourcesArr = Array.isArray(a.sources) ? a.sources : [];
      const sectionRefsAll = [];
      for (const sec of a.sections || []) for (const r of sec.sourceRefs || []) sectionRefsAll.push(String(r));
      const sectionObjectRefs = [...new Set(sectionRefsAll.filter((r) => !r.startsWith('metric:')))];
      // refs 校验：taskId/projectId/sources/sections.sourceRefs/conversationId
      let refsOk = 0; let refsUnresolved = 0;
      const checkRef = (field, kind, ref) => {
        const res = validateRef(kind, String(ref), owner);
        if (res) { refsOk++; return true; }
        refsUnresolved++;
        noteUnresolved('artifacts', id, field, ref);
        const other = kind === 'path' ? undefined : undefined;
        if (kind === 'task') { const o = resolveOtherOwner('task', String(ref)); if (o && o !== owner) noteCross('artifacts', id, field, ref, owner, o); }
        if (kind === 'memory') { const o = resolveOtherOwner('memory', String(ref)); if (o && o !== owner) noteCross('artifacts', id, field, ref, owner, o); }
        if (kind === 'project') { const o = resolveOtherOwner('project', String(ref)); if (o && o !== owner) noteCross('artifacts', id, field, ref, owner, o); }
        return false;
      };
      if (taskId) checkRef('taskId', 'task', taskId);
      if (projectId) checkRef('projectId', 'project', projectId);
      let srcRefsAllOk = true;
      for (const s of sourcesArr) {
        if (!s || s.id == null) continue;
        const sid = String(s.id);
        if (sid.startsWith('metric:')) continue;
        // R8（2026-12-15）：外部网页来源（真实联网研究的 url）不是同 owner 内部实体引用，不参与 unresolved/sourceOrphan 计数。
        if (s.type === 'web' || sid.startsWith('web:')) continue;
        const kind = (s.type === 'memory' || sid.startsWith('fact-')) ? 'memory' : s.type === 'task' ? 'task' : s.type === 'project' ? 'project' : s.type === 'event' ? 'event' : 'artifact';
        if (!checkRef('sources', kind, sid)) srcRefsAllOk = false;
      }
      for (const r of sectionObjectRefs) {
        const kind = r.startsWith('fact-') ? 'memory' : (taskById.has(r) ? 'task' : (projectById.has(r) ? 'project' : (eventActor.has(r) ? 'event' : 'task')));
        checkRef('sectionRefs', kind, r);
      }
      // anchor
      let anchorOk = false;
      if (taskId || projectId || conversationId) {
        let ok = true;
        if (taskId) ok = ok && validateRef('task', taskId, owner);
        if (projectId) ok = ok && validateRef('project', projectId, owner);
        if (conversationId) ok = ok && validateRef('conversation', conversationId, owner);
        anchorOk = ok;
      }
      if (anchorOk) anchorCovered++; else missingAnchor.push(id);
      if (taskId && validateRef('task', taskId, owner)) taskCovered++;
      if (sourcesArr.length > 0) sourcesExpanded++;
      if (a.docId && docById.has(String(a.docId)) && docById.get(String(a.docId)).owner_id === owner) docCovered++;
      // basis
      let basis = 'none';
      if (sourcesArr.length > 0 || taskId || projectId) basis = 'explicit';
      else if (sectionObjectRefs.length > 0 || conversationId || a.origin) basis = 'derived';
      // 显式来源但含悬空/归档引用 → 不算有效来源（防假来源）
      const sourceInvalid = (basis === 'explicit' && (!srcRefsAllOk || (taskId && !validateRef('task', taskId, owner)) || (projectId && !validateRef('project', projectId, owner))));
      if (sourceInvalid) basis = 'none';
      if (basis === 'derived' && !anchorOk && sectionObjectRefs.length > 0 && refsUnresolved > 0) basis = 'none';
      bump(d, basis);
      if (basis === 'none') { d.sourceOrphan++; gap(d, id, sourceInvalid ? 'unresolved_or_archived_source_ref' : 'no_source_refs', a.title); missingSources.push(id); }
      else if (basis === 'derived' && sectionObjectRefs.length > 0) sectionRecoverable++;
    }
    addEdge('artifacts', 'artifact.source', d.ownerOk, d.ownerOk - d.sourceOrphan, { to: 'task|project|conversation|sources|sectionRefs', missingIds: missingSources, note: '保留 artifact 须有可解析同 owner 来源；悬空/归档引用不算来源' });
    addEdge('artifacts', 'artifact.anchor', d.total, anchorCovered, { to: 'task|project|conversation', missingIds: missingAnchor, note: '产物可定位到保留的 task/project/conversation（至少其一，同 owner 可解析）' });
    addEdge('artifacts', 'artifact.sourcesExpanded', d.total, sourcesExpanded, { to: 'sources[]', gateRequired: false, note: 'sources[] 已展开的产物数' });
    addEdge('artifacts', 'artifact.task', d.total, taskCovered, { to: 'tasks', gateRequired: false, note: 'taskId 显式且解析为同 owner 保留 task' });
    addEdge('artifacts', 'artifact.doc', d.total, docCovered, { to: 'tomorrow_documents(active)', gateRequired: false, note: 'docId 指向保留 active 文档' });
    d.sourcesExpanded = sourcesExpanded;
    d.anchorCovered = anchorCovered;
    d.taskLinked = taskCovered;
    d.sectionRefsRecoverable = sectionRecoverable;
    nodes.artifacts = scope.filter((a) => a.owner).map((a) => {
      const sourcesArr = Array.isArray(a.sources) ? a.sources : [];
      const sectionObjectRefs = [];
      for (const sec of a.sections || []) for (const r of sec.sourceRefs || []) if (!String(r).startsWith('metric:')) sectionObjectRefs.push(String(r));
      const basis = (sourcesArr.length > 0 || a.taskId || a.projectId) ? 'explicit' : ((sectionObjectRefs.length > 0 || a.conversationId || a.origin) ? 'derived' : 'none');
      return {
        id: String(a.hash || a.docId || a.title || '').slice(0, 24), kind: a.kind || null, title: maskLabel(a.title, 60),
        taskId: a.taskId || null, projectId: a.projectId || null, conversationId: a.conversationId || null,
        sourceBasis: basis, sourcesCount: sourcesArr.length, docId: a.docId || null, taskLinkBasis: a.taskLinkBasis || null,
      };
    });
    finishDomain('artifacts', d);
  }

  // ----- 4. calendar.json (retained) -----
  {
    const d = { total: 0, ownerOk: 0, ownerOrphan: 0, sourceOrphan: 0, basis: { explicit: 0, derived: 0, legacy: 0, none: 0 }, gaps: [], excluded: 0 };
    d.excluded = excludedCalendarScoped;
    for (const e of calEntries) {
      const owner = e.actor || e.ownerId || e.owner || null;
      if (!inScope(owner)) continue;
      d.total++; const id = String(e.id);
      if (!owner) { d.ownerOrphan++; bump(d, 'none'); gap(d, id, 'owner_missing', e.title); continue; }
      d.ownerOk++;
      const derived = Array.isArray(e.derivedFrom) ? e.derivedFrom : [];
      let validDerived = 0;
      for (const r of derived) {
        if (eventActor.has(String(r))) { if (eventActor.get(String(r)) === owner) validDerived++; else noteCross('calendar', id, 'derivedFrom', r, owner, eventActor.get(String(r))); }
        else noteUnresolved('calendar', id, 'derivedFrom', r);
      }
      const ev = sourceEvidenceOf(e, owner, 'calendar', id, ['message', 'conversation', 'event', 'task', 'project', 'memory']);
      let basis = 'none';
      if (ev.ok) basis = 'explicit';
      else if (validDerived > 0) basis = 'derived';
      bump(d, basis);
      if (basis === 'none') { d.sourceOrphan++; gap(d, id, derived.length ? 'derivedFrom_unresolved_or_cross_owner' : 'no_source', e.title); }
    }
    const covered = d.basis.explicit + d.basis.derived;
    addEdge('calendar', 'calendar.derivedFrom', d.total, covered, { to: 'tomorrow_events', note: 'derivedFrom 须解析到同 owner tomorrow_events；新写侧可带真实 message/event 来源', missingIds: d.gaps.filter((g) => g.reason !== 'owner_missing').map((g) => g.id) });
    d.derivedFromCovered = covered;
    nodes.calendar = calEntries.filter((e) => inScope(e.actor || e.ownerId || e.owner || null)).map((e) => {
      const owner = e.actor || e.ownerId || e.owner || null;
      const valid = (Array.isArray(e.derivedFrom) ? e.derivedFrom : []).some((r) => eventActor.get(String(r)) === owner);
      return { id: String(e.id), title: maskLabel(e.title, 60), owner, sourceBasis: valid ? 'derived' : 'none' };
    });
    finishDomain('calendar', d);
  }

  // ----- 5. schedule events (live, retained) -----
  {
    const d = { total: 0, ownerOk: 0, ownerOrphan: 0, sourceOrphan: 0, deleted: 0, basis: { explicit: 0, derived: 0, legacy: 0, none: 0 }, gaps: [], excluded: 0 };
    const live = schedLive.filter((e) => inScope(e.owner_id || null));
    d.deletedExcluded = schedRowsAll.filter((e) => e.deleted_at).length;
    d.excluded = excludedScheduleEventsScoped;
    for (const e of live) {
      d.total++;
      const owner = e.owner_id || null; const id = String(e.id);
      if (!owner) { d.ownerOrphan++; bump(d, 'none'); gap(d, id, 'owner_missing', e.title); continue; }
      d.ownerOk++;
      const ev = sourceEvidenceOf(e, owner, 'scheduleEvents', id, ['message', 'conversation', 'event', 'task', 'project', 'memory']);
      let basis = ev.ok ? 'explicit' : 'none';
      bump(d, basis);
      if (basis === 'none') { d.sourceOrphan++; gap(d, id, 'no_verifiable_source', e.title); }
    }
    addEdge('scheduleEvents', 'scheduleEvent.source', d.total, d.total - d.sourceOrphan - d.ownerOrphan, { to: 'message|event|task|memory|project', missingIds: d.gaps.filter((g) => g.reason !== 'owner_missing').map((g) => g.id), note: '保留日程须有可解析同 owner 来源（message/conversation/event/task/memory 等）；旧无来源日程应归档' });
    d.deletedExcludedSoft = schedRowsAll.filter((e) => e.deleted_at).length;
    nodes.scheduleEvents = live.filter((e) => e.owner_id).map((e) => ({ id: String(e.id), title: maskLabel(e.title, 60), owner: e.owner_id, sourceBasis: 'none' }));
    finishDomain('scheduleEvents', d);
  }

  // ----- 6. routines (retained) -----
  {
    const d = { total: 0, ownerOk: 0, ownerOrphan: 0, sourceOrphan: 0, basis: { explicit: 0, derived: 0, legacy: 0, none: 0 }, gaps: [], excluded: 0 };
    d.excluded = excludedRoutinesScoped;
    for (const r of routineItems) {
      const owner = r.ownerId || r.owner || r.actor || null;
      if (!inScope(owner)) continue;
      d.total++; const id = String(r.id);
      if (!owner) { d.ownerOrphan++; bump(d, 'none'); gap(d, id, 'owner_missing', r.title); continue; }
      d.ownerOk++;
      const view = { ...r, taskId: r.taskId || (r.action && (r.action.taskId || r.action.sourceTaskId)) || null };
      const ev = sourceEvidenceOf(view, owner, 'routines', id, ['message', 'conversation', 'event', 'task', 'project', 'memory']);
      let basis = ev.ok ? 'explicit' : 'none';
      bump(d, basis);
      if (basis === 'none') { d.sourceOrphan++; gap(d, id, 'no_verifiable_source', r.title); }
    }
    addEdge('routines', 'routine.source', d.total, d.total - d.sourceOrphan - d.ownerOrphan, { to: 'conversation|message|task|memory|project|event', missingIds: d.gaps.filter((g) => g.reason !== 'owner_missing').map((g) => g.id), note: '保留例程须有可解析同 owner 来源/关联 task；旧无来源例程应归档' });
    nodes.routines = routineItems.filter((r) => inScope(r.ownerId || r.owner || r.actor || null)).map((r) => ({ id: String(r.id), title: maskLabel(r.title, 60), sourceBasis: 'none', enabled: r.enabled !== false }));
    finishDomain('routines', d);
  }

  // ----- 7. projects (active, retained) -----
  {
    const d = { total: 0, ownerOk: 0, ownerOrphan: 0, sourceOrphan: 0, linkedTasks: 0, emptyShells: 0, basis: { explicit: 0, derived: 0, legacy: 0, none: 0 }, gaps: [], excluded: 0 };
    const scope = projectRows.filter((p) => inScope(p.owner_id || null));
    d.excluded = excludedProjectsScoped;
    for (const p of scope) {
      d.total++; const owner = p.owner_id || null; const id = String(p.id);
      if (!owner) { d.ownerOrphan++; bump(d, 'none'); gap(d, id, 'owner_missing', p.name); continue; }
      d.ownerOk++;
      const linked = activeTasksAll.filter((t) => String(t.project_id || '') === id && t.owner_id === owner);
      d.linkedTasks += linked.length;
      if (linked.length === 0) d.emptyShells++;
      const ev = sourceEvidenceOf(p, owner, 'projects', id, ['message', 'conversation', 'event', 'task', 'project', 'memory']);
      let basis = 'none';
      if (linked.length > 0 || ev.ok) basis = 'explicit';
      bump(d, basis);
      if (basis === 'none') { d.sourceOrphan++; gap(d, id, 'no_source_or_empty_shell', p.name); }
    }
    addEdge('projects', 'project.tasks', d.total, d.total - d.emptyShells, { to: 'tasks', missingIds: scope.filter((p) => !activeTasksAll.some((t) => String(t.project_id || '') === String(p.id))).map((p) => String(p.id)), note: '保留 active 项目须挂 >=1 个保留真实 task；空壳项目应归档（D1 conditional）；无真实项目的 task 归 inbox，不伪造 projectId' });
    d.linkedTaskTotal = d.linkedTasks;
    nodes.projects = scope.map((p) => ({ id: String(p.id), name: maskLabel(p.name, 60), owner: p.owner_id, emptyShell: !activeTasksAll.some((t) => String(t.project_id || '') === String(p.id)), sourceBasis: activeTasksAll.some((t) => String(t.project_id || '') === String(p.id) && t.owner_id === p.owner_id) ? 'explicit' : 'none' }));
    finishDomain('projects', d);
  }

  // ----- 8. agentTasks -----
  {
    const d = { total: 0, ownerOk: 0, ownerOrphan: 0, sourceOrphan: 0, basis: { explicit: 0, derived: 0, legacy: 0, none: 0 }, gaps: [] };
    let convCovered = 0, taskOrProject = 0;
    const missingConv = [], missingTask = [];
    for (const a of agentTaskItems) {
      const owner = a.actor || null;
      if (!inScope(owner)) continue;
      d.total++; const id = String(a.taskId || a.id || '?');
      if (!owner) { d.ownerOrphan++; bump(d, 'none'); gap(d, id, 'owner_missing', a.name); continue; }
      d.ownerOk++;
      const convId = a.conversationId || null;
      const c = convId ? convMap.get(String(owner) + '|' + String(convId)) : null;
      if (c) convCovered++; else { missingConv.push(id); noteUnresolved('agentTasks', id, 'conversationId', convId); }
      const linkedId = a.userTaskId || a.linkedTaskId || a.workTaskId || null;
      const projId = a.projectId || null;
      let tpOk = false;
      if (linkedId) { const tr = taskById.get(String(linkedId)); tpOk = !!(tr && tr.owner_id === owner); if (tr && tr.owner_id && tr.owner_id !== owner) noteCross('agentTasks', id, 'userTaskId', linkedId, owner, tr.owner_id); }
      if (projId) { const pr = projectById.get(String(projId)); tpOk = tpOk || !!(pr && pr.owner_id === owner); }
      if (tpOk) taskOrProject++; else missingTask.push(id);
      let basis = 'none';
      if (c && (linkedId || projId)) basis = 'explicit';
      else if (c) basis = 'derived';
      bump(d, basis);
      if (!c) { d.sourceOrphan++; gap(d, id, 'conversation_missing', a.name); }
      else if (!tpOk) gap(d, id, 'no_task_or_project_link', a.name);
    }
    addEdge('agentTasks', 'agentTask.conversation', d.total, convCovered, { to: 'messages.conversations', missingIds: missingConv, note: 'conversationId 必须指向同 owner 真实存在的会话' });
    addEdge('agentTasks', 'agentTask.taskOrProject', d.total, taskOrProject, { to: 'tasks|projects', gateRequired: false, missingIds: missingTask, note: '可从上下文确定时必填（explicit）；当前无 userTaskId/linkedTaskId/projectId → needs-review，不猜' });
    d.conversationCovered = convCovered;
    d.taskOrProjectCovered = taskOrProject;
    nodes.agentTasks = agentTaskItems.filter((a) => inScope(a.actor || null)).map((a) => ({ id: String(a.taskId || a.id), name: maskLabel(a.name, 60), owner: a.actor, status: a.status || null, conversationId: a.conversationId || null, sourceBasis: convMap.has(String(a.actor) + '|' + String(a.conversationId)) ? 'derived' : 'none' }));
    finishDomain('agentTasks', d);
  }

  // ----- 9. notifications (retained) -----
  {
    const d = { total: 0, ownerOk: 0, ownerOrphan: 0, sourceOrphan: 0, basis: { explicit: 0, derived: 0, legacy: 0, none: 0 }, gaps: [], excluded: 0 };
    d.excluded = excludedNotificationsScoped;
    let covered = 0;
    for (const n of notificationItems) {
      const owner = n.owner || n.actor || null;
      if (!inScope(owner)) continue;
      d.total++; const id = String(n.id);
      if (!owner) { d.ownerOrphan++; bump(d, 'none'); gap(d, id, 'owner_missing', n.title); continue; }
      d.ownerOk++;
      let ok = false;
      const refId = n.refId || (n.meta && (n.meta.eventId || n.meta.routineId || n.meta.taskId)) || null;
      if (refId) {
        const rid = String(refId);
        if (schedById.has(rid) && schedById.get(rid).owner_id === owner) ok = true;
        else if (rid.startsWith('routine-') && routineIds.has(rid)) ok = true;
        else if (validateRef('task', rid, owner) || validateRef('memory', rid, owner) || validateRef('artifact', rid, owner) || validateRef('project', rid, owner) || validateRef('document', rid, owner)) ok = true;
        else if (eventActor.has(rid) && eventActor.get(rid) === owner) ok = true;
        else noteUnresolved('notifications', id, 'refId', rid);
      }
      if (!ok) { const ev = sourceEvidenceOf(n, owner, 'notifications', id, ['message', 'conversation', 'event', 'task', 'project', 'memory', 'artifact']); if (ev.ok) ok = true; }
      let basis = ok ? 'explicit' : 'none';
      bump(d, basis);
      if (ok) covered++; else { d.sourceOrphan++; gap(d, id, refId ? 'ref_dangling_or_cross_owner' : 'no_ref_or_source', n.title); }
    }
    addEdge('notifications', 'notification.source', d.total, covered, { to: 'calendar|event|routine|task|artifact|message|project|memory', missingIds: d.gaps.filter((g) => g.reason !== 'owner_missing').map((g) => g.id), note: 'refId 须解析到同 owner 保留对象/活跃 routine；或真实 source 字段；归档/悬空引用不算' });
    d.refResolved = covered;
    nodes.notifications = notificationItems.filter((n) => inScope(n.owner || n.actor || null)).map((n) => ({ id: String(n.id), kind: n.kind || null, title: maskLabel(n.title, 60), owner: n.owner || n.actor || null, refId: n.refId || null, sourceBasis: 'derived' }));
    finishDomain('notifications', d);
  }

  // ----- 10. documents (active, retained) -----
  {
    const d = { total: 0, ownerOk: 0, ownerOrphan: 0, sourceOrphan: 0, deleted: 0, basis: { explicit: 0, derived: 0, legacy: 0, none: 0 }, gaps: [], excluded: 0 };
    const active = activeDocs.filter((x) => inScope(x.owner_id || null));
    d.deletedExcluded = docRowsAll.filter((x) => x.status !== 'active').length;
    let registered = 0, viaArtifact = 0, viaMigration = 0;
    for (const x of active) {
      d.total++; const owner = x.owner_id || null; const id = String(x.doc_id);
      if (!owner) { d.ownerOrphan++; bump(d, 'none'); gap(d, id, 'owner_missing', x.title); continue; }
      d.ownerOk++;
      const inArt = artifactHashOwner.has(id) || artifactItems.some((a) => String(a.docId || '') === id);
      const inMig = migrationDocIds.has(id);
      if (inArt) viaArtifact++;
      if (inMig && !inArt) viaMigration++;
      let basis = 'none';
      if (inArt) basis = 'explicit';
      else if (inMig) basis = 'derived';
      bump(d, basis);
      if (basis === 'none') { d.sourceOrphan++; gap(d, id, 'not_registered_in_work_artifacts_or_migration', x.title); }
      if (inArt || inMig) registered++;
    }
    addEdge('documents', 'document.registration', d.total, registered, { to: 'work-artifacts|artifact_hash migration', missingIds: d.gaps.filter((g) => g.reason !== 'owner_missing').map((g) => g.id), note: 'active 文档须有 work-artifacts.docId（explicit）或 artifact_hash→doc_id 迁移记录（derived）；无登记且不保留的归档，不伪造' });
    d.registered = registered;
    d.viaArtifact = viaArtifact;
    d.viaMigration = viaMigration;
    nodes.documents = active.filter((x) => x.owner_id).map((x) => ({ id: String(x.doc_id), title: maskLabel(x.title, 60), format: x.format || null, owner: x.owner_id, sourceBasis: artifactItems.some((a) => String(a.docId || '') === String(x.doc_id)) ? 'explicit' : (migrationDocIds.has(String(x.doc_id)) ? 'derived' : 'none') }));
    finishDomain('documents', d);
  }

  // ----- 11. legacy events table（informational；无 owner 列） -----
  {
    const evs = rows(appDb, 'select id, source, ts, payload_json from events');
    const bySource = {};
    for (const e of evs) bySource[e.source || 'null'] = (bySource[e.source || 'null'] || 0) + 1;
    domains.legacyEvents = {
      gateRequired: false, total: evs.length, ownerOk: 0, ownerOrphan: evs.length, sourceOrphan: 0, orphan: evs.length, legacy: evs.length,
      basis: { explicit: 0, derived: 0, legacy: evs.length, none: 0 }, bySource,
      gaps: [{ id: 'events.*', reason: 'no_owner_column', summary: '旧 events 投影日志无 owner 列，只能按 source/ts 留档；不作为工作记忆图节点/回填来源' }],
      gapCount: 1, note: 'legacy 全局事件投影日志（21 行），不计入 requiredNodes/orphan 汇总；单列提示',
    };
    nodes.legacyEvents = [];
  }

  // ----- 12. 非必达：judgments / relations / messages / followups -----
  {
    const jd = Array.isArray(judgments && judgments.items) ? judgments.items : [];
    const rel = Array.isArray(relations && relations.edges) ? relations.edges : [];
    domains.judgments = {
      gateRequired: false, total: jd.length, ownerOk: jd.filter((x) => x.actor).length, ownerOrphan: 0, sourceOrphan: 0, orphan: 0,
      legacy: jd.length, basis: { explicit: 0, derived: 0, legacy: jd.length, none: 0 },
      note: '判断日志：refs.target 是动作目标，不是源对象 id；有 basis 说明，无统一来源对象回链 → legacy 单列，不计必达',
      gaps: [], gapCount: 0,
    };
    domains.relations = {
      gateRequired: false, total: rel.length, ownerOk: rel.filter((x) => x.actor).length, ownerOrphan: 0, sourceOrphan: 0, orphan: 0,
      legacy: 0, basis: { explicit: rel.length, derived: 0, legacy: 0, none: 0 },
      note: '关系边：from/to 是 owner/人名节点标签，非对象 id；仅参考图，不计必达边', gaps: [], gapCount: 0,
    };
    domains.messages = {
      gateRequired: false, total: msgConversations.length, messageItems: messageTotal, sqliteMessageRows,
      ownerOk: msgConversations.filter((c) => c.actor).length, ownerOrphan: 0, sourceOrphan: 0, orphan: 0,
      legacy: 0, basis: { explicit: 0, derived: 0, legacy: 0, none: 0 },
      note: '消息/会话是来源侧，不是必达节点；不把全部消息当对象计入 orphan/覆盖率。messages.json 与 tomorrow.sqlite(tm_messages) 双存，条数单列核对',
      gaps: [], gapCount: 0,
    };
    domains.followups = {
      gateRequired: false, total: 0, ownerOk: 0, ownerOrphan: 0, sourceOrphan: 0, orphan: 0, legacy: 0,
      basis: { explicit: 0, derived: 0, legacy: 0, none: 0 }, note: 'work-followups 为空（如实空，不算漏）', gaps: [], gapCount: 0,
    };
  }

  // ----- 汇总 / Gate -----
  const reqNames = Object.keys(domains).filter((k) => domains[k].gateRequired !== false);
  const sum = (field) => reqNames.reduce((n, k) => n + (Number(domains[k][field]) || 0), 0);
  const sumBasis = (b) => reqNames.reduce((n, k) => n + (Number(domains[k].basis && domains[k].basis[b]) || 0), 0);
  const excluded = {
    tasks: excludedTasksScoped, facts: excludedFactsScoped, factsArchived: ownerFilter ? archivedFacts.filter((f) => inScope(f.actor || null)).length : archivedFacts.length,
    retainedTestKindFacts: ownerFilter ? testKindFacts.filter((f) => inScope(f.actor || null)).length : testKindFacts.length,
    artifacts: excludedArtifactsScoped, calendar: excludedCalendarScoped, scheduleEvents: excludedScheduleEventsScoped,
    routines: excludedRoutinesScoped, projects: excludedProjectsScoped,
    documents: ownerFilter ? docRowsAll.filter((d) => d.status !== 'active' && inScope(d.owner_id || null)).length : docRowsAll.filter((d) => d.status !== 'active').length,
    notifications: excludedNotificationsScoped,
  };
  const coverage = {
    requiredNodes: sum('total'), ownerOk: sum('ownerOk'), ownerOrphan: sum('ownerOrphan'), sourceOrphan: sum('sourceOrphan'), orphan: sum('orphan'),
    explicit: sumBasis('explicit'), derived: sumBasis('derived'), legacy: sumBasis('legacy'), none: sumBasis('none'),
    legacyShare: 0, crossOwner,
    requiredEdges: edgeIndex.filter((e) => e.gateRequired).length,
    requiredEdgeCoverage: null, domains: reqNames.length,
    informational: {
      legacyEvents: domains.legacyEvents.total, judgments: domains.judgments.total, relations: domains.relations.total,
      messages: domains.messages.messageItems, followups: domains.followups.total,
    },
    excluded,
  };
  coverage.legacyShare = coverage.requiredNodes > 0 ? Number((coverage.legacy / coverage.requiredNodes).toFixed(4)) : 0;
  const reqEdges = edgeIndex.filter((e) => e.gateRequired);
  const reqEdgeTotal = reqEdges.reduce((n, e) => n + e.total, 0);
  const reqEdgeCovered = reqEdges.reduce((n, e) => n + e.covered, 0);
  coverage.requiredEdgeTotal = reqEdgeTotal;
  coverage.requiredEdgeCovered = reqEdgeCovered;
  coverage.requiredEdgeCoverage = reqEdgeTotal > 0 ? Number((reqEdgeCovered / reqEdgeTotal).toFixed(4)) : null;
  const failingEdges = reqEdges.filter((e) => e.covered !== e.total).map((e) => ({ domain: e.domain, edge: e.edge, total: e.total, covered: e.covered, missing: e.missingSamples || [] }));

  const checks = [
    { name: 'ownerOrphan==0', pass: coverage.ownerOrphan === 0, actual: coverage.ownerOrphan, expected: 0, detail: '保留必达对象 owner 缺失数（已归档/测试/owner=NULL 旧对象不计）' },
    { name: 'sourceOrphan==0', pass: coverage.sourceOrphan === 0, actual: coverage.sourceOrphan, expected: 0, detail: 'owner 在但无任何可核验来源依据（basis=none）的保留对象数；保留旧 fact 的 legacy 不计 orphan' },
    { name: 'requiredEdges==100%', pass: failingEdges.length === 0, actual: coverage.requiredEdgeCoverage, expected: 1, detail: `${failingEdges.length}/${reqEdges.length} 条必达边未满（D1 conditional）`, failingEdges },
    { name: 'crossOwner==0', pass: crossOwner === 0, actual: crossOwner, expected: 0, detail: '跨 owner 引用边（可解析到 owner 的引用）', samples: crossOwnerSamples.slice(0, 8) },
    { name: 'legacyReported', pass: true, actual: coverage.legacy, expected: 'reported', detail: 'legacy 仅旧数据并单列（保留旧 facts 允许 legacy；不阻塞，但 exact/derived 未达 100%）' },
  ];
  const gate = {
    pass: checks.filter((c) => c.name !== 'legacyReported').every((c) => c.pass),
    verdict: null, checks,
    failing: checks.filter((c) => !c.pass && c.name !== 'legacyReported').map((c) => c.name),
    legacyAllowedOnlyForOldData: true,
    conditional: CONDITIONAL_RULES.version,
  };
  gate.verdict = gate.pass ? 'pass' : 'fail';
  const gapTop = reqNames.map((k) => ({ domain: k, gapCount: domains[k].gapCount, orphan: domains[k].orphan, sourceOrphan: domains[k].sourceOrphan, ownerOrphan: domains[k].ownerOrphan }))
    .filter((x) => x.gapCount > 0).sort((a, b) => b.orphan - a.orphan || b.gapCount - a.gapCount);

  // 只读连接显式关闭（Windows 下未关闭句柄会阻止临时目录清理）
  try { appDb?.close(); } catch {}
  try { tdb?.close(); } catch {}

  return {
    schemaVersion: 2,
    rulesVersion: CONDITIONAL_RULES.version,
    conditional: CONDITIONAL_RULES,
    generatedAt: new Date(opts.now || Date.now()).toISOString(),
    dataDir: dir, owner: ownerFilter, readOnly: true,
    basisDefinitions: {
      explicit: '写时外键/refs 或同 owner 可解析的真实来源：messageId/sourceMessageId、conversationId、event_id/derivedFrom、task_events、sources[]、taskId、projectId 等',
      derived: 'sections.sourceRefs / derivedFrom / sourceText / memory_event 投影 / migration 登记 / 仅会话',
      legacy: '只有旧来源标签/provenance/createdAt 或事件投影，无 messageId/turnId/origin；保留旧 facts 允许，单列不算 orphan',
      none: '无任何可核验来源依据 → sourceOrphan',
    },
    warnings, domains, edges: edgeIndex,
    crossOwner: { count: crossOwner, samples: crossOwnerSamples },
    unresolvedRefs: { count: unresolvedRefs.length, samples: unresolvedRefs },
    coverage, gate,
    gaps: { top: gapTop, samples: Object.fromEntries(reqNames.map((k) => [k, (domains[k].gaps || []).slice(0, 6)])) },
    nodes,
  };
}

/**
 * GET /api/tomorrow/work/overview 的业务入口：owner 隔离、只读、不返回原文。
 * 返回 {status, body}；读失败由路由转 503（不把异常当空数据）。
 */
export function getWorkOverview(actor, opts = {}) {
  if (!actor || typeof actor !== 'string') return { status: 401, body: { object: 'error', code: 'demo.unauthorized', message: '未认证' } };
  const scan = scanWorkCoverage({ ...opts, owner: actor });
  const fatal = scan.warnings.filter((w) => /app\.sqlite: cannot open|node:sqlite unavailable/.test(w));
  if (fatal.length) return { status: 503, body: { object: 'error', code: 'work.storage_error', message: '工作记忆存储暂时读不了，请重试' } };
  const domainView = {};
  for (const [name, d] of Object.entries(scan.domains)) {
    domainView[name] = {
      total: d.total, ownerOk: d.ownerOk, orphan: d.orphan, ownerOrphan: d.ownerOrphan, sourceOrphan: d.sourceOrphan,
      legacy: d.legacy, explicit: d.basis?.explicit || 0, derived: d.basis?.derived || 0, none: d.basis?.none || 0,
      gateRequired: d.gateRequired !== false,
      ...(d.excluded !== undefined ? { excluded: d.excluded } : {}),
      ...(d.workRefs ? { workRefs: d.workRefs } : {}),
      ...(d.memoryEventProjected !== undefined ? { memoryEventProjected: d.memoryEventProjected, withMessageId: d.withMessageId, withTaskId: d.withTaskId } : {}),
      ...(d.sourcesExpanded !== undefined ? { sourcesExpanded: d.sourcesExpanded, anchorCovered: d.anchorCovered, taskLinked: d.taskLinked } : {}),
      ...(d.conversationCovered !== undefined ? { conversationCovered: d.conversationCovered, taskOrProjectCovered: d.taskOrProjectCovered } : {}),
      ...(d.linkedTasks !== undefined ? { linkedTasks: d.linkedTasks, emptyShells: d.emptyShells } : {}),
      ...(d.registered !== undefined ? { registered: d.registered } : {}),
      ...(d.deletedExcluded !== undefined ? { deletedExcluded: d.deletedExcluded } : {}),
      ...(d.messageLinked !== undefined ? { messageLinked: d.messageLinked, taskEventLinked: d.taskEventLinked, backfilledMessageLinked: d.backfilledMessageLinked } : {}),
      ...(d.messageItems !== undefined ? { messageItems: d.messageItems, sqliteMessageRows: d.sqliteMessageRows } : {}),
      ...(d.bySource ? { bySource: d.bySource } : {}),
    };
  }
  const edges = scan.edges.map((e) => ({ domain: e.domain, edge: e.edge, from: e.from, to: e.to, total: e.total, covered: e.covered, coverage: e.coverage, gateRequired: e.gateRequired, note: e.note }));
  const nodes = {};
  for (const [name, list] of Object.entries(scan.nodes || {})) { if (Array.isArray(list)) nodes[name] = list.slice(0, 500); }
  return {
    status: 200,
    body: {
      object: 'work.overview', owner: actor, generatedAt: scan.generatedAt, readOnly: true,
      rulesVersion: scan.rulesVersion, conditional: scan.conditional,
      coverage: scan.coverage,
      gate: { pass: scan.gate.pass, verdict: scan.gate.verdict, failing: scan.gate.failing, conditional: scan.gate.conditional, checks: scan.gate.checks.map((c) => ({ name: c.name, pass: c.pass, actual: c.actual, expected: c.expected, detail: c.detail })) },
      domains: domainView, edges, nodes, warnings: scan.warnings,
      note: 'owner 隔离；D1 conditional（仅 curated 保留对象计必达；已归档/测试/owner=NULL 不计；旧 facts legacy 单列；fact.workRefs 仅工作引用事实）；仅汇总 id/标题级信息与覆盖统计，不返回消息原文、fact 原文或来源 excerpt。',
    },
  };
}
