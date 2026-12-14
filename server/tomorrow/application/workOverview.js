// P0 全信息源关联（2026-12-14 第七轮）：账号级工作记忆图 coverage 扫描 / overview 读口（additive，只读）。
// 口径（与 docs/evidence/today-align-r7-20261214/p0/README.md 一致）：
//   basis: explicit（写时外键/refs）｜derived（sections.sourceRefs / derivedFrom / conversationId / sourceText+消息精确匹配）｜legacy（只有旧来源标签/provenance/事件投影）｜none（无来源 → orphan）。
//   orphan = owner 缺失（ownerOrphan）或 owner 在但无任何来源依据（sourceOrphan）。
//   crossOwner = 扫描到的 owner 内对象，其引用指向另一 owner 的对象（仅统计能解析到 owner 的引用）。
// 本文件只读 store，不写任何文件、不创建目录；不返回消息原文 / fact 原文 / 来源 excerpt。
import fs from 'node:fs';
import path from 'node:path';

const getSqlite = () => {
  try { return process.getBuiltinModule?.('node:sqlite')?.DatabaseSync || null; } catch { return null; }
};

const clip = (v, max = 80) => {
  const s = String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max) + '…' : s;
};
// 对象标题/名称级脱敏（不输出正文/原话/excerpt）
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

const ownerOfTaskIdIn = (tasks) => {
  const m = new Map();
  for (const t of tasks) m.set(String(t.id), t.owner_id || null);
  return m;
};

/**
 * 扫描数据目录，产出可复核的覆盖统计（只读）。
 * @param {{dataDir?: string, env?: object, owner?: string|null, now?: number}} opts
 */
export function scanWorkCoverage(opts = {}) {
  const env = opts.env || process.env;
  const dir = dataDirOf(env, opts.dataDir);
  const ownerFilter = opts.owner ? String(opts.owner) : null;
  const warnings = [];
  const gaps = [];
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

  // ----- 基础索引 -----
  const taskRowsAll = rows(appDb, 'select * from tasks');
  const taskById = new Map(taskRowsAll.map((t) => [String(t.id), t]));
  const factRowsAll = Array.isArray(memory && memory.facts) ? memory.facts : [];
  const factById = new Map(factRowsAll.map((f) => [String(f.factId), f]));
  const projectRows = rows(appDb, "select * from tomorrow_projects");
  const projectById = new Map(projectRows.map((p) => [String(p.id), p]));
  const docRowsAll = rows(appDb, 'select * from tomorrow_documents');
  const docById = new Map(docRowsAll.map((d) => [String(d.doc_id), d]));
  const schedRowsAll = rows(appDb, 'select * from tomorrow_schedule_events');
  const schedById = new Map(schedRowsAll.map((e) => [String(e.id), e]));
  const artifactItems = Array.isArray(workArtifacts && workArtifacts.items) ? workArtifacts.items : [];
  const artDocIds = new Set(artifactItems.map((a) => a && a.docId).filter(Boolean).map(String));
  const routineItems = Array.isArray(routines && routines.routines) ? routines.routines : [];
  const routineIds = new Set(routineItems.map((r) => String(r.id)));
  const migrationRows = rows(appDb, 'select * from tomorrow_document_migration');
  const migrationDocIds = new Set(migrationRows.map((m) => String(m.doc_id)));

  // 会话索引：actor|conversationId → {actor, conversationId, items}
  const convMap = new Map();
  let messageTotal = 0;
  const msgConversations = (messages && Array.isArray(messages.conversations)) ? messages.conversations : [];
  for (const c of msgConversations) {
    const items = Array.isArray(c.items) ? c.items : [];
    messageTotal += items.length;
    convMap.set(String(c.actor) + '|' + String(c.conversationId), { actor: c.actor, conversationId: c.conversationId, items });
  }
  let sqliteMessageRows = 0;
  try { sqliteMessageRows = rows(tdb, 'select count(*) c from tm_messages')[0]?.c || 0; } catch { sqliteMessageRows = 0; }

  // memory events / projections（事实 ↔ memory_event 投影）
  const eventRows = rows(appDb, 'select event_id, actor, source_id, identity_key, channel from tomorrow_events');
  const eventActor = new Map(eventRows.map((e) => [String(e.event_id), e.actor || null]));
  const factEventIds = new Map();
  for (const e of eventRows) {
    const hay = String(e.source_id || '') + ' ' + String(e.identity_key || '');
    const m = hay.match(/fact-[0-9a-fA-F-]{20,}/);
    if (m) { if (!factEventIds.has(m[0])) factEventIds.set(m[0], String(e.event_id)); }
  }
  const projRows = rows(appDb, "select target_id, event_id from tomorrow_projections where target = 'memory'");
  const factProjIds = new Map(projRows.map((p) => [String(p.target_id), String(p.event_id)]));

  // 对象引用解析：返回 {owner, type} 或 null（无法解析/非对象引用）
  function resolveRef(ref) {
    const id = String(ref || '');
    if (!id) return null;
    if (taskById.has(id)) return { owner: taskById.get(id).owner_id || null, type: 'task' };
    if (factById.has(id)) return { owner: factById.get(id).actor || null, type: 'fact' };
    if (projectById.has(id)) return { owner: projectById.get(id).owner_id || null, type: 'project' };
    if (docById.has(id)) return { owner: docById.get(id).owner_id || null, type: 'document' };
    if (schedById.has(id)) return { owner: schedById.get(id).owner_id || null, type: 'event' };
    if (eventActor.has(id)) return { owner: eventActor.get(id), type: 'event' };
    return null;
  }
  function noteCross(domain, id, field, ref, expectedOwner, resolved) {
    if (resolved && resolved.owner && expectedOwner && resolved.owner !== expectedOwner) {
      crossOwner++;
      if (crossOwnerSamples.length < 12) crossOwnerSamples.push({ domain, id, field, ref, refOwner: resolved.owner, owner: expectedOwner });
    }
  }
  function noteUnresolved(domain, id, field, ref) {
    if (unresolvedRefs.length < 60) unresolvedRefs.push({ domain, id, field, ref: clip(ref, 60) });
  }

  const domains = {};
  const nodes = {};
  const edgeIndex = [];
  const addEdge = (domain, edge, total, covered, extra = {}) => {
    edgeIndex.push({
      domain, edge,
      from: extra.from || domain,
      to: extra.to || edge,
      total, covered,
      coverage: total > 0 ? Number((covered / total).toFixed(4)) : null,
      gateRequired: extra.gateRequired !== false,
      ...(extra.note ? { note: extra.note } : {}),
      ...(extra.missingIds ? { missingSamples: extra.missingIds.slice(0, 8) } : {}),
    });
  };
  function finishDomain(name, d, opts2 = {}) {
    d.gateRequired = opts2.gateRequired !== false;
    d.basis = d.basis || { explicit: 0, derived: 0, legacy: 0, none: 0 };
    d.ownerOrphan = d.ownerOrphan || 0;
    d.sourceOrphan = d.sourceOrphan || 0;
    d.orphan = d.ownerOrphan + d.sourceOrphan;
    d.legacy = d.basis.legacy;
    d.gapCount = (d.gaps || []).length;
    if (!Array.isArray(d.gaps)) d.gaps = [];
    domains[name] = d;
  }
  const gap = (d, id, reason, summary) => {
    if (d.gaps.length < 15) d.gaps.push({ id: String(id), reason, summary: maskLabel(summary, 70) });
  };
  const bump = (d, basis) => { d.basis[basis] = (d.basis[basis] || 0) + 1; };

  // ----- 1. tasks -----
  {
    const d = { total: 0, ownerOk: 0, ownerOrphan: 0, sourceOrphan: 0, basis: { explicit: 0, derived: 0, legacy: 0, none: 0 }, gaps: [] };
    const scope = taskRowsAll.filter((t) => inScope(t.owner_id || null));
    const withMessage = [], sourceTextOnly = [], noSource = [], ownerlessGlobal = [];
    const messageMatched = []; // after backfill
    let explicitProject = 0, memRefTotal = 0, memRefCovered = 0, memRefInvalid = [];
    let eventTotal = 0, eventCovered = 0, convTotal = 0, convCovered = 0;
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
      const result = parseJson(t.result_json);
      const title = (result && result.title) || t.name || t.id;
      const trimmed = String(t.id);
      if (!owner) {
        d.ownerOrphan++; bump(d, 'none');
        gap(d, trimmed, 'owner_missing', title);
        if (ownerlessGlobal.length < 8) ownerlessGlobal.push(trimmed);
        // 仍统计其来源字段，便于判断是否仅缺 owner
        continue;
      }
      d.ownerOk++;
      if (t.project_id) explicitProject++;
      if (refsToTask.has(trimmed)) taskWithArtifact++;
      const refs = Array.isArray(result && result.memoryRefs) ? result.memoryRefs : [];
      if (result && result.memoryRefs !== undefined) {
        memRefTotal++;
        if (refs.length > 0) {
          let allOk = true;
          for (const r of refs) {
            const fr = factById.get(String(r));
            if (!fr) { allOk = false; noteUnresolved('tasks', trimmed, 'memoryRefs', r); }
            else {
              if (fr.actor && fr.actor !== owner) { noteCross('tasks', trimmed, 'memoryRefs', r, owner, { owner: fr.actor }); allOk = false; }
            }
          }
          if (allOk) { memRefCovered++; memRefInvalid.push(trimmed); } else { memRefInvalid.push(trimmed); }
        }
      }
      if (t.event_id) {
        eventTotal++;
        const ea = eventActor.get(String(t.event_id));
        if (ea === undefined) noteUnresolved('tasks', trimmed, 'event_id', t.event_id);
        else if (ea && ea !== owner) noteCross('tasks', trimmed, 'event_id', t.event_id, owner, { owner: ea });
        else eventCovered++;
      }
      if (t.conversation_id) {
        convTotal++;
        const c = convMap.get(String(owner) + '|' + String(t.conversation_id));
        if (c) convCovered++;
        else {
          // 可能是 tm_messages 会话（actor|conversation_id）或未落 messages.json：标 unresolved 不猜
          noteUnresolved('tasks', trimmed, 'conversation_id', t.conversation_id);
        }
      }
      const hasExplicit = (result && Array.isArray(result.memoryRefs) && result.memoryRefs.length > 0) || !!t.event_id || !!t.conversation_id || !!t.source_kind;
      const hasMessageMatch = !!(result && (result.sourceMessageId || result.sourceConversationId || (result.sourceBasis && String(result.sourceBasis).includes('derived'))));
      const hasSourceText = !!(result && typeof result.sourceText === 'string' && result.sourceText.trim());
      let basis = 'none';
      if (hasExplicit) basis = 'explicit';
      else if (hasMessageMatch || hasSourceText) basis = 'derived';
      bump(d, basis);
      if (basis === 'none') {
        d.sourceOrphan++;
        noSource.push(trimmed);
        gap(d, trimmed, 'no_source', title);
      } else if (hasMessageMatch) messageMatched.push(trimmed);
      else if (hasSourceText) sourceTextOnly.push(trimmed);
      else withMessage.push(trimmed);
    }
    addEdge('tasks', 'task.source', d.total - d.ownerOrphan, d.total - d.ownerOrphan - d.sourceOrphan, {
      to: 'message|sourceText|event|conversation|memoryRefs', missingIds: noSource,
    });
    addEdge('tasks', 'task.projectOrInbox', d.ownerOk, d.ownerOk, {
      to: 'project|inbox', note: `explicit project links=${explicitProject}; 其余 owned task 归账号级 inbox（未归类，非真实项目）`,
    });
    addEdge('tasks', 'task.memoryRefs', memRefTotal, memRefCovered, {
      to: 'facts', gateRequired: false,
      note: '仅统计带 result.memoryRefs 字段（result 载体）的任务；空数组=无证据可挂，不计必达缺口；非空引用逐条校验存在/同 owner',
      missingIds: memRefTotal - memRefCovered ? [] : [],
    });
    addEdge('tasks', 'task.event', eventTotal, eventCovered, { to: 'tomorrow_events', gateRequired: false, note: '对带 event_id 的任务校验事件存在且同 owner' });
    addEdge('tasks', 'task.conversation', convTotal, convCovered, { to: 'messages.conversations', gateRequired: false, note: 'conversation_id 需在 messages.json 同 owner 会话中存在' });
    addEdge('tasks', 'task.artifact', refsToTask.size, Math.min(refsToTask.size, taskWithArtifact), { to: 'artifacts', gateRequired: false, note: '被 artifact 引用的 task 数（按存在校验）' });
    d.projectExplicit = explicitProject;
    d.memoryRefs = { carriers: memRefTotal, nonEmpty: memRefCovered };
    d.eventLinks = { total: eventTotal, covered: eventCovered };
    d.conversationLinks = { total: convTotal, covered: convCovered };
    d.artifactReferencedTasks = refsToTask.size;
    d.sourceBreakdown = { explicit: d.basis.explicit, derived: d.basis.derived, none: d.basis.none };
    d.backfilledMessageLinked = messageMatched.length;
    d.sourceTextOnly = sourceTextOnly.length;
    d.explicitFields = withMessage.length;
    nodes.tasks = scope.filter((t) => t.owner_id).map((t) => {
      const result = parseJson(t.result_json) || null;
      const basis = ((result && (result.memoryRefs || []).length) || t.event_id || t.conversation_id || t.source_kind) ? 'explicit'
        : ((result && (result.sourceMessageId || result.sourceConversationId || result.sourceText)) ? 'derived' : 'none');
      return {
        id: String(t.id), title: maskLabel((result && result.title) || t.name || '', 60),
        type: t.task_type || null, status: t.status || null, disposition: t.disposition || null,
        projectId: t.project_id || null, sourceBasis: basis,
        sourceMessageMatched: !!(result && result.sourceMessageId),
      };
    });
    finishDomain('tasks', d);
  }

  // ----- 2. facts (memory.json) -----
  {
    const d = { total: 0, ownerOk: 0, ownerOrphan: 0, sourceOrphan: 0, basis: { explicit: 0, derived: 0, legacy: 0, none: 0 }, gaps: [] };
    const scope = factRowsAll.filter((f) => inScope(f.actor || null));
    const legacyIds = [];
    let withEvent = 0, withOrigin = 0, withMessage = 0, withWorkRefs = 0;
    let referenced = 0;
    const factRefs = new Set();
    for (const a of artifactItems) {
      for (const s of a.sources || []) if (s.type === 'memory') factRefs.add(String(s.id));
      for (const sec of a.sections || []) for (const r of sec.sourceRefs || []) if (factById.has(String(r))) factRefs.add(String(r));
    }
    for (const f of scope) {
      d.total++;
      const id = String(f.factId); const owner = f.actor || null;
      if (!owner) { d.ownerOrphan++; bump(d, 'none'); gap(d, id, 'owner_missing', id); continue; }
      d.ownerOk++;
      if (factRefs.has(id)) referenced++;
      const hasOrigin = !!(f.origin || f.messageId || f.sourceMessageId || f.turnId);
      const hasMessage = !!(f.messageId || f.sourceMessageId || f.turnId);
      if (hasOrigin) withOrigin++;
      if (hasMessage) withMessage++;
      const memEv = factEventIds.get(id) || factProjIds.get(id) || null;
      if (memEv) withEvent++;
      const workRefs = (f.anchors && Array.isArray(f.anchors.workRefs) && f.anchors.workRefs.length) || (Array.isArray(f.workRefs) && f.workRefs.length) || 0;
      if (workRefs) withWorkRefs++;
      // 旧 facts 无 messageId/turnId：能接 memory_event 投影的为 derived；只有 provenance/source 标签的 legacy
      let basis = 'none';
      if (hasOrigin) basis = 'explicit';
      else if (memEv) basis = 'derived';
      else if (f.provenance || f.source || f.createdAt) basis = 'legacy';
      bump(d, basis);
      if (basis === 'none') { d.sourceOrphan++; gap(d, id, 'no_source', id); }
      if (basis === 'legacy' && legacyIds.length < 8) legacyIds.push(id);
    }
    addEdge('facts', 'fact.source', d.ownerOk, d.ownerOk - d.sourceOrphan, {
      to: 'message|turn|memory_event|source_label', missingIds: d.gaps.filter(g => g.reason === 'no_source').map(g => g.id),
      note: '所有 owner 在的 fact 都有 provenance/source 标签或事件投影；legacy=只有旧来源标签（无 messageId/turnId/origin）',
    });
    addEdge('facts', 'fact.memoryEvent', d.total, withEvent, { to: 'tomorrow_events', gateRequired: false, note: 'fact ↔ memory_event 投影（source_id/identity_key）' });
    addEdge('facts', 'fact.messageId', d.total, withMessage, { to: 'messages', gateRequired: false, note: '旧 facts 无 messageId/turnId/origin（只能 legacy 或 memory_event）' });
    addEdge('facts', 'fact.workRefs', d.total, withWorkRefs, { to: 'anchors.workRefs', note: '必达双向：fact.anchors.workRefs 反向锚点（当前全部缺失）' });
    addEdge('facts', 'fact.artifactRefs', factRefs.size, [...factRefs].filter(id => factById.has(id) && inScope(factById.get(id).actor)).length, {
      to: 'artifacts', gateRequired: false, note: '被 artifact.sources / sections.sourceRefs 引用的 fact（存在性已校验）',
    });
    d.memoryEventProjected = withEvent;
    d.withOrigin = withOrigin;
    d.withMessageId = withMessage;
    d.withWorkRefs = withWorkRefs;
    d.artifactReferenced = referenced;
    d.legacySamples = legacyIds;
    nodes.facts = scope.filter(f => f.actor).map((f) => {
      const id = String(f.factId); const basis = (f.origin || f.messageId || f.sourceMessageId || f.turnId) ? 'explicit' : ((factEventIds.get(id) || factProjIds.get(id)) ? 'derived' : ((f.provenance || f.source || f.createdAt) ? 'legacy' : 'none'));
      return { id, provenance: f.provenance || null, subject: f.subject || null, basis };
    });
    finishDomain('facts', d);
  }

  // ----- 3. artifacts (work-artifacts.json) -----
  {
    const d = { total: 0, ownerOk: 0, ownerOrphan: 0, sourceOrphan: 0, basis: { explicit: 0, derived: 0, legacy: 0, none: 0 }, gaps: [] };
    const scope = artifactItems.filter((a) => inScope(a.owner || null));
    let sourcesExpanded = 0, anchorCovered = 0, taskCovered = 0, docCovered = 0, sectionRecoverable = 0;
    const missingAnchor = [], missingSources = [], unresolved = [];
    for (const a of scope) {
      d.total++;
      const owner = a.owner || null; const id = String(a.hash || a.title || '?').slice(0, 16);
      if (!owner) { d.ownerOrphan++; bump(d, 'none'); gap(d, id, 'owner_missing', a.title); continue; }
      d.ownerOk++;
      const taskId = a.taskId ? String(a.taskId) : null;
      const projectId = a.projectId ? String(a.projectId) : null;
      const conversationId = a.conversationId ? String(a.conversationId) : null;
      const sourcesArr = Array.isArray(a.sources) ? a.sources : [];
      const sectionRefsAll = [];
      for (const sec of a.sections || []) for (const r of sec.sourceRefs || []) sectionRefsAll.push(String(r));
      const sectionObjectRefs = [...new Set(sectionRefsAll.filter((r) => !r.startsWith('metric:') && r !== 'metric:work'))];
      // 引用校验（metric:* 为指标伪引用，不计 crossOwner/未解析）
      const refsToCheck = [];
      if (taskId) refsToCheck.push(['taskId', taskId]);
      if (projectId) refsToCheck.push(['projectId', projectId]);
      for (const s of sourcesArr) refsToCheck.push(['sources', String(s.id)]);
      for (const r of sectionObjectRefs) refsToCheck.push(['sectionRefs', r]);
      let refsOk = 0; let refsUnresolved = 0;
      for (const [field, r] of refsToCheck) {
        if (r.startsWith('metric:')) continue;
        if (field === 'conversationId') { /* handled below */ }
        const res = resolveRef(r);
        if (!res) { refsUnresolved++; if (unresolved.length < 10) unresolved.push({ field, ref: r }); noteUnresolved('artifacts', id, field, r); continue; }
        if (field !== 'taskId' && field !== 'projectId' && res.owner && res.owner !== owner) noteCross('artifacts', id, field, r, owner, res);
        if (field === 'taskId' && res.owner && res.owner !== owner) noteCross('artifacts', id, field, r, owner, res);
        if (field === 'projectId' && res.owner && res.owner !== owner) noteCross('artifacts', id, field, r, owner, res);
        // taskId 必须解析为 task；其余任意对象
        if (field === 'taskId' && res.type !== 'task') { refsUnresolved++; continue; }
        if (field === 'projectId' && res.type !== 'project') { refsUnresolved++; continue; }
        refsOk++;
      }
      if (taskId) {
        const tr = resolveRef(taskId);
        if (tr && tr.type === 'task' && tr.owner === owner) taskCovered++;
      }
      if (sourcesArr.length > 0) sourcesExpanded++;
      const hasAnchor = !!(taskId || projectId || conversationId);
      if (hasAnchor) {
        let ok = true;
        if (taskId) { const tr = resolveRef(taskId); ok = !!(tr && tr.type === 'task' && (!tr.owner || tr.owner === owner)); }
        if (projectId) { const pr = resolveRef(projectId); ok = ok && !!(pr && pr.type === 'project' && (!pr.owner || pr.owner === owner)); }
        if (conversationId && !convMap.has(String(owner) + '|' + conversationId)) { ok = false; noteUnresolved('artifacts', id, 'conversationId', conversationId); }
        if (ok) anchorCovered++; else missingAnchor.push(id);
      } else missingAnchor.push(id);
      if (a.docId && docById.has(String(a.docId))) docCovered++;
      let basis = 'none';
      if (sourcesArr.length > 0 || taskId || projectId) basis = 'explicit';
      else if (sectionObjectRefs.length > 0 || conversationId || a.origin) basis = 'derived';
      else if (a.origin || a.createdAt) basis = 'none';
      bump(d, basis);
      if (basis === 'derived' && sectionObjectRefs.length > 0) sectionRecoverable++;
      if (basis === 'none') { d.sourceOrphan++; gap(d, id, 'no_source_refs', a.title); missingSources.push(id); }
      else if (basis === 'derived') gap(d, id, 'sources_unexpanded_but_recoverable', a.title + ' (sections.sourceRefs)');
    }
    addEdge('artifacts', 'artifact.source', d.ownerOk, d.ownerOk - d.sourceOrphan, { to: 'task|project|conversation|sources|sectionRefs', missingIds: missingSources });
    addEdge('artifacts', 'artifact.anchor', d.total, anchorCovered, { to: 'task|project|conversation', missingIds: missingAnchor, note: '产物可定位到 task/project/conversation（至少其一，存在且同 owner）' });
    addEdge('artifacts', 'artifact.sourcesExpanded', d.total, sourcesExpanded, { to: 'sources[]', gateRequired: false, note: 'sources[] 已展开的产物数（客户提案需从 sections.sourceRefs 回填 5 条）' });
    addEdge('artifacts', 'artifact.task', d.total, taskCovered, { to: 'tasks', gateRequired: false, note: 'taskId 显式且解析为同 owner task' });
    addEdge('artifacts', 'artifact.doc', d.total, docCovered, { to: 'tomorrow_documents', gateRequired: false, note: 'docId 指向仍存在的文档' });
    d.sourcesExpanded = sourcesExpanded;
    d.anchorCovered = anchorCovered;
    d.taskLinked = taskCovered;
    d.sectionRefsRecoverable = sectionRecoverable;
    d.unresolvedRefs = unresolved;
    nodes.artifacts = scope.filter(a => a.owner).map((a) => {
      const sourcesArr = Array.isArray(a.sources) ? a.sources : [];
      const sectionObjectRefs = [];
      for (const sec of a.sections || []) for (const r of sec.sourceRefs || []) if (!String(r).startsWith('metric:')) sectionObjectRefs.push(String(r));
      const basis = (sourcesArr.length > 0 || a.taskId || a.projectId) ? 'explicit' : ((sectionObjectRefs.length > 0 || a.conversationId || a.origin) ? 'derived' : 'none');
      return {
        id: String(a.hash || a.docId || a.title || '').slice(0, 24), kind: a.kind || null, title: maskLabel(a.title, 60),
        taskId: a.taskId || null, projectId: a.projectId || null, conversationId: a.conversationId || null,
        sourceBasis: basis, sourcesCount: sourcesArr.length, sourcesReported: a.sourcesCount == null ? null : a.sourcesCount,
        docId: a.docId || null, taskLinkBasis: a.taskLinkBasis || null,
      };
    });
    finishDomain('artifacts', d);
  }

  // ----- 4. calendar.json -----
  {
    const d = { total: 0, ownerOk: 0, ownerOrphan: 0, sourceOrphan: 0, basis: { explicit: 0, derived: 0, legacy: 0, none: 0 }, gaps: [] };
    const entries = Array.isArray(calendar && calendar.entries) ? calendar.entries : [];
    for (const e of entries) {
      d.total++;
      const owner = e.actor || e.ownerId || e.owner || null;
      if (!inScope(owner)) { d.total--; continue; }
      const id = String(e.id);
      if (!owner) { d.ownerOrphan++; bump(d, 'none'); gap(d, id, 'owner_missing', e.title); continue; }
      d.ownerOk++;
      const derived = Array.isArray(e.derivedFrom) ? e.derivedFrom : [];
      let valid = 0;
      for (const r of derived) {
        const ea = eventActor.get(String(r));
        if (ea === undefined) noteUnresolved('calendar', id, 'derivedFrom', r);
        else if (ea && ea !== owner) noteCross('calendar', id, 'derivedFrom', r, owner, { owner: ea });
        else valid++;
      }
      let basis = 'none';
      if (e.messageId || e.turnId || e.sourceMessageId) basis = 'explicit';
      else if (valid > 0) basis = 'derived';
      bump(d, basis);
      if (basis === 'none') { d.sourceOrphan++; gap(d, id, derived.length ? 'derivedFrom_unresolved' : 'no_derivedFrom', e.title); }
    }
    const owned = d.ownerOk;
    const covered = d.basis.explicit + d.basis.derived;
    addEdge('calendar', 'calendar.derivedFrom', d.total, covered, { to: 'tomorrow_events', note: 'derivedFrom 必须解析到同 owner 的 tomorrow_events', missingIds: d.gaps.filter(g => g.reason !== 'owner_missing').map(g => g.id) });
    d.derivedFromCovered = covered;
    nodes.calendar = entries.filter(e => inScope(e.actor || e.ownerId || e.owner || null)).map((e) => {
      const owner = e.actor || e.ownerId || e.owner || null;
      const valid = (Array.isArray(e.derivedFrom) ? e.derivedFrom : []).some((r) => eventActor.get(String(r)) === owner);
      return { id: String(e.id), title: maskLabel(e.title, 60), owner, sourceBasis: valid ? 'derived' : 'none' };
    });
    finishDomain('calendar', d);
  }

  // ----- 5. schedule events (tomorrow_schedule_events, live) -----
  {
    const d = { total: 0, ownerOk: 0, ownerOrphan: 0, sourceOrphan: 0, deleted: 0, basis: { explicit: 0, derived: 0, legacy: 0, none: 0 }, gaps: [] };
    const live = schedRowsAll.filter((e) => !e.deleted_at && inScope(e.owner_id || null));
    for (const e of live) {
      d.total++;
      const owner = e.owner_id || null;
      if (!owner) { d.ownerOrphan++; bump(d, 'none'); gap(d, String(e.id), 'owner_missing', e.title); continue; }
      d.ownerOk++;
      // 当前表结构无 derivedFrom/source 列：仅有 owner+createdAt → 无来源依据
      bump(d, 'none'); d.sourceOrphan++;
      gap(d, String(e.id), 'no_source_field', e.title);
    }
    d.deletedExcluded = schedRowsAll.filter((e) => e.deleted_at).length;
    addEdge('scheduleEvents', 'scheduleEvent.source', d.total, d.total - d.sourceOrphan - d.ownerOrphan, { to: 'source|derivedFrom|task|memory', missingIds: d.gaps.filter(g => g.reason === 'no_source_field').map(g => g.id), note: 'tomorrow_schedule_events 旧行无来源列；只能在写侧新增来源后回填' });
    nodes.scheduleEvents = live.filter(e => e.owner_id).map((e) => ({ id: String(e.id), title: maskLabel(e.title, 60), owner: e.owner_id, sourceBasis: 'none' }));
    finishDomain('scheduleEvents', d);
  }

  // ----- 6. routines -----
  {
    const d = { total: 0, ownerOk: 0, ownerOrphan: 0, sourceOrphan: 0, basis: { explicit: 0, derived: 0, legacy: 0, none: 0 }, gaps: [] };
    const items = routineItems;
    for (const r of items) {
      const owner = r.ownerId || r.owner || r.actor || null;
      if (!inScope(owner)) continue;
      d.total++; const id = String(r.id);
      if (!owner) { d.ownerOrphan++; bump(d, 'none'); gap(d, id, 'owner_missing', r.title); continue; }
      d.ownerOk++;
      const src = r.source || r.origin || r.conversationId || r.messageId || r.turnId || r.sourceRefs;
      const hasTask = !!(r.taskId || (r.action && (r.action.taskId || r.action.sourceTaskId)));
      let basis = 'none';
      if (src) basis = (r.source && r.source.type === 'legacy') ? 'legacy' : 'explicit';
      bump(d, basis);
      if (basis === 'none') { d.sourceOrphan++; gap(d, id, hasTask ? 'task_link_only_no_source' : 'no_source', r.title); }
      r._scanHasTask = hasTask;
    }
    addEdge('routines', 'routine.source', d.total, d.total - d.sourceOrphan - d.ownerOrphan, { to: 'conversation|message|turn|task|memory', missingIds: d.gaps.filter(g => g.reason !== 'owner_missing').map(g => g.id), note: 'routines 旧行无来源字段；仅 action.type/task，无 taskId' });
    nodes.routines = items.filter(r => inScope(r.ownerId || r.owner || r.actor || null)).map((r) => ({ id: String(r.id), title: maskLabel(r.title, 60), sourceBasis: 'none', enabled: r.enabled !== false }));
    finishDomain('routines', d);
  }

  // ----- 7. projects -----
  {
    const d = { total: 0, ownerOk: 0, ownerOrphan: 0, sourceOrphan: 0, linkedTasks: 0, emptyShells: 0, basis: { explicit: 0, derived: 0, legacy: 0, none: 0 }, gaps: [] };
    const scope = projectRows.filter((p) => inScope(p.owner_id || null));
    for (const p of scope) {
      d.total++; const owner = p.owner_id || null; const id = String(p.id);
      if (!owner) { d.ownerOrphan++; bump(d, 'none'); gap(d, id, 'owner_missing', p.name); continue; }
      d.ownerOk++;
      const linked = taskRowsAll.filter((t) => String(t.project_id || '') === id);
      if (linked.length === 0) d.emptyShells++;
      if (p.source || p.origin) { bump(d, 'explicit'); } else { bump(d, 'none'); d.sourceOrphan++; gap(d, id, 'no_source+empty_shell', p.name); }
      d.linkedTasks += linked.length;
    }
    addEdge('projects', 'project.tasks', d.total, d.total - d.emptyShells, { to: 'tasks', missingIds: scope.filter(p => !taskRowsAll.some(t => String(t.project_id || '') === String(p.id))).map(p => String(p.id)), note: '至少挂 1 个真实 task；0 个=空壳项目（应归档/不进内测基线）' });
    d.linkedTaskTotal = d.linkedTasks;
    nodes.projects = scope.map((p) => ({ id: String(p.id), name: maskLabel(p.name, 60), owner: p.owner_id, emptyShell: !taskRowsAll.some(t => String(t.project_id || '') === String(p.id)), sourceBasis: (p.source || p.origin) ? 'explicit' : 'none' }));
    finishDomain('projects', d);
  }

  // ----- 8. agentTasks -----
  {
    const d = { total: 0, ownerOk: 0, ownerOrphan: 0, sourceOrphan: 0, basis: { explicit: 0, derived: 0, legacy: 0, none: 0 }, gaps: [] };
    const items = Array.isArray(agentTasks && agentTasks.tasks) ? agentTasks.tasks : [];
    let convCovered = 0, taskOrProject = 0;
    const missingConv = [], missingTask = [];
    for (const a of items) {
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
      if (linkedId) { const tr = taskById.get(String(linkedId)); tpOk = !!(tr && tr.owner_id === owner); if (tr && tr.owner_id && tr.owner_id !== owner) noteCross('agentTasks', id, 'userTaskId', linkedId, owner, { owner: tr.owner_id }); }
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
    addEdge('agentTasks', 'agentTask.taskOrProject', d.total, taskOrProject, { to: 'tasks|projects', gateRequired: false, missingIds: missingTask, note: '仅可从上下文确定时必填（explicit）；当前全部无 userTaskId/linkedTaskId/projectId → needs-review，不猜' });
    d.conversationCovered = convCovered;
    d.taskOrProjectCovered = taskOrProject;
    nodes.agentTasks = items.filter(a => inScope(a.actor || null)).map((a) => ({ id: String(a.taskId || a.id), name: maskLabel(a.name, 60), owner: a.actor, status: a.status || null, conversationId: a.conversationId || null, sourceBasis: convMap.has(String(a.actor) + '|' + String(a.conversationId)) ? 'derived' : 'none' }));
    finishDomain('agentTasks', d);
  }

  // ----- 9. notifications -----
  {
    const d = { total: 0, ownerOk: 0, ownerOrphan: 0, sourceOrphan: 0, basis: { explicit: 0, derived: 0, legacy: 0, none: 0 }, gaps: [] };
    const items = Array.isArray(notifications && notifications.items) ? notifications.items : [];
    let covered = 0;
    for (const n of items) {
      const owner = n.owner || n.actor || null;
      if (!inScope(owner)) continue;
      d.total++; const id = String(n.id);
      if (!owner) { d.ownerOrphan++; bump(d, 'none'); gap(d, id, 'owner_missing', n.title); continue; }
      d.ownerOk++;
      const refId = n.refId || (n.meta && (n.meta.eventId || n.meta.routineId || n.meta.taskId)) || null;
      let ok = false;
      if (refId) {
        if (schedById.has(String(refId))) ok = true;
        else if (String(refId).startsWith('routine-')) ok = routineIds.has(String(refId));
        else if (resolveRef(refId)) { const r = resolveRef(refId); ok = !r.owner || r.owner === owner; }
      }
      if (ok) covered++;
      let basis = ok ? 'explicit' : 'none';
      bump(d, basis);
      if (!ok) { d.sourceOrphan++; gap(d, id, refId ? 'ref_dangling' : 'no_ref', n.title); }
    }
    addEdge('notifications', 'notification.source', d.total, covered, { to: 'calendar|event|routine|task|artifact|message', missingIds: d.gaps.filter(g => g.reason !== 'owner_missing').map(g => g.id) });
    d.refResolved = covered;
    nodes.notifications = items.filter(n => inScope(n.owner || n.actor || null)).map((n) => ({ id: String(n.id), kind: n.kind || null, title: maskLabel(n.title, 60), owner: n.owner || n.actor || null, refId: n.refId || null, sourceBasis: 'derived' }));
    finishDomain('notifications', d);
  }

  // ----- 10. documents (tomorrow_documents, live) -----
  {
    const d = { total: 0, ownerOk: 0, ownerOrphan: 0, sourceOrphan: 0, deleted: 0, basis: { explicit: 0, derived: 0, legacy: 0, none: 0 }, gaps: [] };
    const active = docRowsAll.filter((x) => x.status === 'active' && inScope(x.owner_id || null));
    let registered = 0, viaArtifact = 0, viaMigration = 0;
    for (const x of active) {
      d.total++; const owner = x.owner_id || null; const id = String(x.doc_id);
      if (!owner) { d.ownerOrphan++; bump(d, 'none'); gap(d, id, 'owner_missing', x.title); continue; }
      d.ownerOk++;
      const inArt = artDocIds.has(id);
      const inMig = migrationDocIds.has(String(id));
      if (inArt) viaArtifact++;
      if (inMig && !inArt) viaMigration++;
      let basis = 'none';
      if (inArt) basis = 'explicit';
      else if (inMig) basis = 'derived';
      else if (x.created_at) basis = 'none';
      bump(d, basis);
      if (basis === 'none') { d.sourceOrphan++; gap(d, id, 'not_registered_in_work_artifacts_or_migration', x.title); }
      if (inArt || inMig) registered++;
    }
    d.deletedExcluded = docRowsAll.filter((x) => x.status !== 'active').length;
    addEdge('documents', 'document.registration', d.total, registered, { to: 'work-artifacts|artifact_hash migration', missingIds: d.gaps.filter(g => g.reason !== 'owner_missing').map(g => g.id), note: '旧文档库：有 work-artifacts.docId（explicit）或 artifact_hash→doc_id 迁移记录（derived）；无登记=legacy/needs-review，不伪造' });
    d.registered = registered;
    d.viaArtifact = viaArtifact;
    d.viaMigration = viaMigration;
    nodes.documents = active.filter(x => x.owner_id).map((x) => ({ id: String(x.doc_id), title: maskLabel(x.title, 60), format: x.format || null, owner: x.owner_id, sourceBasis: artDocIds.has(String(x.doc_id)) ? 'explicit' : (migrationDocIds.has(String(x.doc_id)) ? 'derived' : 'none') }));
    finishDomain('documents', d);
  }

  // ----- 11. legacy events table (informational; 无 owner 列) -----
  {
    const evs = rows(appDb, 'select id, source, ts, payload_json from events');
    const bySource = {};
    for (const e of evs) bySource[e.source || 'null'] = (bySource[e.source || 'null'] || 0) + 1;
    domains.legacyEvents = {
      gateRequired: false, total: evs.length, ownerOk: 0, ownerOrphan: evs.length, sourceOrphan: 0, orphan: evs.length, legacy: evs.length,
      basis: { explicit: 0, derived: 0, legacy: evs.length, none: 0 }, bySource,
      gaps: [{ id: 'events.*', reason: 'no_owner_column', summary: '旧 events 投影日志无 owner 列，只能按 source/ts 留档；不作为工作记忆图节点/回填来源' }],
      gapCount: 1,
      note: 'legacy 全局事件投影日志，不计入 requiredNodes/orphan 汇总；单列提示',
    };
    nodes.legacyEvents = [];
  }

  // ----- 12. 通知/判断/关系/消息：非必达节点，单列 -----
  {
    const jd = Array.isArray(judgments && judgments.items) ? judgments.items : [];
    const rel = Array.isArray(relations && relations.edges) ? relations.edges : [];
    domains.judgments = {
      gateRequired: false, total: jd.length, ownerOk: jd.filter((x) => x.actor).length, ownerOrphan: 0, sourceOrphan: 0, orphan: 0,
      legacy: jd.length, basis: { explicit: 0, derived: 0, legacy: jd.length, none: 0 },
      note: '判断日志：refs.target 是动作目标（如 memory.append/tasks.create），不是源对象 id；有 basis 说明，但无统一来源对象回链 → 记为 legacy，不伪造 source object',
      gaps: [], gapCount: 0,
    };
    domains.relations = {
      gateRequired: false, total: rel.length, ownerOk: rel.filter((x) => x.actor).length, ownerOrphan: 0, sourceOrphan: 0, orphan: 0,
      legacy: 0, basis: { explicit: rel.length, derived: 0, legacy: 0, none: 0 },
      note: '关系边：from/to 是 owner/人名等节点标签，非对象 id；仅作参考图，不计必达边。演示链相关边不纳入本任务改写',
      gaps: [], gapCount: 0,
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
  const coverage = {
    requiredNodes: sum('total'),
    ownerOk: sum('ownerOk'),
    ownerOrphan: sum('ownerOrphan'),
    sourceOrphan: sum('sourceOrphan'),
    orphan: sum('orphan'),
    explicit: sumBasis('explicit'),
    derived: sumBasis('derived'),
    legacy: sumBasis('legacy'),
    none: sumBasis('none'),
    legacyShare: 0,
    crossOwner,
    requiredEdges: edgeIndex.filter((e) => e.gateRequired).length,
    requiredEdgeCoverage: null,
    domains: reqNames.length,
    informational: {
      legacyEvents: domains.legacyEvents.total,
      judgments: domains.judgments.total,
      relations: domains.relations.total,
      messages: domains.messages.messageItems,
      followups: domains.followups.total,
    },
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
    { name: 'ownerOrphan==0', pass: coverage.ownerOrphan === 0, actual: coverage.ownerOrphan, expected: 0, detail: '必达对象 owner 缺失数' },
    { name: 'sourceOrphan==0', pass: coverage.sourceOrphan === 0, actual: coverage.sourceOrphan, expected: 0, detail: 'owner 在但无任何来源依据（basis=none）的对象数' },
    { name: 'requiredEdges==100%', pass: failingEdges.length === 0, actual: coverage.requiredEdgeCoverage, expected: 1, detail: `${failingEdges.length}/${reqEdges.length} 条必达边未满`, failingEdges },
    { name: 'crossOwner==0', pass: crossOwner === 0, actual: crossOwner, expected: 0, detail: '跨 owner 引用边（可解析到 owner 的引用）', samples: crossOwnerSamples.slice(0, 8) },
    { name: 'legacyReported', pass: true, actual: coverage.legacy, expected: 'reported', detail: 'legacy 仅旧数据并单列（不阻塞，但 exact/derived 未达 100%）' },
  ];
  const gate = {
    pass: checks.filter((c) => c.name !== 'legacyReported').every((c) => c.pass),
    verdict: null,
    checks,
    failing: checks.filter((c) => !c.pass && c.name !== 'legacyReported').map((c) => c.name),
    legacyAllowedOnlyForOldData: true,
  };
  gate.verdict = gate.pass ? 'pass' : 'fail';

  // gap top
  const gapTop = reqNames.map((k) => ({ domain: k, gapCount: domains[k].gapCount, orphan: domains[k].orphan, sourceOrphan: domains[k].sourceOrphan, ownerOrphan: domains[k].ownerOrphan }))
    .filter((x) => x.gapCount > 0).sort((a, b) => b.orphan - a.orphan || b.gapCount - a.gapCount);

  // 只读连接显式关闭（Windows 下未关闭句柄会阻止临时目录清理/文件替换）
  try { appDb?.close(); } catch {}
  try { tdb?.close(); } catch {}

  return {
    schemaVersion: 1,
    generatedAt: new Date(opts.now || Date.now()).toISOString(),
    dataDir: dir,
    owner: ownerFilter,
    readOnly: true,
    basisDefinitions: {
      explicit: '写时外键/refs（sources[]、taskId、projectId、conversationId、event_id、memoryRefs、derivedFrom 等）',
      derived: 'sections.sourceRefs / derivedFrom / sourceText+消息精确匹配 / memory_event 投影 / migration 登记',
      legacy: '只有旧来源标签/provenance/事件投影，无 messageId/turnId/origin；不得伪装 exact',
      none: '无任何来源依据 → sourceOrphan',
    },
    warnings,
    domains,
    edges: edgeIndex,
    crossOwner: { count: crossOwner, samples: crossOwnerSamples },
    unresolvedRefs: { count: unresolvedRefs.length, samples: unresolvedRefs },
    coverage,
    gate,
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
      ...(d.memoryEventProjected !== undefined ? { memoryEventProjected: d.memoryEventProjected, withMessageId: d.withMessageId, withWorkRefs: d.withWorkRefs } : {}),
      ...(d.sourcesExpanded !== undefined ? { sourcesExpanded: d.sourcesExpanded, anchorCovered: d.anchorCovered, taskLinked: d.taskLinked } : {}),
      ...(d.conversationCovered !== undefined ? { conversationCovered: d.conversationCovered, taskOrProjectCovered: d.taskOrProjectCovered } : {}),
      ...(d.linkedTasks !== undefined ? { linkedTasks: d.linkedTasks, emptyShells: d.emptyShells } : {}),
      ...(d.registered !== undefined ? { registered: d.registered } : {}),
      ...(d.deletedExcluded !== undefined ? { deletedExcluded: d.deletedExcluded } : {}),
      ...(d.messageItems !== undefined ? { messageItems: d.messageItems, sqliteMessageRows: d.sqliteMessageRows } : {}),
      ...(d.bySource ? { bySource: d.bySource } : {}),
    };
  }
  const edges = scan.edges.map((e) => ({ domain: e.domain, edge: e.edge, from: e.from, to: e.to, total: e.total, covered: e.covered, coverage: e.coverage, gateRequired: e.gateRequired }));
  const nodes = {};
  for (const [name, list] of Object.entries(scan.nodes || {})) {
    if (!Array.isArray(list)) continue;
    nodes[name] = list.slice(0, 500);
  }
  return {
    status: 200,
    body: {
      object: 'work.overview',
      owner: actor,
      generatedAt: scan.generatedAt,
      readOnly: true,
      coverage: scan.coverage,
      gate: { pass: scan.gate.pass, verdict: scan.gate.verdict, failing: scan.gate.failing, checks: scan.gate.checks.map((c) => ({ name: c.name, pass: c.pass, actual: c.actual, expected: c.expected, detail: c.detail })) },
      domains: domainView,
      edges,
      nodes,
      warnings: scan.warnings,
      note: 'owner 隔离；仅汇总 id/标题级信息与覆盖统计，不返回消息原文、fact 原文或来源 excerpt。当前为读侧如实报告：gate 不通过不隐藏。',
    },
  };
}
