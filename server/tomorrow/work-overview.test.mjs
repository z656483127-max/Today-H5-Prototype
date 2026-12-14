// P0 coverage-scan / work-overview 单测（2026-12-14 第七轮）：真实临时 sqlite/json store，不 mock 结果。
// 覆盖：owner 隔离、orphan 计数（owner/source）、legacy/derived/explicit 分型、必达边、crossOwner、无原文泄露。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scanWorkCoverage, getWorkOverview } from './application/workOverview.js';

const DatabaseSync = process.getBuiltinModule('node:sqlite').DatabaseSync;

function makeFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p0-overview-'));
  const db = new DatabaseSync(path.join(dir, 'app.sqlite'));
  db.exec(`
    create table tasks (id text primary key, owner_id text, name text, status text, task_type text, result_json text, event_id text, conversation_id text, project_id text, source_kind text, created_at text, disposition text);
    create table tomorrow_projects (id text primary key, owner_id text, name text, status text, created_at text, updated_at text);
    create table tomorrow_documents (doc_id text primary key, owner_id text, title text, format text, status text, created_at text, updated_at text);
    create table tomorrow_schedule_events (id text primary key, owner_id text, title text, start_at text, end_at text, all_day integer, deleted_at text, created_at text, updated_at text);
    create table tomorrow_document_migration (doc_id text, artifact_hash text, owner_key text);
    create table tomorrow_events (event_id text primary key, actor text, source_id text, identity_key text, channel text);
    create table tomorrow_projections (event_id text, target text, target_id text);
    create table events (id text primary key, source text, ts text, payload_json text);
  `);
  const ins = (sql, ...p) => db.prepare(sql).run(...p);
  ins('insert into tasks values (?,?,?,?,?,?,?,?,?,?,?,?)', 't1', 'own-a', '跟王总开会', 'queued', 'plan', JSON.stringify({ title: '跟王总开会', sourceText: '明天下午三点跟王总开会', memoryRefs: [] }), null, null, null, null, '2026-12-14T01:00:02.000Z', null);
  ins('insert into tasks values (?,?,?,?,?,?,?,?,?,?,?,?)', 't2', 'own-a', '没有来源的旧任务', 'succeeded', 'plan', null, null, null, null, null, '2026-12-01T00:00:00.000Z', null);
  ins('insert into tasks values (?,?,?,?,?,?,?,?,?,?,?,?)', 't3', null, '无主旧后台任务', 'completed', 'background', null, null, null, null, null, '2026-11-26T00:00:00.000Z', null);
  ins('insert into tomorrow_events values (?,?,?,?,?)', 'evt-a1', 'own-a', 'memory:fact:fact-a1', 'x|memory:fact-a1', 'memory');
  ins('insert into tomorrow_projections values (?,?,?)', 'evt-a1', 'memory', 'fact-a1');
  ins('insert into tomorrow_projects values (?,?,?,?,?,?)', 'prj-a1', 'own-a', '空壳验收项目', 'active', '2026-12-12T00:00:00.000Z', '2026-12-12T00:00:00.000Z');
  ins('insert into tomorrow_documents values (?,?,?,?,?,?,?)', 'doc-a1', 'own-a', '已登记文档', 'docx', 'active', '2026-12-12T00:00:00.000Z', '2026-12-12T00:00:00.000Z');
  ins('insert into tomorrow_documents values (?,?,?,?,?,?,?)', 'doc-a2', 'own-a', '未登记旧文档', 'docx', 'active', '2026-12-12T00:00:00.000Z', '2026-12-12T00:00:00.000Z');
  ins('insert into tomorrow_documents values (?,?,?,?,?,?,?)', 'doc-b1', 'own-b', 'B 的文档', 'docx', 'active', '2026-12-12T00:00:00.000Z', '2026-12-12T00:00:00.000Z');
  ins('insert into tomorrow_schedule_events values (?,?,?,?,?,?,?,?,?)', 'cal-a1', 'own-a', '旧日程无来源', '2026-12-15T02:00:00Z', null, 0, null, '2026-12-14T00:00:00Z', '2026-12-14T00:00:00Z');
  ins('insert into tomorrow_schedule_events values (?,?,?,?,?,?,?,?,?)', 'cal-a-del', 'own-a', '已删日程', '2026-12-15T02:00:00Z', null, 0, '2026-12-14T01:00:00Z', '2026-12-14T00:00:00Z', '2026-12-14T01:00:00Z');
  ins('insert into events values (?,?,?,?)', 'evt-old-1', 'task', '2026-11-26T00:00:00Z', '{}');
  db.close();

  const w = (name, obj) => fs.writeFileSync(path.join(dir, name), JSON.stringify(obj), 'utf8');
  w('messages.json', { version: 1, conversations: [
    { actor: 'own-a', conversationId: 'main', items: [{ id: 'm1', role: 'user', text: '明天下午三点跟王总开会', ts: '2026-12-14T01:00:00.000Z' }] },
    { actor: 'own-b', conversationId: 'main', items: [{ id: 'mb1', role: 'user', text: 'B 的私密消息内容', ts: '2026-12-14T01:00:00.000Z' }] },
  ] });
  w('memory.json', { version: 1, facts: [
    { factId: 'fact-a1', actor: 'own-a', text: 'FACTSECRET-A1 用户与王总有会议安排', provenance: 'user_statement', source: '对话抽取 · 你确认的', subject: 'self', createdAt: '2026-12-14T00:00:00Z' },
    { factId: 'fact-a2', actor: 'own-a', text: 'FACTSECRET-A2 旧事实只有来源标签', provenance: 'user_statement', source: '内测对话 · 用户说', subject: 'self', createdAt: '2026-12-01T00:00:00Z' },
    { factId: 'fact-b1', actor: 'own-b', text: 'FACTSECRET-B1 B 的私密事实', provenance: 'user_statement', createdAt: '2026-12-14T00:00:00Z' },
  ] });
  w('work-artifacts.json', { version: 1, items: [
    { owner: 'own-a', hash: 'hash-a1', kind: 'document', title: 'A 的已展开产物', taskId: 't1', projectId: null, conversationId: null, docId: 'doc-a1', sourcesCount: 2, sources: [{ type: 'memory', id: 'fact-a1' }, { type: 'task', id: 't1' }], sections: [{ sourceRefs: ['fact-a1', 't1'] }] },
    { owner: 'own-a', hash: 'hash-a2', kind: 'document', title: 'A 的跨 owner 引用产物', taskId: null, projectId: null, conversationId: null, sourcesCount: 1, sources: [{ type: 'memory', id: 'fact-b1' }], sections: [] },
    { owner: 'own-a', hash: 'hash-a3', kind: 'visual', title: 'A 的无来源产物', taskId: null, projectId: null, conversationId: null, sourcesCount: 0, sources: [], sections: [{ sourceRefs: ['metric:work'] }] },
    { owner: 'own-b', hash: 'hash-b1', kind: 'document', title: 'B 的产物', taskId: null, projectId: null, conversationId: 'main', sourcesCount: 0, sources: [], sections: [] },
  ] });
  w('calendar.json', { version: 1, entries: [
    { id: 'cal-a-derived', actor: 'own-a', title: '来自事件的日历', derivedFrom: ['evt-a1'] },
    { id: 'cal-a-none', actor: 'own-a', title: '无来源日历', derivedFrom: [] },
    { id: 'cal-b1', actor: 'own-b', title: 'B 的日历', derivedFrom: [] },
  ] });
  w('routines.json', { version: 1, routines: [{ id: 'routine-a1', ownerId: 'own-a', title: '旧例程无来源', action: { type: 'task' }, enabled: true, createdAt: '2026-12-14T00:00:00Z' }] });
  w('agent-tasks.json', { version: 1, tasks: [
    { taskId: 'at-a1', actor: 'own-a', name: '后台任务有会话', conversationId: 'main', status: 'succeeded' },
    { taskId: 'at-a2', actor: 'own-a', name: '后台任务会话缺失', conversationId: 'nope', status: 'succeeded' },
    { taskId: 'at-b1', actor: 'own-b', name: 'B 的后台任务', conversationId: 'main', status: 'succeeded' },
  ] });
  w('work-notifications.json', { version: 1, items: [
    { id: 'ntf-a1', owner: 'own-a', kind: 'reminder', refId: 'cal-a1', title: '引用存在日程' },
    { id: 'ntf-a2', owner: 'own-a', kind: 'routine', refId: 'routine-missing-1', title: '引用悬空例程' },
    { id: 'ntf-b1', owner: 'own-b', kind: 'reminder', refId: 'cal-b1', title: 'B 的通知' },
  ] });
  w('judgments.json', { version: 1, items: [] });
  w('relations.json', { version: 1, edges: [] });
  w('work-followups.json', { version: 1, items: {} });
  return dir;
}

test('scanWorkCoverage: owner 过滤 + orphan/basis/边/crossOwner 真实计数', () => {
  const dir = makeFixture();
  try {
    const a = scanWorkCoverage({ dataDir: dir, owner: 'own-a' });
    assert.equal(a.domains.tasks.total, 2);
    assert.equal(a.domains.tasks.ownerOk, 2);
    assert.equal(a.domains.tasks.sourceOrphan, 1);
    assert.equal(a.domains.tasks.basis.derived, 1);
    assert.equal(a.domains.tasks.orphan, 1);
    assert.equal(a.domains.facts.total, 2);
    assert.equal(a.domains.facts.basis.derived, 1, 'fact-a1 有 memory_event 投影 → derived');
    assert.equal(a.domains.facts.basis.legacy, 1, 'fact-a2 只有 provenance/source 标签 → legacy');
    assert.equal(a.domains.facts.orphan, 0);
    assert.equal(a.domains.facts.withWorkRefs, 0);
    assert.equal(a.domains.artifacts.total, 3);
    assert.equal(a.domains.artifacts.sourceOrphan, 1, 'hash-a3 只有 metric 伪引用 → none');
    assert.equal(a.domains.artifacts.sourcesExpanded, 2);
    assert.equal(a.domains.artifacts.taskLinked, 1);
    assert.equal(a.domains.calendar.total, 2);
    assert.equal(a.domains.calendar.derivedFromCovered, 1);
    assert.equal(a.domains.scheduleEvents.total, 1, '软删日程不计 live 对象');
    assert.equal(a.domains.scheduleEvents.deletedExcluded, 1);
    assert.equal(a.domains.scheduleEvents.sourceOrphan, 1);
    assert.equal(a.domains.routines.total, 1);
    assert.equal(a.domains.routines.sourceOrphan, 1);
    assert.equal(a.domains.projects.emptyShells, 1);
    assert.equal(a.domains.projects.orphan, 1);
    assert.equal(a.domains.agentTasks.total, 2);
    assert.equal(a.domains.agentTasks.conversationCovered, 1);
    assert.equal(a.domains.agentTasks.sourceOrphan, 1);
    assert.equal(a.domains.notifications.total, 2);
    assert.equal(a.domains.notifications.refResolved, 1);
    assert.equal(a.domains.documents.total, 2);
    assert.equal(a.domains.documents.registered, 1);
    assert.equal(a.domains.documents.sourceOrphan, 1);
    // 跨 owner：A 的 hash-a2 引用了 B 的 fact-b1
    assert.equal(a.crossOwner.count, 1);
    assert.equal(a.crossOwner.samples[0].id, 'hash-a2');
    // 必达汇总：A 的 requiredNodes=2+2+3+2+1+1+1+2+2+2=18；sourceOrphan=1+0+1+1+1+1+1+1+1+1=9
    assert.equal(a.coverage.requiredNodes, 18);
    assert.equal(a.coverage.ownerOrphan, 0);
    assert.equal(a.coverage.sourceOrphan, 9);
    assert.equal(a.coverage.orphan, 9);
    assert.equal(a.gate.pass, false);
    assert.ok(a.gate.failing.includes('sourceOrphan==0'));
    assert.ok(a.gate.failing.includes('crossOwner==0'));
    // 全量（无 owner）包含无主旧任务 → ownerOrphan=1
    const all = scanWorkCoverage({ dataDir: dir });
    assert.equal(all.domains.tasks.total, 3);
    assert.equal(all.domains.tasks.ownerOrphan, 1);
    assert.equal(all.domains.tasks.sourceOrphan, 1);
    // B 只看到自己的对象
    const b = scanWorkCoverage({ dataDir: dir, owner: 'own-b' });
    assert.equal(b.domains.tasks.total, 0);
    assert.equal(b.domains.facts.total, 1);
    assert.equal(b.domains.artifacts.total, 1);
    assert.equal(b.domains.documents.total, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('getWorkOverview: owner 隔离、只读、不泄露原文与其它 owner 数据', () => {
  const dir = makeFixture();
  try {
    const a = getWorkOverview('own-a', { dataDir: dir });
    assert.equal(a.status, 200);
    const body = a.body;
    assert.equal(body.object, 'work.overview');
    assert.equal(body.owner, 'own-a');
    assert.equal(body.readOnly, true);
    assert.equal(body.coverage.requiredNodes, 18);
    assert.equal(body.gate.pass, false);
    // 不返回 fact 原文/消息原文
    const text = JSON.stringify(body);
    assert.ok(!text.includes('FACTSECRET'), '不得泄露 fact 原文');
    assert.ok(!text.includes('明天下午三点跟王总开会'), '不得泄露消息原文');
    // owner 隔离：节点里没有 B 的 id
    const nodeText = JSON.stringify(body.nodes);
    for (const forbidden of ['fact-b1', 'hash-b1', 'at-b1', 'ntf-b1', 'doc-b1', 'cal-b1', 'own-b']) {
      assert.ok(!nodeText.includes(forbidden), 'A 的 overview 不应包含 B 的标识: ' + forbidden);
    }
    assert.ok(body.nodes.tasks.some((x) => x.id === 't1'));
    assert.ok(!body.nodes.tasks.some((x) => x.id === 't3'), '无主任务不归任何 owner');
    // B 看到自己的对象，看不到 A 的
    const b = getWorkOverview('own-b', { dataDir: dir });
    assert.equal(b.status, 200);
    assert.equal(b.body.domains.tasks.total, 0);
    assert.ok(b.body.nodes.artifacts.some((x) => x.id.startsWith('hash-b1')));
    assert.ok(!JSON.stringify(b.body.nodes).includes('hash-a1'));
    // 无数据 owner：空但一致（0 对象、0 orphan、无失败边）
    const none = getWorkOverview('own-none', { dataDir: dir });
    assert.equal(none.status, 200);
    assert.equal(none.body.coverage.requiredNodes, 0);
    assert.equal(none.body.coverage.orphan, 0);
    assert.equal(none.body.gate.pass, true);
    // 未认证
    assert.equal(getWorkOverview(null, { dataDir: dir }).status, 401);
    // 只读：扫描/overview 不修改目录文件内容（app.sqlite 字节不变）
    const before = fs.readFileSync(path.join(dir, 'app.sqlite'));
    scanWorkCoverage({ dataDir: dir, owner: 'own-a' });
    getWorkOverview('own-a', { dataDir: dir });
    assert.deepEqual(fs.readFileSync(path.join(dir, 'app.sqlite')), before);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
