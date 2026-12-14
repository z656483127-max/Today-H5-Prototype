#!/usr/bin/env node
// P0 coverage D1 conditional red-proof（2026-12-15 R7.1）：在最终 curated 基线副本上做变异，证明 gate 不是放水。
// 用法: node scripts/today-align/p0-redproof.mjs --data D:\r3tmp\run7\r71-after-data-p0 --out docs\evidence\today-align-r7.1-20261215\p0\red-proofs.json
// 只读基线：每次变异复制到临时目录；绝不写 --data。断言：基线 PASS；删 owner/删来源/假来源/删 workRefs/假 workRefs/跨 owner/悬空引用 → FAIL；
// 归档/测试对象与「非工作引用 fact 不要求 workRefs」「旧 legacy fact 允许」→ 仍 PASS（证明 conditional 既不放水也不误伤）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanWorkCoverage, dataDirOf } from '../../server/tomorrow/application/workOverview.js';

function arg(name, argv) { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : null; }
const getSqlite = () => process.getBuiltinModule('node:sqlite').DatabaseSync;
const readJ = (d, f) => JSON.parse(fs.readFileSync(path.join(d, f), 'utf8'));
const writeJ = (d, f, v) => fs.writeFileSync(path.join(d, f), JSON.stringify(v), 'utf8');
const clone = (src, root, name) => { const dst = path.join(root, name); fs.cpSync(src, dst, { recursive: true }); return dst; };

function sqliteRun(dir, fn) {
  const db = new (getSqlite())(path.join(dir, 'app.sqlite'));
  try { return fn(db); } finally { try { db.close(); } catch {} }
}

export function runRedProofs({ dataDir, out }) {
  const src = path.resolve(dataDir);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p0-redproof-'));
  const cases = [];
  const results = [];
  try {
    const base = scanWorkCoverage({ dataDir: src });
    const baselinePass = base.gate.pass;
    const basePick = {
      requiredNodes: base.coverage.requiredNodes, ownerOrphan: base.coverage.ownerOrphan, sourceOrphan: base.coverage.sourceOrphan,
      orphan: base.coverage.orphan, legacy: base.coverage.legacy, crossOwner: base.coverage.crossOwner,
      requiredEdges: base.coverage.requiredEdgeCovered + '/' + base.coverage.requiredEdgeTotal, gate: base.gate.verdict,
      workRefs: base.domains.facts.workRefs, excluded: base.coverage.excluded,
    };
    const check = (id, expectPass, mutate, detail) => {
      const dir = clone(src, root, id);
      const info = mutate(dir) || {};
      const s = scanWorkCoverage({ dataDir: dir });
      const passOk = s.gate.pass === expectPass;
      const rec = {
        id, description: detail, expectation: expectPass ? 'gate PASS (仍通过)' : 'gate FAIL (抓红)',
        actualGate: s.gate.verdict, caught: passOk, failing: s.gate.failing,
        metrics: {
          ownerOrphan: s.coverage.ownerOrphan, sourceOrphan: s.coverage.sourceOrphan, crossOwner: s.coverage.crossOwner,
          requiredEdges: s.coverage.requiredEdgeCovered + '/' + s.coverage.requiredEdgeTotal,
          workRefs: s.domains.facts.workRefs ? { required: s.domains.facts.workRefs.required, covered: s.domains.facts.workRefs.covered, invalid: s.domains.facts.workRefs.invalid } : null,
          unresolved: s.unresolvedRefs.count,
        },
        evidence: info,
      };
      results.push(rec);
      return rec;
    };

    cases.push(['baseline', baselinePass, basePick]);

    // 只对「真实保留对象」做变异（从扫描 nodes/数据现取，避免写死 id）
    const pickRetainedTask = () => {
      const t = base.nodes.tasks[0];
      if (!t) return null;
      return t.id;
    };
    const workFactId = (() => {
      const cands = base.nodes.facts.filter((f) => f.workReferenced && f.workRefsCount > 0);
      return cands.length ? cands[0].id : null;
    })();
    const nonWorkFactId = (() => {
      const cands = base.nodes.facts.filter((f) => !f.workReferenced && f.factKind !== undefined);
      return cands.length ? cands[0].id : null;
    })();

    // R1 删 owner → ownerOrphan>0 → FAIL
    {
      const tid = pickRetainedTask();
      if (tid) check('R1_owner_orphan', false, (dir) => {
        sqliteRun(dir, (db) => db.prepare('update tasks set owner_id = null where id = ?').run(tid));
        return { taskId: tid, mutation: 'tasks.owner_id=NULL' };
      }, '保留任务删 owner → ownerOrphan>0，Gate 必 FAIL');
      else cases.push(['R1_owner_orphan', null, 'SKIP: baseline 无保留 task']);
    }

    // R2 删来源（task 去 sourceText / event / conversation / source_kind）→ sourceOrphan>0 → FAIL
    {
      const tid = pickRetainedTask();
      if (tid) check('R2_task_source_orphan', false, (dir) => {
        sqliteRun(dir, (db) => {
          const cols = new Set(db.prepare('pragma table_info(tasks)').all().map((c) => c.name));
          const row = db.prepare('select * from tasks where id = ?').get(tid);
          let result = {}; try { result = row.result_json ? JSON.parse(row.result_json) : {}; } catch {}
          delete result.sourceText; delete result.sourceConversationId; delete result.sourceMessageId; delete result.sourceMessageIds; delete result.sourceBasis; delete result.sourceMatch; delete result.origin;
          const sets = ['result_json = ?']; const vals = [JSON.stringify(result)];
          for (const c of ['event_id', 'conversation_id', 'source_kind', 'source_task_id', 'source_conversation_id', 'source_message_id', 'source_basis', 'source_event_id']) if (cols.has(c)) { sets.push(c + ' = null'); }
          db.prepare('update tasks set ' + sets.join(', ') + ' where id = ?').run(...vals, tid);
          // 同时清 task_attempts/task_events 来源证据（D1 允许 task_events 作为真实来源）
          try { db.prepare('delete from task_events where attempt_id in (select id from task_attempts where task_id = ?)').run(tid); } catch {}
          try { db.prepare('delete from task_attempts where task_id = ?').run(tid); } catch {}
        });
        return { taskId: tid, mutation: '清空 result_json 来源字段 + event_id/conversation_id/source_* + task_events/task_attempts 证据' };
      }, '保留任务清空全部真实来源（含 task_events 回填证据）→ task.source 缺口，Gate 必 FAIL');
      else cases.push(['R2_task_source_orphan', null, 'SKIP']);
    }

    // R3 假来源：新增 task 写 sourceMessageId 指向不存在消息（且无其它来源）→ sourceOrphan>0 → FAIL
    {
      check('R3_fake_task_source', false, (dir) => {
        sqliteRun(dir, (db) => {
          db.prepare('insert into tasks (id, owner_id, name, status, task_type, result_json, created_at) values (?,?,?,?,?,?,?)').run('rp-fake-task', base.nodes.tasks[0]?.owner || 'own-redproof', '假来源任务', 'queued', 'plan', JSON.stringify({ title: '假来源任务', sourceMessageId: 'rp-no-such-message' }), new Date().toISOString());
        });
        return { taskId: 'rp-fake-task', mutation: 'result_json.sourceMessageId=rp-no-such-message' };
      }, '伪造 sourceMessageId（同 owner 无此消息）→ 不计覆盖，Gate 必 FAIL');
    }

    // R4 假来源：新增 artifact 引用不存在 fact → artifact.source/sourceOrphan → FAIL
    {
      check('R4_dangling_artifact_ref', false, (dir) => {
        const w = readJ(dir, 'work-artifacts.json');
        w.items = w.items || [];
        w.items.push({ owner: base.nodes.tasks[0]?.owner || 'own-redproof', hash: 'rp-fake-art-hash', kind: 'document', title: '假来源产物', taskId: null, projectId: null, conversationId: null, docId: null, sourcesCount: 1, sources: [{ type: 'memory', id: 'fact-rp-does-not-exist' }], sections: [{ sourceRefs: ['fact-rp-does-not-exist'] }], createdAt: new Date().toISOString() });
        writeJ(dir, 'work-artifacts.json', w);
        return { artifactHash: 'rp-fake-art-hash', mutation: 'sources/sectionRefs→fact-rp-does-not-exist' };
      }, '新增 artifact 引用不存在 fact → 悬空引用不算来源，Gate 必 FAIL');
    }

    // R5 删 workRefs：工作引用 fact 去反向 workRefs → fact.workRefs 必达边缺口 → FAIL
    {
      if (workFactId) check('R5_workrefs_missing', false, (dir) => {
        const m = readJ(dir, 'memory.json');
        const f = m.facts.find((x) => String(x.factId) === workFactId);
        if (f) { if (f.anchors) delete f.anchors.workRefs; delete f.workRefs; }
        writeJ(dir, 'memory.json', m);
        return { factId: workFactId, mutation: '删除 anchors.workRefs 与 workRefs（保留真实入边）' };
      }, '工作引用 fact 删除反向 workRefs → fact.workRefs 必达边未满，Gate 必 FAIL');
      else cases.push(['R5_workrefs_missing', null, 'SKIP: 基线无带 workRefs 的工作引用 fact（应回填投影后复跑）']);
    }

    // R6 假 workRefs：指向不存在工作对象 → 不计覆盖 → FAIL
    {
      if (workFactId) check('R6_workrefs_fake', false, (dir) => {
        const m = readJ(dir, 'memory.json');
        const f = m.facts.find((x) => String(x.factId) === workFactId);
        if (f) { f.anchors = { ...(f.anchors || {}), workRefs: [{ type: 'task', id: 'rp-no-such-task', basis: 'derived_backreference' }] }; delete f.workRefs; }
        writeJ(dir, 'memory.json', m);
        return { factId: workFactId, mutation: 'anchors.workRefs=[{type:task,id:rp-no-such-task}]' };
      }, '工作引用 fact 的 workRefs 指向不存在 task → 不计覆盖，Gate 必 FAIL');
      else cases.push(['R6_workrefs_fake', null, 'SKIP']);
    }

    // R7 conditional 不误伤：非工作引用 fact 即使无 workRefs 也算 PASS（informational）；若基线 PASS 则仍 PASS，仅核对 required 数不变
    {
      if (nonWorkFactId) check('R7_nonwork_fact_no_workref', true, (dir) => {
        const m = readJ(dir, 'memory.json');
        const f = m.facts.find((x) => String(x.factId) === nonWorkFactId);
        if (f) { if (f.anchors) delete f.anchors.workRefs; delete f.workRefs; }
        writeJ(dir, 'memory.json', m);
        return { factId: nonWorkFactId, mutation: '非工作引用 fact 不写/删 workRefs（不应要求、不应造）' };
      }, '非工作引用 fact 无 workRefs → 不应使 fact.workRefs 边失败（conditional 不误伤）');
      else cases.push(['R7_nonwork_fact_no_workref', null, 'SKIP: 基线无工作引用之外的 fact']);
    }

    // R8 归档/无主旧对象不计：插入 owner=NULL 且无来源的 task，并写入 curate_archive → 仍 PASS
    {
      check('R8_archived_ownerless_excluded', true, (dir) => {
        sqliteRun(dir, (db) => {
          db.prepare('insert into tasks (id, owner_id, name, status, task_type, created_at) values (?,?,?,?,?,?)').run('rp-arch-old', null, '已归档无主旧任务', 'completed', 'background', '2026-11-25T00:00:00.000Z');
          let has = false; try { db.prepare('select 1 from curate_archive limit 1').get(); has = true; } catch {}
          if (!has) db.exec('create table curate_archive (domain text, id text, owner_id text, row_json text, archived_at text, reason text, rule text)');
          db.prepare('insert into curate_archive (domain, id, owner_id, row_json, archived_at, reason) values (?,?,?,?,?,?)').run('task', 'rp-arch-old', null, '{}', new Date().toISOString(), 'rp-test-archive');
        });
        return { taskId: 'rp-arch-old', mutation: 'tasks 插入 owner=NULL 无来源行 + curate_archive(domain=task,id) 归档标记' };
      }, '已归档/owner=NULL 旧对象不计必达（D1：仅最终基线保留对象）→ 仍 PASS');
    }

    // R9 跨 owner：给保留 artifact（若有）塞入另一 owner 的 fact 引用 → crossOwner>0 → FAIL
    {
      const owners = [...new Set(base.nodes.facts.map((f) => (base.domains.facts.total ? null : null)))].filter(Boolean);
      // 从数据重新取 owner：按 fact actor / artifact owner 配对
      let crossInfo = null;
      const m0 = readJ(src, 'memory.json'); const w0 = readJ(src, 'work-artifacts.json');
      const art = (w0.items || []).find((a) => a && a.owner && Array.isArray(a.sources) && a.sources.length > 0 && !a.archived && a.status !== 'archived');
      const ownerA = art ? art.owner : null;
      const otherFact = (m0.facts || []).find((f) => f && f.actor && f.actor !== ownerA);
      if (art && otherFact) {
        crossInfo = { artifact: String(art.hash || art.title), otherOwner: otherFact.actor, otherFact: otherFact.factId };
        check('R9_cross_owner', false, (dir) => {
          const w = readJ(dir, 'work-artifacts.json');
          const target = w.items.find((a) => String(a.hash || a.title) === String(art.hash || art.title));
          target.sources = [...(target.sources || []), { type: 'memory', id: otherFact.factId, factId: otherFact.factId, memoryId: otherFact.factId }];
          writeJ(dir, 'work-artifacts.json', w);
          return { ...crossInfo, mutation: 'artifact.sources 追加另一 owner 的 fact' };
        }, '保留 artifact 引用另一 owner 的 fact → crossOwner>0，Gate 必 FAIL');
      } else cases.push(['R9_cross_owner', null, 'SKIP: 基线单 owner 或无保留 artifact，跨 owner 由单测覆盖']);
    }

    // R10 legacy 旧 fact 允许：确认 legacy fact 未被计 sourceOrphan（基线 PASS 则仍 PASS；只读断言，不突变）
    {
      const legacyFacts = base.nodes.facts.filter((f) => f.basis === 'legacy');
      cases.push(['R10_legacy_fact_allowed', legacyFacts.length === 0 ? null : (baselinePass && base.coverage.sourceOrphan === 0), `legacy=${legacyFacts.length}；D1 允许保留旧 fact 的 source/provenance/memory_event 标签，单列不计 sourceOrphan`]);
    }

    const allCaught = results.every((r) => r.caught === true);
    const report = {
      schemaVersion: 1, generatedAt: new Date().toISOString(), dataDir: src, rulesVersion: base.rulesVersion,
      baseline: { gate: base.gate.verdict, pass: baselinePass, ...basePick },
      summary: { cases: results.length, caught: results.filter((r) => r.caught).length, allCaught },
      cases: cases.map(([id, expected, detail]) => ({ id, expectation: expected === null ? 'SKIP/INFO' : (expected ? 'PASS expected' : 'FAIL expected'), detail })),
      results,
    };
    if (out) { const o = path.resolve(out); fs.mkdirSync(path.dirname(o), { recursive: true }); fs.writeFileSync(o, JSON.stringify(report, null, 2) + '\n', 'utf8'); console.log('WROTE ' + o); }
    console.log(`baseline gate=${base.gate.verdict} (requiredNodes=${base.coverage.requiredNodes}, orphan=${base.coverage.orphan}, edges=${base.coverage.requiredEdgeCovered}/${base.coverage.requiredEdgeTotal}, workRefs=${base.domains.facts.workRefs.covered}/${base.domains.facts.workRefs.required})`);
    for (const r of results) console.log(`${r.caught ? 'OK ' : 'BAD'} ${r.id}: expect=${r.expectation} actual=${r.actualGate} failing=${r.failing.join(',') || '—'}`);
    for (const [id, expected, detail] of cases) if (expected === null) console.log(`INFO/SKIP ${id}: ${detail}`);
    return report;
  } finally {
    try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
  }
}

function main() {
  const argv = process.argv.slice(2);
  const data = arg('--data', argv);
  const out = arg('--out', argv);
  if (!data) { console.error('缺少 --data <dir>'); process.exit(2); }
  const dir = dataDirOf(process.env, data);
  const report = runRedProofs({ dataDir: dir, out });
  process.exit(report.summary.allCaught && report.baseline.pass ? 0 : 1);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
