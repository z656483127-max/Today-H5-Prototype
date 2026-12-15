#!/usr/bin/env node
// P0 全信息源关联 · 可核实回填（dry-run 默认；--apply 仅用于副本，先自动备份）
// 用法:
//   node scripts/today-align/p0-backfill.mjs --data D:\r3tmp\run7\p0-copy --out docs\evidence\today-align-r7-20261214\p0\backfill-before.json
//   node scripts/today-align/p0-backfill.mjs --data D:\r3tmp\run7\p0-copy --apply --out ...\backfill-apply.json
// 只回填「可核实」证据：
//   1) task.result.sourceText ↔ 同 owner user 消息：时间窗 [task.created-20min, task.created+1min]、精确文本/整条消息被 sourceText 包含，唯一最优；
//      patch result_json 增加 sourceConversationId/sourceMessageId/sourceBasis/sourceMatch（不改 conversation_id 列、不猜项目/memory）。
//   2) work-artifacts：sources 为空但 sections[].sourceRefs 有可解析对象引用 → 展开 sources[]；task- 前缀引用唯一时回填 taskId（derived，不猜）。
// 其余一律不写：sourceText 无唯一匹配 / 无 result / 无来源字段的旧任务、旧 facts、旧文档、日程、例程、project、agentTasks、通知 → legacy / needs-review，原样保留。
// 绝不在本脚本内写生产：--apply 只对 --data 指向的目录生效；脚本不会连接任何远程/生产路径（由调用者给出副本路径）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const getSqlite = () => { try { return process.getBuiltinModule?.('node:sqlite')?.DatabaseSync || null; } catch { return null; } };
const clip = (v, n = 70) => { const s = String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };
function arg(name, argv) { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : null; }
function has(name, argv) { return argv.includes(name); }
function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }
function writeJsonAtomic(file, value) {
  const tmp = file + '.p0-tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}
function getScheduledRows(db) {
  try { return db.prepare('select * from tomorrow_schedule_events').all(); } catch { return []; }
}
const norm = (s) => String(s || '').replace(/\s+/g, '').trim();
const hasCjk = (s) => /[\u4e00-\u9fff]/.test(s);

/** 严格匹配：task.result.sourceText → 同 owner 的 user 消息（时间窗 + 唯一最优）。 */
export function matchTaskMessage(task, result, messagesByActor) {
  const st = norm(result && result.sourceText);
  if (!st) return { ok: false, reason: 'no_sourceText' };
  const arr = messagesByActor.get(task.owner_id) || [];
  const created = Date.parse(task.created_at);
  const cands = [];
  for (const m of arr) {
    if (m.role !== 'user') continue;
    const mt = norm(m.text);
    if (!mt) continue;
    const ts = Date.parse(m.ts);
    if (!Number.isFinite(ts) || !Number.isFinite(created)) continue;
    const dt = created - ts; // >0: 消息在任务之前
    if (dt < -60 * 1000 || dt > 20 * 60 * 1000) continue;
    let rule = null;
    if (mt === st) rule = 'exact';
    else if (mt.length >= 6 && st.includes(mt)) rule = 'message_substring';
    else if (st.length >= 8 && mt.includes(st)) rule = 'source_substring';
    if (!rule) continue;
    if (rule === 'message_substring' && !hasCjk(mt) && mt.length < 12) continue;
    cands.push({ m, rule, dt });
  }
  if (!cands.length) return { ok: false, reason: 'no_message_in_window' };
  const rank = { exact: 0, message_substring: 1, source_substring: 2 };
  cands.sort((a, b) => rank[a.rule] - rank[b.rule] || Math.abs(a.dt) - Math.abs(b.dt));
  const best = cands[0];
  const sameTop = cands.filter((c) => c.rule === best.rule && c.m.id !== best.m.id && Math.abs(c.dt - best.dt) < 1500);
  if (sameTop.length) return { ok: false, reason: 'ambiguous_same_rank_within_1500ms' };
  return {
    ok: true, rule: best.rule, dtMs: best.dt > 0 ? best.dt : 0,
    conversationId: best.m.conversationId, messageId: best.m.id, messageTs: best.m.ts,
    candidateCount: cands.length,
  };
}

export function buildPlan({ dataDir, ownerFilter = null, nowIso = new Date().toISOString() }) {
  const dir = path.resolve(dataDir);
  const DatabaseSync = getSqlite();
  if (!DatabaseSync) throw new Error('node:sqlite unavailable');
  const appFile = path.join(dir, 'app.sqlite');
  if (!fs.existsSync(appFile)) throw new Error('app.sqlite 不存在: ' + appFile);
  const db = new DatabaseSync(appFile, { readOnly: true });
  let tasks = [], docs = [], sched = [], mig = [], archiveIds = [];
  try { tasks = db.prepare('select * from tasks').all(); } catch {}
  try { docs = db.prepare('select * from tomorrow_documents').all(); } catch {}
  try { sched = db.prepare('select * from tomorrow_schedule_events').all(); } catch {}
  try { mig = db.prepare('select * from tomorrow_document_migration').all(); } catch {}
  try { archiveIds = db.prepare('select id from curate_archive').all().map((r) => String(r.id)); } catch {}
  db.close();
  // D1：归档/忽略对象不进保留基线，不参与回填
  const archiveIdSet = new Set(archiveIds);
  tasks = tasks.filter((t) => !archiveIdSet.has(String(t.id)) && String(t.status || '') !== 'archived' && !['archived', 'ignored'].includes(String(t.disposition || '')));
  const messages = readJson(path.join(dir, 'messages.json')) || { conversations: [] };
  const memory = readJson(path.join(dir, 'memory.json')) || { facts: [] };
  const artifactsDoc = readJson(path.join(dir, 'work-artifacts.json')) || { items: [] };
  const calendar = readJson(path.join(dir, 'calendar.json')) || { entries: [] };
  const agentTasks = readJson(path.join(dir, 'agent-tasks.json')) || { tasks: [] };
  const routines = readJson(path.join(dir, 'routines.json')) || { routines: [] };
  const notifications = readJson(path.join(dir, 'work-notifications.json')) || { items: [] };
  const follows = readJson(path.join(dir, 'work-followups.json')) || { items: {} };

  const inScope = (o) => !ownerFilter || o === ownerFilter;
  const ownerOf = (o) => o || null;
  const factsRaw = Array.isArray(memory.facts) ? memory.facts : [];
  const archivedFactIds = new Set((Array.isArray(memory.archive) ? memory.archive : []).map((r) => r && String(r.factId)).filter(Boolean));
  const facts = factsRaw.filter((f) => !archivedFactIds.has(String(f.factId)) && !f.archivedAt);
  const factById = new Map(facts.map((f) => [String(f.factId), f]));
  const taskById = new Map(tasks.map((t) => [String(t.id), t]));
  const artifacts = Array.isArray(artifactsDoc.items) ? artifactsDoc.items : [];
  const isArtifactArchived = (a) => !!(a && (a.archived === true || a.archivedAt || a.status === 'archived'));
  const liveArtifacts = artifacts.filter((a) => !isArtifactArchived(a));
  const liveArtifactIds = new Set();
  for (const a of liveArtifacts) { if (a.hash) liveArtifactIds.add(String(a.hash)); if (a.docId) liveArtifactIds.add(String(a.docId)); }

  // 消息索引 actor → items（带 conversationId）
  const messagesByActor = new Map();
  let msgTotal = 0;
  for (const c of Array.isArray(messages.conversations) ? messages.conversations : []) {
    let arr = messagesByActor.get(c.actor);
    if (!arr) { arr = []; messagesByActor.set(c.actor, arr); }
    for (const m of c.items || []) { arr.push({ ...m, conversationId: c.conversationId }); msgTotal++; }
  }
  const convExists = (actor, cid) => (messages.conversations || []).some((c) => c.actor === actor && c.conversationId === cid);
  const eventOwner = new Map();
  try {
    const db2 = new DatabaseSync(appFile, { readOnly: true });
    for (const e of db2.prepare('select event_id, actor from tomorrow_events').all()) eventOwner.set(String(e.event_id), e.actor || null);
    db2.close();
  } catch {}
  const schedIds = new Set(sched.map((e) => String(e.id)));
  const routineIds = new Set((routines.routines || []).map((r) => String(r.id)));
  const migDocIds = new Set(mig.map((m) => String(m.doc_id)));
  const artDocIds = new Set(artifacts.map((a) => a.docId).filter(Boolean).map(String));

  const actions = [];
  const taskPatches = []; // {id, result}
  const artifactPatches = []; // {index, hash, patch}
  const schedulePatches = []; // {id, patch}
  const factPatches = []; // {factId, workRefs}
  const add = (domain, id, action, basis, reason, summary, extra = {}) => actions.push({ domain, id: String(id), action, basis, reason, summary: clip(summary, 70), ...extra });

  // ---------- 1. tasks ----------
  for (const t of tasks) {
    if (!inScope(ownerOf(t.owner_id))) continue;
    const id = String(t.id);
    const result = (() => { try { return t.result_json ? JSON.parse(t.result_json) : null; } catch { return null; } })();
    const title = (result && result.title) || t.name || id;
    if (!t.owner_id) { add('tasks', id, 'needs-review', 'legacy', 'owner_missing_old_background_task', title, { archiveCandidate: true }); continue; }
    if (result && (result.sourceMessageId || result.sourceConversationId) && result.sourceBasis) {
      add('tasks', id, 'keep', 'derived', 'already_backfilled', title); continue;
    }
    const hasExplicit = (result && Array.isArray(result.memoryRefs) && result.memoryRefs.length > 0) || !!t.event_id || !!t.conversation_id || !!t.source_kind;
    if (result && typeof result.sourceText === 'string' && result.sourceText.trim()) {
      const m = matchTaskMessage(t, result, messagesByActor);
      if (m.ok) {
        const patch = {
          ...result,
          sourceConversationId: m.conversationId,
          sourceMessageId: m.messageId,
          sourceMessageIds: [m.messageId],
          sourceBasis: m.rule === 'exact' ? 'derived_exact_text' : 'derived_message_substring',
          sourceMatch: { rule: m.rule, messageTs: m.messageTs, deltaMs: m.dtMs, matchedBy: 'p0-backfill', matchedAt: nowIso },
        };
        taskPatches.push({ id, beforeKeys: Object.keys(result), afterResult: patch });
        add('tasks', id, 'patch', 'derived', m.rule === 'exact' ? 'exact_text_in_time_window' : 'user_message_contained_in_sourceText_in_time_window', title, {
          rule: m.rule, messageId: m.messageId, conversationId: m.conversationId, messageTs: m.messageTs, dtMs: m.dtMs,
          ...(hasExplicit ? { note: '已有显式来源字段，追加消息级证据' } : {}),
        });
      } else {
        add('tasks', id, 'needs-review', 'legacy', m.reason, title, { hasSourceText: true, ...(hasExplicit ? { hasExplicitSource: true } : {}) });
      }
      continue;
    }
    if (hasExplicit) { add('tasks', id, 'keep', 'explicit', 'explicit_source_fields_present', title); continue; }
    add('tasks', id, 'legacy', 'legacy', 'no_result_no_source_fields', title);
  }

  // ---------- 2. artifacts ----------
  for (let i = 0; i < artifacts.length; i++) {
    const a = artifacts[i];
    if (!inScope(ownerOf(a.owner))) continue;
    const id = String(a.hash || a.docId || a.title || i);
    const title = a.title || id;
    if (isArtifactArchived(a)) { add('artifacts', id, 'keep', 'legacy', 'archived_not_in_baseline', title); continue; }
    if (!a.owner) { add('artifacts', id, 'needs-review', 'legacy', 'owner_missing', title); continue; }
    const existing = Array.isArray(a.sources) ? a.sources : [];
    if (existing.length > 0) { add('artifacts', id, 'keep', 'explicit', 'sources_already_expanded', title, { sourcesCount: existing.length, taskId: a.taskId || null }); continue; }
    const refs = [];
    for (const sec of a.sections || []) for (const r of sec.sourceRefs || []) { const s = String(r); if (!s.startsWith('metric:') && !refs.includes(s)) refs.push(s); }
    if (!refs.length) { add('artifacts', id, 'needs-review', 'legacy', 'no_source_refs', title); continue; }
    const resolved = refs.map((r) => {
      if (factById.has(r)) return { r, kind: 'fact', obj: factById.get(r) };
      if (taskById.has(r)) return { r, kind: 'task', obj: taskById.get(r) };
      return { r, kind: 'unresolved', obj: null };
    });
    const bad = resolved.filter((x) => x.kind === 'unresolved');
    const cross = resolved.filter((x) => x.obj && (x.obj.actor || x.obj.owner_id) && (x.obj.actor || x.obj.owner_id) !== a.owner);
    if (bad.length || cross.length) { add('artifacts', id, 'needs-review', 'legacy', bad.length ? 'section_refs_unresolved' : 'section_refs_cross_owner', title, { refs, bad: bad.map((x) => x.r) }); continue; }
    const sources = [];
    for (const x of resolved) {
      if (x.kind === 'fact') {
        const f = x.obj;
        sources.push({
          type: 'memory', id: x.r, factId: x.r, memoryId: x.r,
          label: clip(f.text || f.topicText || x.r, 60),
          excerpt: clip(f.text || '', 120),
          ...(f.source ? { source: clip(f.source, 80) } : {}),
        });
      } else {
        const t = x.obj;
        sources.push({ type: 'task', id: x.r, label: clip(t.name || x.r, 60), excerpt: clip('任务：' + (t.name || x.r), 120) });
      }
    }
    const taskRefs = resolved.filter((x) => x.kind === 'task').map((x) => x.r);
    const primaryTask = taskRefs.filter((r) => r.startsWith('task-'));
    const taskId = primaryTask.length === 1 ? primaryTask[0] : (taskRefs.length === 1 ? taskRefs[0] : null);
    const patch = {
      sources,
      sourcesCount: sources.length,
      taskId: taskId || null,
      ...(taskRefs.length ? { relatedTaskIds: taskRefs } : {}),
      ...(taskId ? { taskLinkBasis: 'derived_sections_sourceRefs' } : {}),
      backfill: {
        basis: 'derived', rule: 'sections[].sourceRefs → sources[]; taskId=唯一 task- 前缀引用（不猜）',
        sourceRefs: refs, relatedTaskIds: taskRefs, appliedAt: nowIso, by: 'p0-backfill',
      },
    };
    artifactPatches.push({ index: i, hash: a.hash || null, title, patch });
    add('artifacts', id, 'patch', 'derived', 'expand_sources_from_sections_sourceRefs', title, {
      sourcesCount: sources.length, sourceTypes: sources.map((s) => s.type), taskId: taskId || null, relatedTaskIds: taskRefs,
      ...(taskId ? { taskLinkBasis: 'derived_sections_sourceRefs' } : {}),
    });
  }

  // ---------- 3. calendar ----------
  for (const e of Array.isArray(calendar.entries) ? calendar.entries : []) {
    const owner = e.actor || e.ownerId || e.owner || null;
    if (!inScope(owner)) continue;
    const id = String(e.id);
    if (!owner) { add('calendar', id, 'needs-review', 'legacy', 'owner_missing', e.title); continue; }
    const derived = Array.isArray(e.derivedFrom) ? e.derivedFrom : [];
    const ok = derived.length > 0 && derived.every((r) => eventOwner.get(String(r)) === owner);
    if (ok) add('calendar', id, 'keep', 'derived', 'derivedFrom_resolves_same_owner_event', e.title, { derivedFrom: derived });
    else add('calendar', id, 'needs-review', 'legacy', derived.length ? 'derivedFrom_unresolved_or_cross_owner' : 'no_derivedFrom', e.title);
  }

  // ---------- 4. schedule events ----------
  for (const e of sched) {
    if (!inScope(ownerOf(e.owner_id))) continue;
    if (e.deleted_at) { add('scheduleEvents', String(e.id), 'keep', 'legacy', 'soft_deleted_not_live_object', e.title); continue; }
    const title = String(e.title || '').trim();
    if (!e.owner_id) { add('scheduleEvents', String(e.id), 'needs-review', 'legacy', 'owner_missing', title); continue; }
    // 可核实来源：同 owner user 消息在 [created-20min, created+1min] 内包含标题（>=2 字），唯一最优
    const created = Date.parse(e.created_at);
    const cands = [];
    if (title.length >= 2 && Number.isFinite(created)) {
      for (const m of (messagesByActor.get(e.owner_id) || [])) {
        if (m.role !== 'user') continue;
        const ts = Date.parse(m.ts);
        if (!Number.isFinite(ts)) continue;
        const dt = created - ts;
        if (dt < -60 * 1000 || dt > 20 * 60 * 1000) continue;
        if (!String(m.text || '').includes(title)) continue;
        cands.push({ m, dt });
      }
    }
    cands.sort((a, b) => Math.abs(a.dt) - Math.abs(b.dt));
    const best = cands[0] || null;
    const tie = best ? cands.some((c) => c.m.id !== best.m.id && Math.abs(c.dt - best.dt) < 1500) : false;
    if (best && !tie) {
      const patch = {
        sourceConversationId: best.m.conversationId,
        sourceMessageId: best.m.id,
        sourceBasis: 'derived_title_in_user_message',
        sourceMatch: { rule: 'title_substring', messageTs: best.m.ts, deltaMs: best.dt, matchedBy: 'p0-backfill', matchedAt: nowIso },
      };
      schedulePatches.push({ id: String(e.id), patch });
      add('scheduleEvents', String(e.id), 'patch', 'derived', 'title_in_user_message_in_time_window', title, {
        messageId: best.m.id, conversationId: best.m.conversationId, messageTs: best.m.ts, dtMs: best.dt,
      });
    } else {
      add('scheduleEvents', String(e.id), 'needs-review', 'legacy', tie ? 'ambiguous_title_match' : 'no_source_field_in_schedule_events', title);
    }
  }

  // ---------- 5. routines ----------
  for (const r of Array.isArray(routines.routines) ? routines.routines : []) {
    const owner = r.ownerId || r.owner || r.actor || null;
    if (!inScope(owner)) continue;
    const src = r.source || r.origin || r.conversationId || r.messageId || r.turnId || r.sourceRefs;
    if (src) add('routines', String(r.id), 'keep', 'explicit', 'source_field_present', r.title);
    else add('routines', String(r.id), 'needs-review', 'legacy', 'no_source_fields', r.title);
  }

  // ---------- 6. projects ----------
  const linkedCount = (pid) => tasks.filter((t) => String(t.project_id || '') === String(pid)).length;
  for (const p of (() => { try { const db3 = new DatabaseSync(appFile, { readOnly: true }); const r = db3.prepare('select * from tomorrow_projects').all(); db3.close(); return r; } catch { return []; } })()) {
    if (!inScope(ownerOf(p.owner_id))) continue;
    const n = linkedCount(p.id);
    add('projects', String(p.id), 'needs-review', 'legacy', n === 0 ? (p.source || p.origin ? 'empty_shell_project' : 'empty_shell_no_source') : 'linked_tasks_present_keep', p.name, { linkedTasks: n, ...(n === 0 ? { archiveCandidate: true } : {}) });
  }

  // ---------- 7. agentTasks ----------
  for (const a of Array.isArray(agentTasks.tasks) ? agentTasks.tasks : []) {
    if (!inScope(ownerOf(a.actor))) continue;
    const id = String(a.taskId || a.id);
    const convOk = a.conversationId && convExists(a.actor, a.conversationId);
    if (!convOk) { add('agentTasks', id, 'needs-review', 'legacy', 'conversation_missing', a.name); continue; }
    const linked = a.userTaskId || a.linkedTaskId || a.workTaskId || a.projectId;
    if (linked) add('agentTasks', id, 'keep', 'explicit', 'conversation_and_task_or_project_present', a.name, { conversationId: a.conversationId });
    else add('agentTasks', id, 'needs-review', 'derived', 'conversation_linked_but_no_task_or_project_evidence', a.name, { conversationId: a.conversationId, conversationResolves: true, taskOrProject: null });
  }

  // ---------- 8. notifications / followups ----------
  const ntfs = Array.isArray(notifications.items) ? notifications.items : (notifications.items && typeof notifications.items === 'object' ? Object.values(notifications.items) : []);
  for (const n of ntfs) {
    if (!inScope(ownerOf(n.owner || n.actor))) continue;
    const id = String(n.id);
    const refId = String(n.refId || (n.meta && (n.meta.eventId || n.meta.routineId || n.meta.taskId)) || '');
    const resolves = refId && (schedIds.has(refId) || routineIds.has(refId) || taskById.has(refId) || factById.has(refId) || eventOwner.has(refId));
    if (resolves) add('notifications', id, 'keep', 'explicit', 'ref_resolves', n.title, { refId });
    else add('notifications', id, 'needs-review', 'legacy', refId ? 'ref_dangling_target_missing' : 'no_ref', n.title, { refId: refId || null });
  }
  const followupItems = Array.isArray(follows.items) ? follows.items : (follows.items && typeof follows.items === 'object' ? Object.values(follows.items) : []);
  for (const f of followupItems) {
    const owner = f.owner || f.actor || null; if (!inScope(owner)) continue;
    add('followups', String(f.id || '?'), 'needs-review', 'legacy', 'followup_without_verified_source', f.title || '');
  }

  // ---------- 9. documents ----------
  for (const d of docs) {
    if (d.status !== 'active') continue;
    if (!inScope(ownerOf(d.owner_id))) continue;
    const id = String(d.doc_id);
    if (artDocIds.has(id)) add('documents', id, 'keep', 'explicit', 'registered_in_work_artifacts', d.title);
    else if (migDocIds.has(id)) add('documents', id, 'keep', 'derived', 'artifact_hash_migration_record', d.title);
    else add('documents', id, 'needs-review', 'legacy', 'unregistered_old_document_no_docid_mapping', d.title, { archiveCandidate: false });
  }

  // ---------- 10. facts ----------
  // D1 conditional：仅对「工作引用事实」投影反向 workRefs（真实入边：task.memoryRefs/memoryLinks、artifact.sources/sections.sourceRefs、fact.taskId）。
  // 不造 workRef：没有真实工作引用的 fact 不写 workRefs；不归档/不猜。
  const incoming = new Map(); // factId -> Map(key -> {type,id,basis})
  const addIncoming = (fid, type, id) => {
    const k = String(fid || ''); if (!k) return;
    let m = incoming.get(k); if (!m) { m = new Map(); incoming.set(k, m); }
    m.set(type + ':' + String(id), { type, id: String(id), basis: 'derived_backreference' });
  };
  for (const t of tasks) {
    if (!t.owner_id) continue;
    const r = (() => { try { return t.result_json ? JSON.parse(t.result_json) : null; } catch { return null; } })();
    if (!r) continue;
    for (const arr of [r.memoryRefs, r.memoryLinks]) {
      if (Array.isArray(arr)) for (const ref of arr) { const fid = typeof ref === 'string' ? ref : (ref && (ref.factId || ref.id || ref.memoryId)); if (fid) addIncoming(fid, 'task', t.id); }
    }
  }
  for (const a of liveArtifacts) {
    const aid = String(a.hash || a.docId || a.title || '');
    for (const s of (Array.isArray(a.sources) ? a.sources : [])) {
      if (!s) continue;
      if (s.type === 'memory' || String(s.id || '').startsWith('fact-') || s.factId) { const fid = String(s.factId || s.id || ''); if (fid) addIncoming(fid, 'artifact', aid); }
    }
    for (const sec of (a.sections || [])) for (const ref of (sec.sourceRefs || [])) { if (typeof ref === 'string' && ref.startsWith('fact-')) addIncoming(ref, 'artifact', aid); }
  }
  const normRef = (raw) => {
    if (raw == null) return null;
    if (typeof raw === 'string') { const s = raw.trim(); if (!s) return null; const m = /^(task|artifact|project|memory|fact):(.+)$/.exec(s); return m ? { type: m[1] === 'memory' ? 'fact' : m[1], id: m[2] } : { type: null, id: s }; }
    if (typeof raw === 'object') { const id = raw.id || raw.taskId || raw.artifactId || raw.hash || raw.factId || raw.projectId; const type = raw.type || (raw.taskId ? 'task' : raw.artifactId ? 'artifact' : null); return id ? { type: type || null, id: String(id) } : null; }
    return null;
  };
  const validExisting = (ref) => {
    if (!ref || !ref.id) return false;
    if (ref.type === 'artifact') return liveArtifactIds.has(ref.id);
    if (ref.type === 'task') return taskById.has(ref.id);
    if (ref.type === 'project') return true; // 由 coverage 校验；此处只保留已有 project 引用
    return !ref.type && (taskById.has(ref.id) || liveArtifactIds.has(ref.id));
  };
  const legacyFactCount = facts.filter((f) => inScope(ownerOf(f.actor)) && !f.messageId && !f.origin && !f.sourceMessageId).length;
  for (const f of facts) {
    if (!inScope(ownerOf(f.actor))) continue;
    const id = String(f.factId);
    const desired = new Map();
    for (const [k, v] of (incoming.get(id) || new Map())) desired.set(k, v);
    if (f.taskId) desired.set('task:' + String(f.taskId), { type: 'task', id: String(f.taskId), basis: 'derived_task_link' });
    const existingRaw = [...(Array.isArray(f.anchors && f.anchors.workRefs) ? f.anchors.workRefs : []), ...(Array.isArray(f.workRefs) ? f.workRefs : [])];
    const existing = existingRaw.map(normRef).filter(Boolean);
    if (desired.size === 0) {
      if (f.messageId || f.origin || f.sourceMessageId) add('facts', id, 'keep', 'explicit', 'origin_or_message_present', '');
      else add('facts', id, 'legacy', 'legacy', 'old_fact_no_messageId_turnId_no_exact_unique_text_basis_not_fabricated', '', { provenance: f.provenance || null });
      continue;
    }
    const existingKey = (r) => (r.type || '') + ':' + r.id;
    const validExistingRefs = existing.filter(validExisting);
    const alreadyCovers = [...desired.values()].every((d) => validExistingRefs.some((e) => e.id === d.id && (!e.type || e.type === d.type))) && validExistingRefs.length === existing.length && existing.length > 0;
    if (alreadyCovers) { add('facts', id, 'keep', 'derived', 'workRefs_already_projected', '', { workRefs: existing.length, workRefsRequired: desired.size }); continue; }
    const merged = new Map();
    for (const e of validExistingRefs) merged.set(existingKey(e), { type: e.type || 'task', id: e.id, basis: 'existing_valid' });
    for (const [k, v] of desired) merged.set(k, v);
    const workRefs = [...merged.values()].map((r) => ({ type: r.type === 'memory' ? 'fact' : r.type, id: r.id, basis: r.basis || 'derived_backreference' }));
    factPatches.push({ factId: id, workRefs });
    add('facts', id, 'patch', 'derived', 'workRefs_projected_from_real_work_backrefs', '', {
      workRefs: workRefs.length, workRefTypes: workRefs.map((r) => r.type + ':' + String(r.id).slice(0, 14)),
    });
  }

  // ---------- 11. legacy events ----------
  try {
    const db4 = new DatabaseSync(appFile, { readOnly: true });
    const evs = db4.prepare('select id, source from events').all(); db4.close();
    for (const e of evs) add('legacyEvents', String(e.id), 'needs-review', 'legacy', 'legacy_events_projection_no_owner_column', '', { source: e.source || null });
  } catch {}

  // ---------- summary ----------
  const summary = { keep: 0, patch: 0, legacy: 0, 'needs-review': 0, totalActions: actions.length };
  for (const a of actions) summary[a.action]++;
  const byDomain = {};
  for (const a of actions) {
    const d = (byDomain[a.domain] ||= { keep: 0, patch: 0, legacy: 0, 'needs-review': 0 });
    d[a.action]++;
  }
  return {
    dataDir: dir, owner: ownerFilter, nowIso, summary, byDomain, actions,
    patches: { tasks: taskPatches, artifacts: artifactPatches, scheduleEvents: schedulePatches, factWorkRefs: factPatches },
    storeInfo: { tasks: tasks.length, facts: facts.length, artifacts: artifacts.length, documents: docs.length, scheduleEvents: sched.length, agentTasks: (agentTasks.tasks || []).length, messages: msgTotal, notifications: ntfs.length, followups: followupItems.length, routines: (routines.routines || []).length },
    legacyFactCount,
  };
}

export function applyPatches({ dataDir, plan }) {
  const dir = path.resolve(dataDir);
  const DatabaseSync = getSqlite();
  const appFile = path.join(dir, 'app.sqlite');
  const applied = { tasks: 0, artifacts: 0, scheduleEvents: 0, factWorkRefs: 0 };
  if (plan.patches.tasks.length) {
    const db = new DatabaseSync(appFile);
    try {
      db.exec('BEGIN IMMEDIATE');
      const stmt = db.prepare('UPDATE tasks SET result_json = ? WHERE id = ?');
      for (const p of plan.patches.tasks) {
        const r = stmt.run(JSON.stringify(p.afterResult), p.id);
        if (Number(r.changes) !== 1) throw new Error('task patch failed: ' + p.id + ' changes=' + r.changes);
        applied.tasks++;
      }
      db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch {} db.close(); throw e; }
    db.close();
  }
  if (plan.patches.artifacts.length) {
    const file = path.join(dir, 'work-artifacts.json');
    const doc = readJson(file);
    if (!doc || !Array.isArray(doc.items)) throw new Error('work-artifacts.json unreadable');
    for (const p of plan.patches.artifacts) {
      const target = doc.items[p.index];
      if (!target || (p.hash && target.hash !== p.hash) || (plan.patches.artifacts.length > 1 && target.title !== p.title)) throw new Error('artifact patch target mismatch: ' + p.title);
      if ((target.sources || []).length > 0) throw new Error('artifact already has sources: ' + p.title);
      const { sources, ...rest } = p.patch;
      Object.assign(target, rest);
      // sources 放在 sourcesCount 前更接近既有条目顺序（JSON 顺序无语义，仅为可读）
      target.sources = sources;
      applied.artifacts++;
    }
    writeJsonAtomic(file, doc);
  }
  if (plan.patches.scheduleEvents.length) {
    const db = new DatabaseSync(appFile);
    try {
      const cols = new Set(db.prepare('pragma table_info(tomorrow_schedule_events)').all().map((c) => c.name));
      for (const [col, type] of [['source_conversation_id', 'TEXT'], ['source_message_id', 'TEXT'], ['source_basis', 'TEXT'], ['source_match_json', 'TEXT']]) {
        if (!cols.has(col)) db.exec(`ALTER TABLE tomorrow_schedule_events ADD COLUMN ${col} ${type}`);
      }
      db.exec('BEGIN IMMEDIATE');
      const stmt = db.prepare("UPDATE tomorrow_schedule_events SET source_conversation_id = ?, source_message_id = ?, source_basis = ?, source_match_json = ? WHERE id = ? AND deleted_at IS NULL");
      for (const p of plan.patches.scheduleEvents) {
        const r = stmt.run(p.patch.sourceConversationId || null, p.patch.sourceMessageId || null, p.patch.sourceBasis || null, JSON.stringify(p.patch.sourceMatch || null), p.id);
        if (Number(r.changes) !== 1) throw new Error('scheduleEvent patch failed: ' + p.id + ' changes=' + r.changes);
        applied.scheduleEvents++;
      }
      db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch {} db.close(); throw e; }
    db.close();
  }
  if (plan.patches.factWorkRefs.length) {
    const file = path.join(dir, 'memory.json');
    const doc = readJson(file);
    if (!doc || !Array.isArray(doc.facts)) throw new Error('memory.json unreadable');
    const byId = new Map(plan.patches.factWorkRefs.map((p) => [p.factId, p.workRefs]));
    for (const f of doc.facts) {
      const refs = byId.get(String(f.factId));
      if (!refs) continue;
      f.anchors = { ...(f.anchors && typeof f.anchors === 'object' ? f.anchors : {}), workRefs: refs };
      applied.factWorkRefs++;
    }
    writeJsonAtomic(file, doc);
  }
  return applied;
}

/** 备份整目录（含 sqlite wal/shm）到不存在的新目录；返回绝对路径。 */
export function backupDataDir(dataDir, backupDir) {
  const src = path.resolve(dataDir);
  let dst = backupDir ? path.resolve(backupDir) : path.join(path.dirname(src), 'p0-backup-' + new Date().toISOString().replace(/[:.]/g, '-'));
  if (fs.existsSync(dst)) throw new Error('backup dir already exists: ' + dst);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.cpSync(src, dst, { recursive: true, errorOnExist: false, force: false, preserveTimestamps: true });
  return dst;
}

export function restoreInstructions(dataDir, backupDir) {
  return [
    '1) 停止所有读写该数据目录的进程（本地 dev/demo/测试）。',
    `2) 把备份目录完整覆盖回数据目录（含 app.sqlite、app.sqlite-wal/shm、work-artifacts.json）：`,
    `   Remove-Item -Recurse -Force '${path.resolve(dataDir)}'; Copy-Item -Recurse '${path.resolve(backupDir)}' '${path.resolve(dataDir)}'`,
    '3) 重新运行 coverage-scan 应回到 apply 前数字（见 backfill-before.json / coverage-before.json）。',
  ];
}

function main() {
  const argv = process.argv.slice(2);
  const data = arg('--data', argv);
  const out = arg('--out', argv);
  const backupDirArg = arg('--backup-dir', argv);
  const owner = arg('--owner', argv);
  const nowIso = arg('--now', argv) || new Date().toISOString();
  const apply = has('--apply', argv);
  if (!data) { console.error('缺少 --data <dir>'); process.exit(2); }
  const plan = buildPlan({ dataDir: data, ownerFilter: owner || null, nowIso });
  const report = {
    schemaVersion: 1, generatedAt: new Date().toISOString(), mode: apply ? 'apply' : 'dry-run',
    dataDir: plan.dataDir, owner: plan.owner, summary: plan.summary, byDomain: plan.byDomain,
    storeInfo: plan.storeInfo, legacyFactCount: plan.legacyFactCount,
    patchPlan: {
      tasks: plan.patches.tasks.length, artifacts: plan.patches.artifacts.length,
      scheduleEvents: plan.patches.scheduleEvents.length, factWorkRefs: plan.patches.factWorkRefs.length,
    },
    actions: plan.actions, applied: { tasks: 0, artifacts: 0, scheduleEvents: 0, factWorkRefs: 0 }, backupDir: null,
    restoreInstructions: null,
  };
  if (apply) {
    const backupDir = backupDataDir(data, backupDirArg || undefined);
    report.backupDir = backupDir;
    const applied = applyPatches({ dataDir: data, plan });
    report.applied = applied;
    report.restoreInstructions = restoreInstructions(data, backupDir);
    console.log(`APPLIED tasks=${applied.tasks} artifacts=${applied.artifacts} scheduleEvents=${applied.scheduleEvents} factWorkRefs=${applied.factWorkRefs}; backup=${backupDir}`);
  } else {
    console.log('DRY-RUN only (no file changed). 加 --apply 才会写 --data 目录（写入前自动备份）。');
  }
  const byAction = plan.summary;
  console.log(`summary: keep=${byAction.keep} patch=${byAction.patch} legacy=${byAction.legacy} needs-review=${byAction['needs-review']} total=${byAction.totalActions}`);
  for (const [d, s] of Object.entries(plan.byDomain)) console.log(`  ${d}: keep=${s.keep} patch=${s.patch} legacy=${s.legacy} needs-review=${s['needs-review']}`);
  if (out) {
    const outPath = path.resolve(out); fs.mkdirSync(path.dirname(outPath), { recursive: true }); fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8'); console.log('WROTE ' + outPath);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
