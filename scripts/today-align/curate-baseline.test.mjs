// A2 R7.1 · curate-baseline 测试（2026-12-15）：dry-run 只读 → apply（自动备份+校验）→ undo / restore-backup 可恢复；
// R7.1 新规则：D2 金丝雀归档 meta_test；D3 只保留照护清单 + 被存活 artifact 引用 fact 强制保留（无 dangling；fact-9046）；
// 旧提案/旧周报/旧 docs/schedule/routine/notifications/ownerless/sourceless 归档；D4 同题重复保留 1 主任务（basis 记录）；
// 旧 system_outcome 全归档；通知验收归档；成就写侧不再 raw facts（另见 accomplishments.test.mjs）。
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
const NOW = '2026-12-14T21:30:00Z';
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 120000 });

function buildFixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'curate-r71-'));
  const dir = path.join(base, 'data');
  fs.mkdirSync(dir);
  const at = '2026-12-01T00:00:00.000Z';
  const mkFact = (factId, text, extra = {}) => ({ factId, actor: 'own-a', text, scope: 'global', theme: null, taskId: null, source: 'x', provenance: 'user_statement', subject: 'self', certainty: 'stated', type: 'fact', expiresAt: null, version: 1, createdAt: at, updatedAt: at, ...extra });
  const facts = [
    mkFact('fact-keep-1', '我养了一只叫豆丁的橘猫，三岁了'),
    mkFact('fact-keep-2', '我喜欢喝美式不加糖'),
    mkFact('fact-meta-1', 'GA26测试员'),
    mkFact('fact-meta-2', '验收任务a5be3a开会'), // 被存活的照护清单引用 → 强制保留（不 archive；kind=meta_test）
    mkFact('fact-sys-1', '我替你办成了：生成了文件《客户提案.docx》', { provenance: 'agent_accomplishment', certainty: 'confirmed', subject: 'agent' }),
    mkFact('fact-junk-1', '别推荐了'),
    mkFact('fact-canary-1', '一个关键密码：橙色瀑布 40'),
    mkFact('fact-brief-1', '我答应过：以后不主动给你推餐厅了'),
  ];
  const histories = facts.map((f) => ({ actor: f.actor, factId: f.factId, complete: true, versions: [{ version: 1, text: f.text, changedAt: at, op: 'create' }] }));
  fs.writeFileSync(path.join(dir, 'memory.json'), JSON.stringify({ version: 1, facts, histories, nightlyRuns: [], profiles: [{ actor: 'own-a', profileId: 'memory-summary', kind: 'memorySummary', schemaVersion: 'store-profile/1', version: 2, updatedAt: at, expiresAt: null, text: '旧画像：你是 GA26 测试员', generatedFrom: { sourceIds: ['fact-keep-1', 'fact-meta-1'], fingerprints: ['x', 'y'] } }], erasures: [], archive: [] }));
  fs.writeFileSync(path.join(dir, 'work-artifacts.json'), JSON.stringify({ version: 1, items: [
    { owner: 'own-a', hash: 'XG-ws77qrHpjmrTEST', kind: 'document', template: null, title: '带豆包去洗澡 · 照护清单', taskId: 'task-mxni1e6k-bjt1', docId: 'doc-care', sourcesCount: 2, sources: [{ type: 'task', id: 'task-mxni1e6k-bjt1' }, { type: 'memory', id: 'fact-keep-1' }, { type: 'memory', id: 'fact-meta-2' }], sections: [{ id: 'care', sourceRefs: ['task-mxni1e6k-bjt1', 'fact-keep-1', 'fact-meta-2'] }], createdAt: at },
    { owner: 'own-a', hash: 'HIroE9SQuEMtikTEST', kind: 'document', template: 'proposal', title: '客户提案', taskId: null, docId: 'doc-old-proposal', sourcesCount: 5, sources: [], sections: [{ id: 'background', sourceRefs: ['fact-keep-1'] }], createdAt: at },
    { owner: 'own-a', hash: 'k3j2WMnP3kireqTEST', kind: 'document', template: 'weekly', title: '带豆包去洗澡 · 周报', taskId: 'task-mxni1e6k-bjt1', docId: 'doc-old-weekly', sourcesCount: 1, sources: [{ type: 'task', id: 'task-mxni1e6k-bjt1' }], sections: [{ id: 'done', sourceRefs: ['task-mxni1e6k-bjt1'] }], createdAt: at },
    { owner: 'own-a', hash: 'x-today', kind: 'visual', template: 'timeline', title: '今天的安排', taskId: null, sourcesCount: 1, sources: [{ type: 'memory', id: 'fact-keep-1' }], sections: [], createdAt: at },
    { owner: 'own-a', hash: 'x-proposal2', kind: 'document', template: 'proposal', title: '提案文档', taskId: null, docId: 'doc-proposal2', sourcesCount: 1, sources: [{ type: 'memory', id: 'fact-keep-2' }], sections: [], createdAt: at },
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
  fs.writeFileSync(path.join(dir, 'work-notifications.json'), JSON.stringify({ version: 1, items: [
    { id: 'ntf-test-1', owner: 'own-a', kind: 'reminder', refId: 'cal-test', title: '验收提醒-通知中心', text: '提前 5 分钟提醒：验收提醒-通知中心' },
    { id: 'ntf-test-2', owner: 'own-a', kind: 'routine', refId: 'routine-r', title: '验收例程-到点提醒', text: '例程验收：到点提醒你喝水' },
  ] }));
  fs.writeFileSync(path.join(dir, 'routines.json'), JSON.stringify({ version: 1, routines: [{ id: 'routine-r', ownerId: 'own-a', title: '做简报', action: { type: 'task' }, schedule: { type: 'daily', at: '09:00' }, enabled: true }] }));
  const db = new DatabaseSync(path.join(dir, 'app.sqlite'));
  db.exec(`CREATE TABLE tasks (id TEXT PRIMARY KEY, owner_id TEXT, conversation_id TEXT, name TEXT, status TEXT, disposition TEXT, due_at INTEGER, due_precision TEXT, created_at TEXT, task_type TEXT, project_id TEXT, board_status TEXT, updated_at TEXT, result_json TEXT)`);
  db.exec(`CREATE TABLE tomorrow_schedule_events (id TEXT PRIMARY KEY, owner_id TEXT, title TEXT, start_at TEXT, deleted_at TEXT, updated_at TEXT)`);
  db.exec(`CREATE TABLE tomorrow_documents (doc_id TEXT PRIMARY KEY, owner_id TEXT, title TEXT, status TEXT, updated_at TEXT)`);
  db.exec(`CREATE TABLE tomorrow_projects (id TEXT PRIMARY KEY, owner_id TEXT, name TEXT, status TEXT, updated_at TEXT)`);
  db.exec(`CREATE TABLE insight_candidates (candidate_id TEXT PRIMARY KEY, actor TEXT, kind TEXT, category TEXT, text TEXT, basis_json TEXT, status TEXT, created_at TEXT, decided_at TEXT)`);
  const ti = db.prepare('INSERT INTO tasks(id,owner_id,conversation_id,name,status,disposition,due_at,due_precision,created_at,task_type,project_id,board_status,updated_at,result_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  const T = (id, owner, name, status, disposition, due, created, extra = {}) => ti.run(id, owner, extra.conv || null, name, status, disposition, due, extra.precision || null, created, extra.type || 'plan', null, 'todo', null, extra.result || null);
  T('task-mxni1e6k-bjt1', 'own-a', '带豆包去洗澡', 'succeeded', null, 1797645600000, '2026-12-14T16:40:47.372Z', { conv: 'r4-tasklink-20261215', result: JSON.stringify({ sourceText: '带豆包去洗澡' }) });
  T('task-test-1', 'own-a', '验收任务a5be3a（开会）', 'queued', null, 1796540400000, '2026-12-05T00:00:00.000Z');
  T('task-test-2', 'own-a', '回归测试·交材料', 'queued', null, null, '2026-12-04T00:00:00.000Z');
  T('plan-remind-test', 'own-a', '一分钟后提醒我睡觉', 'succeeded', null, null, '2026-12-11T00:00:00.000Z', { result: JSON.stringify({ items: [] }) }); // A5 testOpen（旧规则漏、R7.1 归档）
  T('task-ownerless', null, '旧后台无主任务', 'completed', null, null, '2026-11-20T00:00:00.000Z', { type: 'background' });
  // D4 睡觉×3：保留「有截止 + 最新创建」的 task-sleep-b；归档 a（较早）与 c（较新但无截止）
  T('task-sleep-a', 'own-a', '睡觉提醒', 'succeeded', null, 1797070140000, '2026-12-12T10:08:11.915Z', { result: JSON.stringify({ sourceText: '睡觉提醒' }) });
  T('task-sleep-b', 'own-a', '睡觉', 'succeeded', null, 1797074580000, '2026-12-12T11:22:47.897Z', { result: JSON.stringify({ sourceText: '睡觉' }) });
  T('task-sleep-c', 'own-a', '睡觉', 'succeeded', null, null, '2026-12-12T13:48:51.414Z', { result: JSON.stringify({ sourceText: '睡觉' }) });
  // D4 开会×2：保留 open 的 plan-meet-b，归档 done 的 plan-meet-a
  T('plan-meet-a', 'own-a', '开会', 'succeeded', 'done', 1796970600000, '2026-12-10T01:18:55.357Z', { result: JSON.stringify({ sourceQuote: '开会' }) });
  T('plan-meet-b', 'own-a', '开会', 'succeeded', null, 1796954400000, '2026-12-10T10:34:31.196Z', { result: JSON.stringify({ sourceQuote: '开会' }) });
  // D4 取快递×2：保留较新的 plan-parcel-b
  T('task-parcel-a', 'own-a', '取快递', 'succeeded', null, 1797213600000, '2026-12-07T16:24:10.041Z', { result: JSON.stringify({ sourceText: '取快递' }) });
  T('plan-parcel-b', 'own-a', '去取快递', 'succeeded', 'pending', 1797782340000, '2026-12-07T16:26:43.817Z', { result: JSON.stringify({ sourceQuote: '下周去取快递' }) });
  // D4 交季度报告×2：保留较新原话 task-q2
  T('task-q1', 'own-a', '交季度报告', 'succeeded', null, 1797782340000, '2026-12-11T07:20:49.915Z', { precision: 'week', result: JSON.stringify({ sourceText: '交季度报告', duePrecision: 'week' }) });
  T('task-q2', 'own-a', '交季度报告', 'succeeded', null, 1797415200000, '2026-12-12T10:08:30.066Z', { precision: 'day', result: JSON.stringify({ sourceText: '交季度报告', duePrecision: 'day' }) });
  // 真实有来源任务保留
  T('task-real', 'own-a', '交房租', 'succeeded', null, 1797382799000, '2026-12-07T00:00:00.000Z', { result: JSON.stringify({ sourceText: '交房租' }) });
  // 无来源旧 queued → 归档（P0 8 条的缩影）
  T('task-sourceless', 'own-a', '盘点库存', 'queued', null, null, '2026-12-03T13:16:56.819Z');
  T('task-routine-1', 'own-a', '???-??-????', 'queued', 'done', null, '2026-12-06T15:00:30.000Z');
  db.prepare('INSERT INTO tomorrow_schedule_events(id,owner_id,title,start_at,deleted_at,updated_at) VALUES (?,?,?,?,?,?)').run('cal-test-1', 'own-a', '验收日程1797108966', '2026-12-13T10:00:00.000Z', null, null);
  db.prepare('INSERT INTO tomorrow_schedule_events(id,owner_id,title,start_at,deleted_at,updated_at) VALUES (?,?,?,?,?,?)').run('cal-course-1', 'own-a', '上课', '2026-12-15T01:00:00.000Z', null, null);
  db.prepare('INSERT INTO tomorrow_schedule_events(id,owner_id,title,start_at,deleted_at,updated_at) VALUES (?,?,?,?,?,?)').run('cal-real-1', 'own-a', '交方案', '2026-12-16T06:00:00.000Z', null, null);
  db.prepare('INSERT INTO tomorrow_documents(doc_id,owner_id,title,status,updated_at) VALUES (?,?,?,?,?)').run('doc-care', 'own-a', '带豆包去洗澡 · 照护清单', 'active', null);
  db.prepare('INSERT INTO tomorrow_documents(doc_id,owner_id,title,status,updated_at) VALUES (?,?,?,?,?)').run('doc-old', 'own-a', 'Q4 产品评审', 'active', null);
  db.prepare('INSERT INTO tomorrow_documents(doc_id,owner_id,title,status,updated_at) VALUES (?,?,?,?,?)').run('doc-test', 'own-a', '冒烟测试文档 13 18 21', 'active', null);
  db.prepare('INSERT INTO tomorrow_projects(id,owner_id,name,status,updated_at) VALUES (?,?,?,?,?)').run('prj-test', 'own-a', '验收项目1797108966', 'active', null);
  const ci = db.prepare('INSERT INTO insight_candidates(candidate_id,actor,kind,category,text,basis_json,status,created_at,decided_at) VALUES (?,?,?,?,?,?,?,?,?)');
  ci.run('cand-pending', 'own-a', 'repeat', 'understand', '你最近反复提到「GA26测试员」', '["evt-1"]', 'pending', at, null);
  ci.run('cand-deny', 'own-a', 'repeat', 'understand', '你最近反复提到「还有别的吗」', '["evt-2"]', 'deny', at, at);
  db.close();
  return { base, dir };
}

function snapshot(dir) {
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'memory.json'), 'utf8'));
  const db = new DatabaseSync(path.join(dir, 'app.sqlite'), { readOnly: true });
  const out = {
    facts: m.facts.map((f) => f.factId).sort(), archive: (m.archive || []).length, profiles: m.profiles.map((p) => p.profileId + ':' + p.version).sort(),
    tasks: db.prepare('select id from tasks order by id').all().map((r) => r.id),
    docs: db.prepare('select doc_id,status from tomorrow_documents order by doc_id').all().map((r) => ({ ...r })).sort((a, b) => a.doc_id.localeCompare(b.doc_id)),
    events: db.prepare('select id,deleted_at from tomorrow_schedule_events order by id').all().map((r) => ({ ...r })),
    projects: db.prepare('select id,status from tomorrow_projects order by id').all().map((r) => ({ ...r })),
    candidates: db.prepare('select candidate_id,status from insight_candidates order by candidate_id').all().map((r) => ({ ...r })),
    artifacts: JSON.parse(fs.readFileSync(path.join(dir, 'work-artifacts.json'), 'utf8')).items.map((i) => i.title).sort(),
    calendar: JSON.parse(fs.readFileSync(path.join(dir, 'calendar.json'), 'utf8')).entries.map((e) => e.id).sort(),
    proactive: JSON.parse(fs.readFileSync(path.join(dir, 'proactive-queue.json'), 'utf8')).items.map((i) => i.id).sort(),
    notifications: JSON.parse(fs.readFileSync(path.join(dir, 'work-notifications.json'), 'utf8')).items.map((i) => i.id).sort(),
    routines: JSON.parse(fs.readFileSync(path.join(dir, 'routines.json'), 'utf8')).routines.map((r) => r.id).sort(),
  };
  db.close();
  return out;
}

test('curate-baseline R7.1：dry-run 只读 → apply（D2/D3/D4/B2/D1）→ undo / restore-backup 可恢复', () => {
  const { base, dir } = buildFixture();
  const out = path.join(base, 'out');
  const backup = path.join(base, 'backup');
  try {
    const before = snapshot(dir);
    const hashBefore = { memory: sha(path.join(dir, 'memory.json')), db: sha(path.join(dir, 'app.sqlite')), artifacts: sha(path.join(dir, 'work-artifacts.json')) };

    // 1) dry-run：不写 data、输出报告
    const dry = run(['--data', dir, '--out', path.join(out, 'dry'), '--now', NOW, '--no-rebuild-brief']);
    assert.equal(dry.status, 0, dry.stderr + '\n' + dry.stdout);
    const dryReport = JSON.parse(fs.readFileSync(path.join(out, 'dry', 'curate-report.json'), 'utf8'));
    assert.equal(dryReport.mode, 'dry-run');
    assert.equal(dryReport.applied, false);
    assert.equal(dryReport.dataUnchanged, true);
    assert.equal(sha(path.join(dir, 'memory.json')), hashBefore.memory, 'dry-run 不得改 memory.json');
    assert.equal(sha(path.join(dir, 'app.sqlite')), hashBefore.db, 'dry-run 不得改 app.sqlite');
    assert.equal(sha(path.join(dir, 'work-artifacts.json')), hashBefore.artifacts);
    // D2 金丝雀 + 旧 system_outcome/junk 归档；被照护清单引用的 meta 强制保留
    assert.equal(dryReport.counts.facts.archive, 4, 'meta-1 + sys-1 + junk-1 + canary-1');
    assert.ok(dryReport.plan.facts.archive.some((a) => a.textPreview.includes('橙色瀑布') && a.kind === 'meta_test' && a.rule === 'qa_canary_password'), 'D2 金丝雀归档 meta_test');
    assert.ok(dryReport.plan.facts.artifactRefKept.some((x) => x.factId === 'fact-meta-2'), 'D3 存活的照护清单引用 fact-meta-2 → 强制保留');
    assert.ok(dryReport.plan.facts.keep.some((f) => f.factId === 'fact-meta-2' && f.kind === 'meta_test'), '保留但如实标 meta_test');
    // D3 只保留照护清单
    assert.deepEqual(dryReport.plan.artifacts.keep.map((a) => a.title), ['带豆包去洗澡 · 照护清单']);
    const archRules = Object.fromEntries(dryReport.plan.artifacts.archive.map((a) => [a.title, a.rule]));
    assert.equal(archRules['客户提案'], 'old_client_proposal_d3');
    assert.equal(archRules['带豆包去洗澡 · 周报'], 'old_weekly_d3');
    assert.equal(archRules['今天的安排'], 'lead_test_visual');
    // D4 basis
    const dedupe = dryReport.plan.tasks.dedupe;
    const sleep = dedupe.find((d) => d.group === '睡觉'); assert.deepEqual([sleep.kept.id, sleep.archived.map((a) => a.id).sort()], ['task-sleep-b', ['task-sleep-a', 'task-sleep-c'].sort()]);
    const meet = dedupe.find((d) => d.group === '开会'); assert.deepEqual([meet.kept.id, meet.archived.map((a) => a.id)], ['plan-meet-b', ['plan-meet-a']]);
    const parcel = dedupe.find((d) => d.group === '取快递'); assert.deepEqual([parcel.kept.id, parcel.archived.map((a) => a.id)], ['plan-parcel-b', ['task-parcel-a']]);
    const quarter = dedupe.find((d) => d.group === '交季度报告'); assert.deepEqual([quarter.kept.id, quarter.archived.map((a) => a.id), quarter.kept.duePrecision], ['task-q2', ['task-q1'], 'day']);
    assert.ok(dedupe.every((d) => d.basis && d.basis.includes('保留主任务')), '记录 basis');
    // ownerless / sourceless / testOpen / 通知 / 例程 / 日程 / 文档 / 项目
    assert.ok(dryReport.plan.tasks.archive.some((a) => a.id === 'task-ownerless' && a.rule === 'ownerless_legacy_task'));
    assert.ok(dryReport.plan.tasks.archive.some((a) => a.id === 'task-sourceless' && a.rule === 'sourceless_open_legacy'));
    assert.ok(dryReport.plan.tasks.archive.some((a) => a.id === 'plan-remind-test' && a.rule === 'test_seed_task'), '一分钟后(testOpen)归档');
    assert.equal(dryReport.plan.notifications.archive.length, 2);
    assert.equal(dryReport.plan.routines.archive.length, 1);
    assert.equal(dryReport.plan.events.scheduleArchive.length, 3, '验收+上课+交方案（旧表无来源→全部归档）');
    assert.equal(dryReport.plan.docs.archive.length, 2, '旧文档+测试文档归档；照护清单留');
    assert.equal(dryReport.plan.projects.archive.length, 1);

    // 2) apply：自动备份 + 校验 + 归档 + 派生清理
    const ap = run(['--data', dir, '--out', path.join(out, 'apply'), '--apply', '--backup', backup, '--now', NOW, '--no-rebuild-brief']);
    assert.equal(ap.status, 0, ap.stderr + '\n' + ap.stdout);
    const rep = JSON.parse(fs.readFileSync(path.join(out, 'apply', 'curate-report.json'), 'utf8'));
    assert.equal(rep.mode, 'apply');
    assert.equal(rep.verification.ok, true, JSON.stringify(rep.verification));
    assert.ok(fs.existsSync(path.join(backup, 'curate-backup-manifest.json')), '有备份 manifest');
    assert.ok(fs.existsSync(path.join(out, 'apply', 'curate-undo.json')), '有 undo 日志');
    const afterApply = snapshot(dir);
    assert.deepEqual(afterApply.facts, ['fact-brief-1', 'fact-keep-1', 'fact-keep-2', 'fact-meta-2'], '3 正常 + 被引用 meta 强制保留');
    assert.equal(afterApply.archive, 4);
    assert.equal(afterApply.tasks.includes('task-test-1') || afterApply.tasks.includes('task-test-2') || afterApply.tasks.includes('plan-remind-test'), false);
    assert.equal(afterApply.tasks.includes('task-ownerless') || afterApply.tasks.includes('task-sourceless'), false);
    for (const id of ['task-mxni1e6k-bjt1', 'task-sleep-b', 'plan-meet-b', 'plan-parcel-b', 'task-q2', 'task-real']) assert.ok(afterApply.tasks.includes(id), '保留 ' + id);
    for (const id of ['task-sleep-a', 'task-sleep-c', 'plan-meet-a', 'task-parcel-a', 'task-q1']) assert.equal(afterApply.tasks.includes(id), false, 'D4 归档 ' + id);
    assert.deepEqual(afterApply.artifacts, ['带豆包去洗澡 · 照护清单']);
    assert.deepEqual(afterApply.calendar, ['cal-keep']);
    assert.deepEqual(afterApply.proactive, ['pq-keep']);
    assert.deepEqual(afterApply.notifications, []);
    assert.deepEqual(afterApply.routines, []);
    assert.deepEqual(afterApply.docs.map((d) => d.status).sort(), ['active', 'archived', 'archived']);
    assert.equal(afterApply.docs.find((d) => d.doc_id === 'doc-care').status, 'active');
    assert.equal(afterApply.projects[0].status, 'archived');
    assert.deepEqual(afterApply.candidates.map((c) => c.candidate_id), ['cand-deny']);
    assert.ok(afterApply.events.every((e) => e.deleted_at), '所有 active scheduleEvents 归档（含交方案）');
    const db = new DatabaseSync(path.join(dir, 'app.sqlite'), { readOnly: true });
    const archCounts = Object.fromEntries(db.prepare('select domain,count(*) c from curate_archive group by domain').all().map((r) => [r.domain, r.c]));
    assert.equal(archCounts.task, 11, 'tasks 归档行: test4(含一分钟后/???)+ownerless1+dupes5+sourceless1=11；实际 ' + JSON.stringify(archCounts));
    assert.equal(archCounts.insight_candidate, 1);
    db.close();
    const mem = JSON.parse(fs.readFileSync(path.join(dir, 'memory.json'), 'utf8'));
    assert.equal(mem.archive.length, 4);
    for (const row of mem.archive) { assert.ok(row.reason && row.text && row.archivedAt && row.archivedBy === 'curate-baseline'); assert.ok(['meta_test', 'system_outcome', 'user_fact', 'preference'].includes(row.factKind)); }
    assert.equal(mem.archive.some((r) => r.factId === 'fact-meta-2' || r.factId === 'fact-keep-1'), false, '被存活 artifact 引用的 fact 不进 archive');
    assert.equal(mem.facts.find((f) => f.factId === 'fact-meta-2').factKind, 'meta_test');
    assert.equal(mem.profiles.some((p) => p.kind === 'memorySummary' && p.profileId === 'memory-summary'), false, '来源含被归档 fact 的旧画像被移除');
    assert.ok(mem.profiles.some((p) => p.kind === 'userFacts' && p.actor === 'own-a'), '规则画像按清理后 facts 重算');
    assert.equal(rep.after.facts.systemOrMeta, 1, '仅 fact-meta-2（被照护清单引用）为 meta_test 保留');
    assert.equal(rep.after.tasks.testLike, 0);
    assert.equal(rep.after.notifications.total, 0);

    // 3) undo：恢复到 apply 前（逐项逻辑相等）
    const un = run(['--data', dir, '--out', path.join(out, 'undo'), '--undo', path.join(out, 'apply', 'curate-undo.json'), '--apply', '--now', NOW]);
    assert.equal(un.status, 0, un.stderr + '\n' + un.stdout);
    assert.deepEqual(snapshot(dir), before, 'undo 后应与 apply 前完全一致');
    // 4) 再次 apply，然后 restore-backup 恢复
    const ap2 = run(['--data', dir, '--out', path.join(out, 'apply2'), '--apply', '--backup', path.join(base, 'backup2'), '--now', NOW, '--no-rebuild-brief']);
    assert.equal(ap2.status, 0, ap2.stderr + '\n' + ap2.stdout);
    assert.notDeepEqual(snapshot(dir), before);
    const rs = run(['--data', dir, '--out', path.join(out, 'restore'), '--restore-backup', backup, '--apply', '--now', NOW]);
    assert.equal(rs.status, 0, rs.stderr + '\n' + rs.stdout);
    assert.deepEqual(snapshot(dir), before, 'restore-backup 后应与备份（apply 前）完全一致');
  } finally {
    try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* Windows 上偶发 SQLite 句柄未释放，临时目录清理失败不影响测试断言 */ }
  }
});
