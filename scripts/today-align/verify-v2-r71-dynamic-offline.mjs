#!/usr/bin/env node
// R7.1 V2 · 动态写侧离线复核（不依赖模型/网络）：
//   在 r71-final3-data 的临时副本上，直接调用真实写侧模块：
//   ① generateWorkArtifact（新 artifact 引用 fact → fact.workRefs 投影）
//   ② ownerMemory(actor).setMode(correct) 纠正 fact（3b9acc4c：纠正后 workRefs 应保留）
//   ③ performEvent（聊天 reminder 写 scheduleEvent：3b9acc4c 应写 sourceKind/sourceConversationId）
//   每步后跑 scanWorkCoverage：gate PASS / ownerOrphan/sourceOrphan 0 / requiredEdges 100% / workRefs required=covered。
// 用法：node scripts/today-align/verify-v2-r71-dynamic-offline.mjs
// env: V2_OFFLINE_SRC（默认 D:\r3tmp\run7\r71-final3-data）、V2_OFFLINE_DIR（默认 D:\r3tmp\run7\r71-v2-offline-dyn）、V2_OUT（默认 docs/handover/today-align-walk/v2/r71/dynamic-offline.json）
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..'); // = this worktree (only for default OUT); CODE_DIR points at main
const CODE_DIR = path.resolve(process.env.V2_CODE_DIR || 'C:\\Users\\Administrator\\Desktop\\Today-H5-Prototype');
const SRC = path.resolve(process.env.V2_OFFLINE_SRC || 'D:\\r3tmp\\run7\\r71-final3-data');
const WORK = path.resolve(process.env.V2_OFFLINE_DIR || 'D:\\r3tmp\\run7\\r71-v2-offline-dyn');
const OUT = path.resolve(process.env.V2_OUT || path.join(ROOT, 'docs/handover/today-align-walk/v2/r71/dynamic-offline.json'));
const ACTOR = 'own-29f1a908-8be1-4369-844e-5a1c565869ec'; // beta05
const TASK = 'task-mxni1e6k-bjt1';
const nowIso = () => new Date().toISOString();
const trunc = (v, n = 300) => { const s = typeof v === 'string' ? v : JSON.stringify(v); return s && s.length > n ? s.slice(0, n) + '…' : s; };
const out = { meta: { script: 'verify-v2-r71-dynamic-offline.mjs', at: nowIso(), src: SRC, work: WORK, codeDir: CODE_DIR, actor: ACTOR, task: TASK }, steps: {}, checks: [] };
function check(id, ok, detail) { out.checks.push({ id, ok: ok === true, detail }); console.log((ok === true ? 'PASS ' : 'FAIL ') + id + (detail ? ' — ' + trunc(detail, 420) : '')); }

async function main() {
  process.chdir(CODE_DIR); // let ensureSqlite find CODE_DIR/server/data/migrations (incl. 057) & fixtures
  fs.rmSync(WORK, { recursive: true, force: true }); fs.cpSync(SRC, WORK, { recursive: true });
  fs.mkdirSync(path.join(WORK, 'artifacts-gen'), { recursive: true });
  // 环境：真实数据目录（副本）+ 关闭调度/模型；其余用 prod-like 关键开关默认
  Object.assign(process.env, {
    STORE_DATA_DIR: WORK, TOMORROW_SQLITE_PATH: path.join(WORK, 'tomorrow.sqlite'),
    GENERATE_ARTIFACTS_DIR: path.join(WORK, 'artifacts-gen'), TOMORROW_AUTHN_ENABLED: '1', TOMORROW_DEMO_SESSION: '0',
    REAL_MODEL_ENABLED: '0', SCHEDULER_ENABLED: '0', ROUTINES_TICK: '0', TASK_REAPER_TICK: '0', TOMORROW_VERIFIER: '0',
    TOMORROW_MEMORY_TASK_LINK: '1', TOMORROW_MEMORY_AUTO_COMMIT: '1', TOMORROW_SIDE_MEMORY: '1', TOMORROW_EXTRACT_AUTO_APPLY: '1',
    TOMORROW_CHAT_TASK_RULE: '1', TOMORROW_QUALITY_V1: '1', TOMORROW_CHAT_TOOL_LOOP: '1', TOMORROW_CALENDAR_EVENTS: '1',
    TOMORROW_STORE_MESSAGES: 'dual', TOMORROW_STORE_USAGE: 'dual', TOMORROW_STORE_AGENT_TASKS: 'dual',
    TOMORROW_DELIVERY_OUTCOME_JOURNAL: '1', TOMORROW_ACT_OUTCOME_V2: '1', TOMORROW_ADMISSION_STATE_V2: '1', TOMORROW_ADMISSION_VISIBILITY: '1',
    TOMORROW_EVENT_CONTRACT_V2: '1', TOMORROW_CONNECTORS_V1: '1', TOMORROW_CHAT_FILES: '1', TOMORROW_CALC_TOOLS: '1',
    TOMORROW_MEMORY_MERGE: '1', TOMORROW_MEMORY_CHANGES: '1', TOMORROW_MEMORY_TOPICS: '1', TOMORROW_RUNTIME_V1: '1', TOMORROW_PLAN_V1: '0',
  });
  // 与 p0-write-source.test.mjs 相同的 ESM 解析 hook（@/ 别名 + next/server）
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') return { url: pathToFileURL(path.join(CODE_DIR, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      if (specifier.startsWith('@/')) {
        const base = path.join(CODE_DIR, specifier.slice(2));
        for (const cand of [base, base + '.js', path.join(base, 'index.js')]) if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return { url: pathToFileURL(cand).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
  // migration 057 由 ensureSqlite().migrate() 在首次访问 store 时自动应用（STORE_DATA_DIR=WORK + cwd=CODE_DIR）
  const imp = (rel) => import(pathToFileURL(path.join(CODE_DIR, rel)).href);
  const { ownerMemory } = await imp('server/tomorrow/application/memory.js');
  const { generateWorkArtifact } = await imp('server/tomorrow/generate/workPipeline.js');
  const { performEvent } = await imp('server/tomorrow/application/workActions.js');
  const { scanWorkCoverage } = await imp('server/tomorrow/application/workOverview.js');
  const scan = () => { const s = scanWorkCoverage({ dataDir: WORK }); const e = s.edges.find((x) => x.edge === 'fact.workRefs'); const ev = s.edges.find((x) => x.edge === 'scheduleEvent.source'); return { gate: s.gate.pass, failing: s.gate.failing, nodes: s.coverage.requiredNodes, ownerOrphan: s.coverage.ownerOrphan, sourceOrphan: s.coverage.sourceOrphan, crossOwner: s.coverage.crossOwner, requiredEdges: s.coverage.requiredEdgeCovered + '/' + s.coverage.requiredEdgeTotal, workRefs: e ? { total: e.total, covered: e.covered, gateRequired: e.gateRequired, missing: (e.missingSamples || []).slice(0, 6) } : null, scheduleEventSource: ev ? { total: ev.total, covered: ev.covered } : null, gaps: (s.gaps.top || []).filter((g) => g.orphan).map((g) => ({ d: g.domain, orphan: g.orphan })) }; };
  const readMem = () => JSON.parse(fs.readFileSync(path.join(WORK, 'memory.json'), 'utf8'));
  const readWa = () => JSON.parse(fs.readFileSync(path.join(WORK, 'work-artifacts.json'), 'utf8'));
  const factOf = (id) => { const m = readMem(); return (m.facts || []).find((f) => f.factId === id); };
  const wrefsOf = (f) => [...((f && f.anchors && f.anchors.workRefs) || []), ...((f && f.workRefs) || [])];

  const s0 = scan(); out.steps.before = s0;
  check('before.clean_baseline_gate_pass', s0.gate === true && s0.ownerOrphan === 0 && s0.sourceOrphan === 0, s0);

  // 选一个 beta05 的、未被工作引用的保留 fact（无 workRefs）
  const m0 = readMem(); const f0 = (m0.facts || []).find((f) => f.actor === ACTOR && !wrefsOf(f).length && !['meta_test', 'system_outcome'].includes(String(f.factKind || '')));
  if (!f0) throw new Error('no unreferenced beta05 fact found');
  out.steps.pickedFact = { factId: f0.factId, text: trunc(f0.text, 80), version: f0.version, factKind: f0.factKind };

  // ① 生成 artifact 引用该 fact（显式 weekly 模板；不走模型）
  const gen = await generateWorkArtifact({ actor: ACTOR, request: { kind: 'document', template: 'weekly', title: 'V2 动态写侧复核周报', taskId: TASK, requestKey: 'v2-offline-' + Date.now(), sources: { taskIds: [TASK], memoryIds: [f0.factId] } } });
  out.steps.generateArtifact = { ok: gen && gen.ok, status: gen && gen.status, code: gen && gen.code, message: trunc(gen && gen.message, 200), hash: gen && gen.hash, docId: gen && gen.docId, docVersion: gen && gen.docVersion, title: gen && gen.title, sources: gen && gen.sources ? (gen.sources.length || gen.sources) : null };
  if (!gen || !gen.ok) { check('write.generate_artifact_ok', false, out.steps.generateArtifact); fs.writeFileSync(OUT, JSON.stringify(out, null, 1)); process.exit(1); }
  const f1 = factOf(f0.factId); const s1 = scan();
  out.steps.afterArtifact = { factWorkRefs: wrefsOf(f1), coverage: s1 };
  check('write.artifact_reference_projects_workrefs', wrefsOf(f1).length > 0, { workRefs: wrefsOf(f1) });
  check('afterArtifact.coverage_gate_pass', s1.gate === true && s1.ownerOrphan === 0 && s1.sourceOrphan === 0, s1);

  // ② 纠正 fact（PATCH mode:'correct' → ownerMemory.setMode → memoryTaboo.correctFact）
  const store = ownerMemory(ACTOR);
  const newText = String(f1.text || '').replace(/[。.]?$/, '（已复核）');
  let corr; try { corr = store.setMode(f0.factId, { mode: 'correct', version: f1.version, text: newText }); } catch (e) { corr = { ok: false, error: String(e && e.stack || e) }; }
  const f2 = factOf(f0.factId); const s2 = scan();
  out.steps.afterCorrection = { corr: { ok: corr && corr.ok, code: corr && corr.code, message: trunc(corr && corr.message, 160), error: trunc(corr && corr.error, 200) }, fact: { version: f2 && f2.version, text: trunc(f2 && f2.text, 80), workRefs: wrefsOf(f2) }, coverage: s2 };
  check('write.correction_ok_and_workrefs_retained', !!(corr && corr.ok) && wrefsOf(f2).length > 0, { corrOk: corr && corr.ok, workRefs: wrefsOf(f2), version: f2 && f2.version });
  check('afterCorrection.coverage_gate_pass', s2.gate === true && s2.ownerOrphan === 0 && s2.sourceOrphan === 0, s2);

  // ③ 聊天 reminder 写 scheduleEvent（performEvent：真实 conversationId='main' + turnId；无模型）
  let ev; try { ev = performEvent({ actor: ACTOR, text: '明天下午提醒我交方案', nowMs: Date.now(), conversationId: 'main', turnId: 'v2-offline-turn-' + Date.now().toString(36) }); } catch (e) { ev = { ok: false, error: String(e && e.stack || e) }; }
  let row = null; try { const db = new DatabaseSync(path.join(WORK, 'app.sqlite'), { readOnly: true }); row = db.prepare('select id,title,source_kind,source_basis,source_conversation_id,source_turn_id,task_id,project_id,event_id from tomorrow_schedule_events order by rowid desc limit 1').get(); db.close(); } catch (e) { row = { error: String(e && e.message || e) }; }
  const s3 = scan();
  out.steps.performEvent = { res: trunc(ev, 400), row: row || null, coverage: s3 };
  check('write.reminder_event_has_source', !!(row && row.source_kind && row.source_conversation_id), { row });
  check('afterEvent.coverage_gate_pass', s3.gate === true && s3.ownerOrphan === 0 && s3.sourceOrphan === 0 && s3.requiredEdges.split('/')[0] === s3.requiredEdges.split('/')[1], s3);

  // 最终：产出的 artifact / 事实摘要
  const wa = readWa(); out.steps.artifactsTail = (wa.items || []).slice(-3).map((a) => ({ hash: String(a.hash || '').slice(0, 12), title: a.title, taskId: a.taskId, sources: (a.sources || []).map((s) => s.type + ':' + String(s.id || s.factId || '').slice(0, 14)) }));
  out.pass = out.checks.every((c) => c.ok === true);
  fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
  console.log('DONE dynamic-offline pass=' + out.pass + ' checks=' + out.checks.filter((c) => c.ok).length + '/' + out.checks.length + ' → ' + OUT);
  if (!out.pass) process.exitCode = 1;
}
try { await main(); } catch (e) { console.error('FATAL', (e && e.stack) || e); out.fatal = String((e && e.stack) || e); out.pass = false; try { fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.writeFileSync(OUT, JSON.stringify(out, null, 1)); } catch { /* */ } process.exitCode = 1; }
