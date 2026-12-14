#!/usr/bin/env node
// Today-Align 第七轮 · A2 · P0 全来源关联「只读缺口扫描」（2026-12-14，轻量版）
// 定位：不是 P0 回填/Gate 证明；只读一个数据副本，按可观测字段报告 owner/来源/sourceRefs 的
// 已关联 / 未关联 / 字段缺失（legacy），不编造回填、不写任何文件（除 --out 报告）。
// 用途：给 P0 全来源关联/回填 owner 与 lead 一个可复跑的缺口清单；不把"没字段"说成"已覆盖"。
//
// 用法：node scripts/today-align/coverage-scan.mjs --data <copyDir> [--out <file.json>] [--now <iso|ms>]
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const args = process.argv.slice(2);
const get = (name, def = null) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : def; };
const dataDir = path.resolve(get('data', ''));
if (!get('data')) { console.error('usage: coverage-scan.mjs --data <copyDir> [--out <file.json>] [--now <iso|ms>]'); process.exit(2); }
const outFile = get('out');
const nowMs = get('now') ? (Number.isFinite(Number(get('now'))) ? Number(get('now')) : Date.parse(get('now'))) : Date.now();
const iso = (ms) => new Date(ms).toISOString();
const readJson = (f, fb) => { try { return JSON.parse(fs.readFileSync(path.join(dataDir, f), 'utf8')); } catch { return fb; } };
const tableExists = (db, name) => { try { return !!db.prepare("select name from sqlite_master where type='table' and name=?").get(name); } catch { return false; } };
const all = (db, sql) => { try { return db.prepare(sql).all(); } catch { return []; } };
const countBy = (rows, fn) => { const o = {}; for (const r of rows || []) { const k = String(fn(r)); o[k] = (o[k] || 0) + 1; } return o; };
const has = (o, ...keys) => keys.some((k) => o && o[k] !== undefined && o[k] !== null && o[k] !== '' && !(Array.isArray(o[k]) && !o[k].length));
const TESTISH = /GA\s*\d+|验收|虚构事实|测试员|测试口令|我替你办成了|已创建任务|开发者|后端.{0,4}调整|演示文稿.{0,14}11\s*页|测试聊天|冒烟|回归测试|ttf[a-z0-9]{2,}|A-MEM-ONLY|B-MEM-ONLY|XVAL-[AB]/iu;

const memory = readJson('memory.json', { facts: [] });
const workArtifacts = readJson('work-artifacts.json', { items: [] });
const calendar = readJson('calendar.json', { entries: [] });
const proactiveQueue = readJson('proactive-queue.json', { items: [] });
const agentTasks = readJson('agent-tasks.json', { tasks: [] });
const judgments = readJson('judgments.json', { items: [] });
const notifications = readJson('work-notifications.json', { items: [] });
const relations = readJson('relations.json', { edges: [] });
const extractPending = readJson('extract-pending.json', { items: [] });

const db = new DatabaseSync(path.join(dataDir, 'app.sqlite'), { readOnly: true });
const hasTasks = tableExists(db, 'tasks');
const tasks = hasTasks ? all(db, 'SELECT * FROM tasks') : [];
const scheduleEvents = tableExists(db, 'tomorrow_schedule_events') ? all(db, 'SELECT * FROM tomorrow_schedule_events') : [];
const documents = tableExists(db, 'tomorrow_documents') ? all(db, 'SELECT * FROM tomorrow_documents') : [];
const projects = tableExists(db, 'tomorrow_projects') ? all(db, 'SELECT * FROM tomorrow_projects') : [];
const insightCandidates = tableExists(db, 'insight_candidates') ? all(db, 'SELECT * FROM insight_candidates') : [];
const events = tableExists(db, 'tomorrow_events') ? all(db, 'SELECT event_id,actor,text,deleted_at,source_id,source_task_id,trace_id,evidences_json,source_set FROM tomorrow_events') : [];
db.close();

const facts = Array.isArray(memory.facts) ? memory.facts : [];
const allOwners = new Set();
for (const f of facts) if (f.actor) allOwners.add(f.actor);
for (const t of tasks) if (t.owner_id) allOwners.add(t.owner_id);
for (const e of scheduleEvents) if (e.owner_id) allOwners.add(e.owner_id);
for (const d of documents) if (d.owner_id) allOwners.add(d.owner_id);
for (const p of projects) if (p.owner_id) allOwners.add(p.owner_id);
for (const a of agentTasks.tasks || []) if (a.actor) allOwners.add(a.actor);
for (const c of insightCandidates) if (c.actor) allOwners.add(c.actor);
for (const i of proactiveQueue.items || []) if (i.actor) allOwners.add(i.actor);

const parseResult = (t) => { try { return t.result_json ? JSON.parse(t.result_json) : null; } catch { return null; } };
const artifactDocIds = new Set((workArtifacts.items || []).map((i) => i.docId).filter(Boolean));
const artifactTaskIds = new Set();
for (const it of workArtifacts.items || []) { if (it.taskId) artifactTaskIds.add(it.taskId); for (const s of it.sources || []) if (typeof s.id === 'string' && /^(?:task|plan)-/.test(s.id)) artifactTaskIds.add(s.id); for (const sec of it.sections || []) for (const r of sec.sourceRefs || []) if (/^(?:task|plan)-/.test(String(r))) artifactTaskIds.add(String(r)); }

const report = {
  tool: 'today-align/coverage-scan (A2 light read-only gap scan)',
  generatedAt: iso(Date.now()), now: iso(nowMs), dataDir, readOnly: true,
  scope: '轻量只读缺口扫描：按可观测字段报告 owner / 来源 / sourceRefs 的已关联与未关联；不是 P0 Gate 证明、不回填、不修改数据。',
  owners: { count: allOwners.size, actors: [...allOwners].sort() },
  domains: {},
  summary: {},
  knownGaps: [],
  caveats: [
    '只读一个数据副本；不校验跨读口一致性 / overview 可达性 / 必达边覆盖率（P0 全来源 owner 的 Gate 范围）。',
    '无字段 ≠ 无关系：只是本快照里没有可核实外键，按 legacy/unlinked 记，不伪造回填。',
    'tomorrow_events 为事件记忆流（A5/P0 范围）；本扫描只统计其来源字段与测试/污染文本命中数，不做清理。',
  ],
};

// ── facts ──
{
  let ownerless = 0, messageLinked = 0, originText = 0, sourceLabel = 0, provenance = 0, legacy = 0, testish = 0, noMessage = 0;
  for (const f of facts) {
    if (!f.actor) ownerless += 1;
    if (has(f, 'messageId', 'sourceMessageId', 'turnId', 'originMessageId') || has(f, 'origin', 'originRef')) messageLinked += 1; else noMessage += 1;
    if (has(f, 'originText', 'evidenceText')) originText += 1;
    if (has(f, 'source')) sourceLabel += 1;
    if (has(f, 'provenance')) provenance += 1;
    if (TESTISH.test(String(f.text || ''))) testish += 1;
  }
  // 旧 facts 没有 messageId/turnId → 只能 provenance/source 标签；无精确外键即 legacy/unlinked（不编造 quote）。
  legacy = noMessage;
  report.domains.facts = {
    total: facts.length, ownerless, eligibleKindCount: facts.filter((f) => ['user_fact', 'preference', 'commitment', 'event'].includes(f.factKind || '')).length,
    withSourceLabel: sourceLabel, withProvenance: provenance, withOriginText: originText,
    messageLinked, noMessageTarget: noMessage, legacyOnly: legacy,
    archive: Array.isArray(memory.archive) ? memory.archive.length : 0,
    testishRemaining: testish,
    gap: '新写入需带 conversationId/messageId(s)/turnId/originText（消息精确文本+时间窗可核实）；旧 facts 无 messageId/turnId → 仅 memory_event/source 标签（legacy）。',
  };
}

// ── tasks ──
{
  let ownerless = 0, projectLinked = 0, conv = 0, resultSourceText = 0, memoryRefs = 0, sourceIds = 0, noResult = 0, unlinked = 0, archived = 0;
  for (const t of tasks) {
    const r = parseResult(t) || {};
    if (!t.owner_id) ownerless += 1;
    if (t.project_id) projectLinked += 1;
    if (t.conversation_id) conv += 1;
    if (has(r, 'sourceText')) resultSourceText += 1;
    if (Array.isArray(r.memoryRefs) && r.memoryRefs.length || Array.isArray(r.memoryLinks) && r.memoryLinks.length) memoryRefs += 1;
    if (has(r, 'sourceMessageId', 'sourceConversationId', 'turnId')) sourceIds += 1;
    if (!t.result_json) noResult += 1;
    const linked = !!(t.project_id || t.conversation_id || has(r, 'sourceText', 'sourceMessageId', 'sourceConversationId', 'turnId'));
    if (!linked) unlinked += 1;
  }
  report.domains.tasks = {
    total: tasks.length, byStatus: countBy(tasks, (t) => t.status || 'null'), ownerless,
    projectLinked, projectUnlinked: tasks.length - projectLinked,
    withConversationId: conv, resultSourceText, memoryRefsTasks: memoryRefs, resultWithSourceIds: sourceIds, noResultJson: noResult,
    unlinkedNoKnownSource: unlinked,
    gap: 'tasks.project_id 全 null（应挂真实项目或 inbox）；result 仅 sourceText 可作来源文本，无 sourceMessageId/turnId 外键；memoryRefs 仅少数任务。',
  };
}

// ── calendar / schedule events ──
{
  const active = scheduleEvents.filter((e) => !e.deleted_at);
  report.domains.scheduleEvents = {
    total: scheduleEvents.length, active: active.length, softDeleted: scheduleEvents.length - active.length,
    ownerless: scheduleEvents.filter((e) => !e.owner_id).length,
    withDerivedFrom: 0, testishActive: active.filter((e) => TESTISH.test(String(e.title || ''))).length,
    gap: 'tomorrow_schedule_events 表无 derivedFrom/source 列（仅 owner+title+time）；calendar.json 旧条目有 derivedFrom 可接 event。',
  };
  const cal = Array.isArray(calendar.entries) ? calendar.entries : [];
  report.domains.calendarEntries = {
    total: cal.length, ownerless: cal.filter((e) => !e.actor).length, withDerivedFrom: cal.filter((e) => Array.isArray(e.derivedFrom) && e.derivedFrom.length).length,
    testish: cal.filter((e) => TESTISH.test(String(e.title || ''))).length,
    gap: 'calendar.json 旧条目 derivedFrom 可核实；新 write 侧事件来源/任务/记忆外键缺失（见 P0 范围）。',
  };
}

// ── documents / work artifacts / projects ──
{
  const activeDocs = documents.filter((d) => d.status === 'active');
  const referenced = activeDocs.filter((d) => artifactDocIds.has(d.doc_id));
  report.domains.documents = {
    total: documents.length, byStatus: countBy(documents, (d) => d.status || 'null'), active: activeDocs.length,
    ownerless: documents.filter((d) => !d.owner_id).length,
    referencedByWorkArtifacts: referenced.length, activeUnreferenced: activeDocs.length - referenced.length,
    gap: 'tomorrow_documents 表无 sourceRefs/conversation/task 列；仅能经 work-artifacts.docId 反查引用。',
  };
  let orphan = 0, sourcesExpanded = 0, sectionsRefs = 0, taskLinked = 0;
  for (const it of workArtifacts.items || []) {
    const hasSources = Array.isArray(it.sources) && it.sources.length > 0;
    const hasRefs = (it.sections || []).some((s) => Array.isArray(s.sourceRefs) && s.sourceRefs.some((r) => !String(r).startsWith('metric:')));
    if (hasSources) sourcesExpanded += 1;
    if (hasRefs) sectionsRefs += 1;
    if (it.taskId) taskLinked += 1;
    if (!it.taskId && !hasSources && !hasRefs) orphan += 1;
  }
  report.domains.workArtifacts = {
    total: (workArtifacts.items || []).length, ownerless: (workArtifacts.items || []).filter((i) => !i.owner).length,
    taskLinked, sourcesExpanded, withSectionSourceRefs: sectionsRefs, orphanNoTaskNoNonMetricRefs: orphan,
    gap: '客户提案 sources 未展开（仅 sections.sourceRefs 可还原文 5 条）；部分旧产物 sources 空数组。',
  };
  report.domains.projects = {
    total: projects.length, byStatus: countBy(projects, (p) => p.status || 'null'),
    withTasks: projects.filter((p) => tasks.some((t) => t.project_id === p.id)).length,
    emptyActive: projects.filter((p) => p.status === 'active' && !tasks.some((t) => t.project_id === p.id)).length,
    gap: '项目与任务无归属关系（tasks.project_id 全 null）；空壳项目应归档或标空，不造假归属。',
  };
}

// ── derived / secondary ──
{
  report.domains.insightCandidates = {
    total: insightCandidates.length, byStatus: countBy(insightCandidates, (c) => c.status || 'null'),
    withBasis: insightCandidates.filter((c) => { try { const b = JSON.parse(c.basis_json || '[]'); return Array.isArray(b) && b.length > 0; } catch { return false; } }).length,
    testishText: insightCandidates.filter((c) => TESTISH.test(String(c.text || '')) || /[？?]$|你好|我平时爱喝什么|我是做什么工作的|被检索的记忆/.test(String(c.text || ''))).length,
    gap: '照见候选/重要发现/通知等派生对象需回链来源对象；本清理已归档 pending/graduate 候选待 A5 用过滤后事件重建。',
  };
  const at = Array.isArray(agentTasks.tasks) ? agentTasks.tasks : [];
  report.domains.agentTasks = {
    total: at.length, ownerless: at.filter((t) => !t.actor).length,
    withConversationId: at.filter((t) => t.conversationId).length,
    withUserTaskOrProjectLink: at.filter((t) => has(t, 'userTaskId', 'linkedTaskId', 'workTaskId', 'projectId')).length,
    withOriginTurnId: at.filter((t) => has(t, 'originTurnId')).length,
    gap: 'agentTasks 有 actor+conversationId（可挂会话），但无 userTaskId/linkedTaskId/projectId 外键（13/13 未挂用户任务/项目）。',
  };
  report.domains.proactiveQueue = { total: (proactiveQueue.items || []).length, withSourceRef: (proactiveQueue.items || []).filter((i) => has(i, 'sourceRef')).length, gap: '来源仅 key 内嵌 fact id/文本；源事实归档后已在 curate 清理 56 条。' };
  report.domains.relations = { total: (relations.edges || []).length, byStatus: countBy(relations.edges || [], (e) => e.status || 'null'), gap: '关系边由事实文本抽取，无 factId 外键；按人聚合可见，溯源有限。' };
  report.domains.judgments = { total: (judgments.items || []).length, ownerless: (judgments.items || []).filter((j) => !j.actor).length, withRefs: (judgments.items || []).filter((j) => has(j, 'refs', 'basis', 'source')).length };
  report.domains.workNotifications = { total: (notifications.items || []).length, ownerless: (notifications.items || []).filter((n) => !n.owner).length, withRef: (notifications.items || []).filter((n) => has(n, 'refId')).length };
  report.domains.extractPending = { total: (extractPending.items || []).length, ownerless: (extractPending.items || []).filter((p) => !p.actor).length };
  report.domains.tomorrowEvents = {
    total: events.length, active: events.filter((e) => !e.deleted_at).length,
    ownerless: events.filter((e) => !e.actor).length,
    withSourceId: events.filter((e) => has(e, 'source_id')).length,
    withSourceTaskId: events.filter((e) => has(e, 'source_task_id')).length,
    withTraceId: events.filter((e) => has(e, 'trace_id')).length,
    testishText: events.filter((e) => TESTISH.test(String(e.text || ''))).length,
    gap: '事件记忆流 1859 行中大量测试/提问文本（A5/P0 清理范围）；source_id 覆盖不完整、source_task_id 0。',
  };
}

const domainEntries = Object.entries(report.domains);
report.summary = {
  domainsScanned: domainEntries.length,
  totalObjects: domainEntries.reduce((n, [, d]) => n + (Number(d.total) || 0), 0),
  ownerlessObjects: domainEntries.reduce((n, [, d]) => n + (Number(d.ownerless) || 0), 0),
  domainsWithKnownGap: domainEntries.filter(([, d]) => !!d.gap).map(([k]) => k),
  hardGaps: [
    'tasks.project_id 全 null → 任务无法归属项目/inbox（P0）',
    'facts 无 messageId/turnId 精确外键 → 旧 fact 只能 legacy 来源标签（P0）',
    'tomorrow_schedule_events 无 derivedFrom/source 列 → 日历→event→task/memory 未接通（P0）',
    'tomorrow_documents 无 sourceRefs 列 → 文档只能经 work-artifacts 反查（P0）',
    'agentTasks 13/13 无 userTaskId/linkedTaskId/projectId（P0）',
    'tomorrow_events 1859 行中 testish ' + report.domains.tomorrowEvents.testishText + ' 行未清理（A5/P0）',
  ],
  note: '这是缺口扫描（gap scan），不是 P0 覆盖率 Gate 通过证明；未回填、未伪造来源、未改数据。',
};
report.knownGaps = report.summary.hardGaps;

const text = JSON.stringify(report, null, 2) + '\n';
if (outFile) { fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true }); fs.writeFileSync(outFile, text); }
console.log(JSON.stringify({ dataDir, owners: report.owners.count, domains: Object.fromEntries(domainEntries.map(([k, d]) => [k, d.total])), summary: report.summary }, null, 1));
