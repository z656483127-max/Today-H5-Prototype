// A2 · curate-baseline 测试（2026-12-14）：dry-run 只读 → apply（自动备份+校验）→ undo/还原备份可恢复；
// 分型归档、demo 链强制保留、tasks 测试归档、同题重复/冲突只报告、日历/文档/项目/产物/派生缓存清理。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'today-align', 'curate-baseline.mjs');
const NOW = '2026-12-14T20:30:00Z';
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 120000 });

function buildFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'curate-fixture-'));
  const at = '2026-12-01T00:00:00.000Z';
  const mkFact = (factId, text, extra = {}) => ({ factId, actor: 'own-a', text, scope: 'global', theme: null, taskId: null, source: 'x', provenance: 'user_statement', subject: 'self', certainty: 'stated', type: 'fact', expiresAt: null, version: 1, createdAt: at, updatedAt: at, ...extra });
  const facts = [
    mkFact('fact-keep-1', '我养了一只叫豆丁的橘猫，三岁了'),
    mkFact('fact-keep-2', '我喜欢喝美式不加糖'),
    mkFact('fact-meta-1', 'GA26测试员'),
    mkFact('fact-meta-2', '验收任务a5be3a开会'),
    mkFact('fact-sys-1', '我替你办成了：生成了文件《客户提案.docx》', { provenance: 'agent_accomplishment', certainty: 'confirmed', subject: 'agent' }),
    mkFact('fact-junk-1', '别推荐了'),
    mkFact('fact-brief-1', '我答应过：以后不主动给你推餐厅了'),
  ];
  const histories = facts.map((f) => ({ actor: f.actor, factId: f.factId, complete: true, versions: [{ version: 1, text: f.text, changedAt: at, op: 'create' }] }));
  fs.writeFileSync(path.join(dir, 'memory.json'), JSON.stringify({ version: 1, facts, histories, nightlyRuns: [], profiles: [{ actor: 'own-a', profileId: 'memory-summary', kind: 'memorySummary', schemaVersion: 'store-profile/1', version: 2, updatedAt: at, expiresAt: null, text: '旧画像：你是 GA26 测试员', generatedFrom: { sourceIds: ['fact-keep-1', 'fact-meta-1'], fingerprints: ['x', 'y'] } }], erasures: [], archive: [] }));
  fs.writeFileSync(path.join(dir, 'work-artifacts.json'), JSON.stringify({ version: 1, items: [
    { owner: 'own-a', hash: 'h1', kind: 'document', template: 'weekly', title: '带豆包去洗澡 · 周报', taskId: 'task-mxni1e6k-bjt1', docId: 'doc-weekly', sourcesCount: 2, sources: [{ type: 'task', id: 'task-mxni1e6k-bjt1' }, { type: 'memory', id: 'fact-keep-1' }], sections: [{ id: 'done', sourceRefs: ['task-mxni1e6k-bjt1'] }], createdAt: at },
    { owner: 'own-a', hash: 'h2', kind: 'document', template: 'proposal', title: '客户提案', taskId: null, docId: 'doc-proposal', sourcesCount: 5, sources: [], sections: [{ id: 'background', sourceRefs: ['fact-keep-1', 'task-mxfoyyfp-4hki'] }], createdAt: at },
    { owner: 'own-a', hash: 'h3', kind: 'visual', template: 'timeline', title: '今天的安排', taskId: null, sourcesCount: 1, sources: [{ type: 'memory', id: 'fact-keep-1' }], sections: [], createdAt: at },
    { owner: 'own-a', hash: 'h4', kind: 'visual', template: 'project-status', title: '把下周三评审', taskId: null, sourcesCount: 21, sources: [], sections: [{ id: 'kpi', sourceRefs: ['metric:work'] }], createdAt: at },
  ] }));
  fs.writeFileSync(path.join(dir, 'calendar.json'), JSON.stringify({ version: 1, entries: [
    { id: 'cal-keep', actor: 'own-a', title: '跟王总开会；提前10分钟准备材料', startAt: at },
    { id: 'cal-test', actor: 'own-a', title: '验收用日程·可删除', startAt: at },
  ] }));
  fs.writeFileSync(path.join(dir, 'proactive-queue.json'), JSON.stringify({ version: 1, items: [
    { id: 'pq-sys', key: 'proactive|nudge|fact-sys-1|1', actor: 'own-a', kind: 'nudge', text: '你刚记下一条重要发现（fact-sys-1）：我替你办成了：生成了文件《客户提案.docx》，要不要展开看看？', read: false },
    { id: 'pq-keep', key: 'proactive|nudge|fact-keep-2|2', actor: 'own-a', kind: 'nudge', text: '你刚记下一条重要发现（fact-keep-2）：我喜欢喝美式不加糖，要不要展开看看？', read: false },
  ] }));
  fs.writeFileSync(path.join(dir, 'brief-schedule.json'), JSON.stringify({ version: 1, lastRunDay: {}, jobs: [] }));
  const db = new DatabaseSync(path.join(dir, 'app.sqlite'));
  db.exec(`CREATE TABLE tasks (id TEXT PRIMARY KEY, owner_id TEXT, conversation_id TEXT, name TEXT, status TEXT, disposition TEXT, due_at INTEGER, created_at TEXT, task_type TEXT, project_id TEXT, board_status TEXT, updated_at TEXT)`);
  db.exec(`CREATE TABLE tomorrow_schedule_events (id TEXT PRIMARY KEY, owner_id TEXT, title TEXT, start_at TEXT, deleted_at TEXT, updated_at TEXT)`);
  db.exec(`CREATE TABLE tomorrow_documents (doc_id TEXT PRIMARY KEY, owner_id TEXT, title TEXT, status TEXT, updated_at TEXT)`);
  db.exec(`CREATE TABLE tomorrow_projects (id TEXT PRIMARY KEY, owner_id TEXT, name TEXT, status TEXT, updated_at TEXT)`);
  db.exec(`CREATE TABLE insight_candidates (candidate_id TEXT PRIMARY KEY, actor TEXT, kind TEXT, category TEXT, text TEXT, basis_json TEXT, status TEXT, created_at TEXT, decided_at TEXT)`);
  const ti = db.prepare('INSERT INTO tasks(id,owner_id,conversation_id,name,status,disposition,due_at,created_at,task_type,project_id,board_status,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
  ti.run('task-mxni1e6k-bjt1', 'own-a', 'r4-tasklink-20261215', '带豆包去洗澡', 'succeeded', null, 1797645600000, '2026-12-14T16:40:47.372Z', 'plan', null, 'todo', null);
  ti.run('task-mxfoyyfp-4hki', 'own-a', null, '跟客户吃饭', 'succeeded', 'done', 1796803200000, '2026-12-09T00:00:00.000Z', 'plan', null, 'todo', null);
  ti.run('plan-88915812d3b2bee5', 'own-a', null, '给客户回电话', 'succeeded', 'pending', 1796803200000, '2026-12-07T00:00:00.000Z', 'plan', null, 'todo', null);
  ti.run('task-test-1', 'own-a', null, '验收任务a5be3a（开会）', 'queued', null, 1796540400000, '2026-12-05T00:00:00.000Z', 'plan', null, 'todo', null);
  ti.run('task-test-2', 'own-a', null, '回归测试·交材料', 'queued', null, null, '2026-12-04T00:00:00.000Z', 'plan', null, 'todo', null);
  ti.run('task-dup-1', 'own-a', null, '交季度报告', 'succeeded', null, 1797782340000, '2026-12-11T00:00:00.000Z', 'plan', null, 'todo', null);
  ti.run('task-dup-2', 'own-a', null, '交季度报告', 'succeeded', null, 1797415200000, '2026-12-12T00:00:00.000Z', 'plan', null, 'todo', null);
  ti.run('task-overdue', 'own-a', null, '盘点库存', 'queued', null, null, '2026-11-01T00:00:00.000Z', 'plan', null, 'todo', null);
  db.prepare('INSERT INTO tomorrow_schedule_events(id,owner_id,title,start_at,deleted_at,updated_at) VALUES (?,?,?,?,?,?)').run('cal-test-1', 'own-a', '验收日程1797108966', '2026-12-13T10:00:00.000Z', null, null);
  db.prepare('INSERT INTO tomorrow_schedule_events(id,owner_id,title,start_at,deleted_at,updated_at) VALUES (?,?,?,?,?,?)').run('cal-keep-1', 'own-a', '上课', '2026-12-15T01:00:00.000Z', null, null);
  db.prepare('INSERT INTO tomorrow_documents(doc_id,owner_id,title,status,updated_at) VALUES (?,?,?,?,?)').run('doc-test', 'own-a', '冒烟测试文档 13 18 21', 'active', null);
  db.prepare('INSERT INTO tomorrow_documents(doc_id,owner_id,title,status,updated_at) VALUES (?,?,?,?,?)').run('doc-proposal', 'own-a', '客户提案', 'active', null);
  db.prepare('INSERT INTO tomorrow_projects(id,owner_id,name,status,updated_at) VALUES (?,?,?,?,?)').run('prj-test', 'own-a', '验收项目1797108966', 'active', null);
  const ci = db.prepare('INSERT INTO insight_candidates(candidate_id,actor,kind,category,text,basis_json,status,created_at,decided_at) VALUES (?,?,?,?,?,?,?,?,?)');
  ci.run('cand-pending', 'own-a', 'repeat', 'understand', '你最近反复提到「GA26测试员」', '["evt-1"]', 'pending', at, null);
  ci.run('cand-deny', 'own-a', 'repeat', 'understand', '你最近反复提到「还有别的吗」', '["evt-2"]', 'deny', at, at);
  db.close();
  return dir;
}

function snapshot(dir) {
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'memory.json'), 'utf8'));
  const db = new DatabaseSync(path.join(dir, 'app.sqlite'), { readOnly: true });
  const out = {
    facts: m.facts.map((f) => f.factId).sort(), archive: (m.archive || []).length, profiles: m.profiles.map((p) => p.profileId + ':' + p.version).sort(),
    tasks: db.prepare('select id from tasks order by id').all().map((r) => r.id),
    docs: db.prepare('select doc_id,status from tomorrow_documents order by doc_id').all(),
    events: db.prepare('select id,deleted_at from tomorrow_schedule_events order by id').all(),
    projects: db.prepare('select id,status from tomorrow_projects order by id').all(),
    candidates: db.prepare('select candidate_id,status from insight_candidates order by candidate_id').all(),
    artifacts: JSON.parse(fs.readFileSync(path.join(dir, 'work-artifacts.json'), 'utf8')).items.map((i) => i.title).sort(),
    calendar: JSON.parse(fs.readFileSync(path.join(dir, 'calendar.json'), 'utf8')).entries.map((e) => e.id).sort(),
    proactive: JSON.parse(fs.readFileSync(path.join(dir, 'proactive-queue.json'), 'utf8')).items.map((i) => i.id).sort(),
  };
  db.close();
  return out;
}

test('curate-baseline：dry-run 只读 → apply（备份+校验）→ undo / restore-backup 可恢复', () => {
  const dir = buildFixture();
  // out/backup 放在 data 目录外（备份禁止嵌套在 data 内，防止递归复制自己）
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'curate-out-'));
  const out = path.join(scratch, 'out');
  const backup = path.join(scratch, 'backup');
  try {
    const before = snapshot(dir);
    const hashBefore = { memory: sha(path.join(dir, 'memory.json')), db: sha(path.join(dir, 'app.sqlite')), artifacts: sha(path.join(dir, 'work-artifacts.json')) };

    // 1) dry-run：不写 data、输出报告
    const dry = run(['--data', dir, '--out', path.join(out, 'dry'), '--now', NOW]);
    assert.equal(dry.status, 0, dry.stderr + '\n' + dry.stdout);
    const dryReport = JSON.parse(fs.readFileSync(path.join(out, 'dry', 'curate-report.json'), 'utf8'));
    assert.equal(dryReport.mode, 'dry-run');
    assert.equal(dryReport.applied, false);
    assert.equal(dryReport.dataUnchanged, true);
    assert.equal(sha(path.join(dir, 'memory.json')), hashBefore.memory, 'dry-run 不得改 memory.json');
    assert.equal(sha(path.join(dir, 'app.sqlite')), hashBefore.db, 'dry-run 不得改 app.sqlite');
    assert.equal(sha(path.join(dir, 'work-artifacts.json')), hashBefore.artifacts);
    assert.equal(dryReport.counts.facts.archive, 4, 'meta×2 + system×1 + junk×1');
    assert.equal(dryReport.counts.tasks.archive, 2, '两条测试任务');
    assert.equal(dryReport.counts.artifacts.archive, 2, '今天的安排 + 孤儿 visual');
    assert.equal(dryReport.plan.artifacts.keep.length, 2, '周报 + 客户提案强制保留');
    assert.ok(dryReport.plan.tasks.keep.some((t) => t.id === 'task-mxni1e6k-bjt1' && t.protected), 'demo 任务强制保留');
    assert.ok(dryReport.plan.tasks.keep.some((t) => t.id === 'task-mxfoyyfp-4hki' && t.protected), '客户提案引用任务强制保留');
    assert.ok(dryReport.plan.tasks.needsReview.some((t) => t.type === 'duplicate_group' && t.conflict && t.name === '交季度报告'), '同题冲突只报告');
    assert.ok(dryReport.plan.tasks.needsReview.some((t) => t.taskId === 'task-overdue' && /^long_overdue|open_without_due/.test(t.reason)), '长期逾期只报告');

    // 2) apply：自动备份 + 校验 + 归档 + 派生清理
    const ap = run(['--data', dir, '--out', path.join(out, 'apply'), '--apply', '--backup', backup, '--now', NOW, '--no-rebuild-brief']);
    assert.equal(ap.status, 0, ap.stderr + '\n' + ap.stdout);
    const rep = JSON.parse(fs.readFileSync(path.join(out, 'apply', 'curate-report.json'), 'utf8'));
    assert.equal(rep.mode, 'apply');
    assert.equal(rep.verification.ok, true, JSON.stringify(rep.verification));
    assert.ok(fs.existsSync(path.join(backup, 'curate-backup-manifest.json')), '有备份 manifest');
    assert.ok(fs.existsSync(path.join(out, 'apply', 'curate-undo.json')), '有 undo 日志');
    const afterApply = snapshot(dir);
    assert.deepEqual(afterApply.facts, ['fact-brief-1', 'fact-keep-1', 'fact-keep-2']);
    assert.equal(afterApply.archive, 4);
    assert.equal(afterApply.tasks.includes('task-test-1'), false);
    assert.equal(afterApply.tasks.includes('task-test-2'), false);
    assert.ok(afterApply.tasks.includes('task-mxni1e6k-bjt1') && afterApply.tasks.includes('task-mxfoyyfp-4hki') && afterApply.tasks.includes('plan-88915812d3b2bee5'));
    assert.ok(afterApply.tasks.includes('task-dup-1') && afterApply.tasks.includes('task-dup-2') && afterApply.tasks.includes('task-overdue'), '重复/逾期只报告不自动处理');
    assert.deepEqual(afterApply.artifacts, ['客户提案', '带豆包去洗澡 · 周报'].sort());
    assert.deepEqual(afterApply.calendar, ['cal-keep']);
    assert.deepEqual(afterApply.proactive, ['pq-keep']);
    assert.equal(afterApply.docs.find((d) => d.doc_id === 'doc-test').status, 'archived');
    assert.equal(afterApply.projects[0].status, 'archived');
    assert.deepEqual(afterApply.candidates.map((c) => c.candidate_id), ['cand-deny']);
    const db = new DatabaseSync(path.join(dir, 'app.sqlite'), { readOnly: true });
    assert.equal(db.prepare("select count(*) c from curate_archive where domain='task'").get().c, 2);
    assert.equal(db.prepare("select count(*) c from curate_archive where domain='insight_candidate'").get().c, 1);
    db.close();
    const mem = JSON.parse(fs.readFileSync(path.join(dir, 'memory.json'), 'utf8'));
    assert.equal(mem.archive.length, 4);
    for (const row of mem.archive) { assert.ok(row.reason && row.text && row.archivedAt && row.archivedBy === 'curate-baseline'); assert.equal(row.factKind === 'meta_test' || row.factKind === 'system_outcome' || row.factKind === 'user_fact' || row.factKind === 'preference', true); }
    assert.equal(mem.archive.every((r) => r.factId !== 'fact-keep-1'), true);
    assert.equal(mem.facts.every((f) => f.factKind), true, '保留 fact 落 factKind');
    assert.equal(mem.profiles.some((p) => p.kind === 'memorySummary' && p.profileId === 'memory-summary'), false, '来源含被归档 fact 的旧画像被移除');
    assert.ok(mem.profiles.some((p) => p.kind === 'userFacts' && p.actor === 'own-a'), '规则画像按清理后 facts 重算');
    assert.equal(rep.after.facts.systemOrMeta, 0);
    assert.equal(rep.after.tasks.testLike, 0);

    // 3) undo：恢复到 apply 前（逐项逻辑相等）
    const un = run(['--data', dir, '--out', path.join(out, 'undo'), '--undo', path.join(out, 'apply', 'curate-undo.json'), '--apply', '--now', NOW]);
    assert.equal(un.status, 0, un.stderr + '\n' + un.stdout);
    const afterUndo = snapshot(dir);
    assert.deepEqual(afterUndo, before, 'undo 后应与 apply 前完全一致');
    assert.equal(afterUndo.archive, 0);
    // 4) 再次 apply，然后 restore-backup 恢复
    const ap2 = run(['--data', dir, '--out', path.join(out, 'apply2'), '--apply', '--backup', path.join(scratch, 'backup2'), '--now', NOW, '--no-rebuild-brief']);
    assert.equal(ap2.status, 0, ap2.stderr + '\n' + ap2.stdout);
    assert.notDeepEqual(snapshot(dir), before);
    const rs = run(['--data', dir, '--out', path.join(out, 'restore'), '--restore-backup', backup, '--apply', '--now', NOW]);
    assert.equal(rs.status, 0, rs.stderr + '\n' + rs.stdout);
    assert.deepEqual(snapshot(dir), before, 'restore-backup 后应与备份（apply 前）完全一致');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});
