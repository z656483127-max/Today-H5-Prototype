#!/usr/bin/env node
// R7.1 V2 · legacy PATCH (UI 更正/禁忌/恢复，无 mode) workRefs 保留修复的离线复核（main 7e327ba3）：
//   副本上 generateWorkArtifact 引用 fact → workRefs 投影 → ownerMemory.correct(id,{text,scope,version,source})（无 mode，UI 同款）
//   → workRefs 保留 & coverage gate PASS；再测 type:'taboo' / type:'fact'（同样无 mode）→ workRefs 仍保留。
import fs from 'node:fs'; import path from 'node:path'; import { pathToFileURL, fileURLToPath } from 'node:url'; import { registerHooks } from 'node:module';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CODE_DIR = path.resolve(process.env.V2_CODE_DIR || 'C:\\Users\\Administrator\\Desktop\\Today-H5-Prototype');
const SRC = path.resolve(process.env.V2_OFFLINE_SRC || 'D:\\r3tmp\\run7\\r71-final3-data');
const WORK = path.resolve(process.env.V2_OFFLINE_DIR || 'D:\\r3tmp\\run7\\r71-final4-offline-legactest');
const OUT = path.join(ROOT, 'docs/handover/today-align-walk/v2/r71final/offline-legacy-fix.json');
const ACTOR = 'own-29f1a908-8be1-4369-844e-5a1c565869ec'; const TASK = 'task-mxni1e6k-bjt1';
const out = { meta: { script: 'verify-v2-r71-legacy-fix-offline.mjs', at: new Date().toISOString(), src: SRC, work: WORK, codeDir: CODE_DIR }, checks: [], steps: {} };
const chk = (id, ok, detail) => { out.checks.push({ id, ok: ok === true, detail }); console.log((ok === true ? 'PASS ' : 'FAIL ') + id + (detail ? ' — ' + JSON.stringify(detail).slice(0, 360) : '')); };
const wrefs = (f) => [...(((f && f.anchors && f.anchors.workRefs) || [])), ...((f && f.workRefs) || [])];
async function main() {
  process.chdir(CODE_DIR); fs.rmSync(WORK, { recursive: true, force: true }); fs.cpSync(SRC, WORK, { recursive: true }); fs.mkdirSync(path.join(WORK, 'artifacts-gen'), { recursive: true });
  Object.assign(process.env, { STORE_DATA_DIR: WORK, TOMORROW_SQLITE_PATH: path.join(WORK, 'tomorrow.sqlite'), GENERATE_ARTIFACTS_DIR: path.join(WORK, 'artifacts-gen'), TOMORROW_AUTHN_ENABLED: '1', TOMORROW_DEMO_SESSION: '0', REAL_MODEL_ENABLED: '0', SCHEDULER_ENABLED: '0', ROUTINES_TICK: '0', TASK_REAPER_TICK: '0', TOMORROW_VERIFIER: '0', TOMORROW_MEMORY_TASK_LINK: '1', TOMORROW_MEMORY_AUTO_COMMIT: '1', TOMORROW_SIDE_MEMORY: '1', TOMORROW_EXTRACT_AUTO_APPLY: '1', TOMORROW_CHAT_TASK_RULE: '1', TOMORROW_QUALITY_V1: '1', TOMORROW_CHAT_TOOL_LOOP: '1', TOMORROW_CALENDAR_EVENTS: '1', TOMORROW_STORE_MESSAGES: 'dual', TOMORROW_STORE_USAGE: 'dual', TOMORROW_STORE_AGENT_TASKS: 'dual', TOMORROW_DELIVERY_OUTCOME_JOURNAL: '1', TOMORROW_ACT_OUTCOME_V2: '1', TOMORROW_ADMISSION_STATE_V2: '1', TOMORROW_ADMISSION_VISIBILITY: '1', TOMORROW_EVENT_CONTRACT_V2: '1', TOMORROW_CONNECTORS_V1: '1', TOMORROW_CHAT_FILES: '1', TOMORROW_CALC_TOOLS: '1', TOMORROW_MEMORY_MERGE: '1', TOMORROW_MEMORY_CHANGES: '1', TOMORROW_MEMORY_TOPICS: '1', TOMORROW_RUNTIME_V1: '1', TOMORROW_PLAN_V1: '0' });
  registerHooks({ resolve(specifier, context, nextResolve) { if (specifier === 'next/server') return { url: pathToFileURL(path.join(CODE_DIR, 'node_modules', 'next', 'server.js')).href, shortCircuit: true }; if (specifier.startsWith('@/')) { const base = path.join(CODE_DIR, specifier.slice(2)); for (const cand of [base, base + '.js', path.join(base, 'index.js')]) if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return { url: pathToFileURL(cand).href, shortCircuit: true }; } return nextResolve(specifier, context); } });
  const imp = (rel) => import(pathToFileURL(path.join(CODE_DIR, rel)).href);
  const { ownerMemory } = await imp('server/tomorrow/application/memory.js'); const { generateWorkArtifact } = await imp('server/tomorrow/generate/workPipeline.js'); const { scanWorkCoverage } = await imp('server/tomorrow/application/workOverview.js');
  const scan = () => { const s = scanWorkCoverage({ dataDir: WORK }); const e = s.edges.find((x) => x.edge === 'fact.workRefs'); return { gate: s.gate.pass, failing: s.gate.failing, nodes: s.coverage.requiredNodes, ownerOrphan: s.coverage.ownerOrphan, sourceOrphan: s.coverage.sourceOrphan, edges: s.coverage.requiredEdgeCovered + '/' + s.coverage.requiredEdgeTotal, workRefs: e ? { total: e.total, covered: e.covered, missing: (e.missingSamples || []).slice(0, 4) } : null }; };
  const mem = () => JSON.parse(fs.readFileSync(path.join(WORK, 'memory.json'), 'utf8')); const getF = (id) => (mem().facts || []).find((f) => f.factId === id);
  const f0 = (mem().facts || []).find((f) => f.actor === ACTOR && !wrefs(f).length && !['meta_test', 'system_outcome'].includes(String(f.factKind || '')));
  out.steps.picked = { factId: f0.factId, text: f0.text, version: f0.version };
  const gen = await generateWorkArtifact({ actor: ACTOR, request: { kind: 'document', template: 'weekly', title: 'V2 legacy-PATCH 复核周报', taskId: TASK, requestKey: 'v2-legacy-' + Date.now(), sources: { taskIds: [TASK], memoryIds: [f0.factId] } } });
  out.steps.generate = { ok: gen && gen.ok, status: gen && gen.status, hash: gen && gen.hash && String(gen.hash).slice(0, 12), code: gen && gen.code };
  chk('generate_artifact_ok', !!(gen && gen.ok), out.steps.generate);
  const f1 = getF(f0.factId); chk('workRefs_projected', wrefs(f1).length > 0, { workRefs: wrefs(f1) });
  const s1 = scan(); out.steps.afterArtifact = { workRefs: wrefs(f1), coverage: s1 }; chk('after_artifact_gate_pass', s1.gate === true, s1);
  const store = ownerMemory(ACTOR);
  // UI 更正同款：无 mode；body = {text, scope, version, source}
  let c1; try { c1 = store.correct(f0.factId, { text: String(f1.text).replace(/[。.]?$/, '（UI更正）'), scope: f1.scope || 'global', version: f1.version, source: '更正 · v2 legacytest' }); } catch (e) { c1 = { ok: false, error: String(e && e.stack || e).slice(0, 300) }; }
  const f2 = getF(f0.factId); const s2 = scan(); out.steps.legacyCorrect = { res: { ok: c1 && c1.ok, code: c1 && c1.code, version: c1 && c1.fact && c1.fact.version, error: c1 && c1.error && String(c1.error).slice(0, 200) }, fact: { version: f2 && f2.version, text: f2 && f2.text, workRefs: wrefs(f2) }, coverage: s2 };
  chk('legacy_correct_ok', !!(c1 && c1.ok), { ok: c1 && c1.ok, code: c1 && c1.code });
  chk('legacy_correct_keeps_workRefs_and_gate_pass', wrefs(f2).length > 0 && s2.gate === true, { workRefs: wrefs(f2), gate: s2.gate, edges: s2.edges, workRefsEdge: s2.workRefs });
  // UI 禁忌/恢复同款：无 mode，type:'taboo' / type:'fact'
  const cur = getF(f0.factId); let c2; try { c2 = store.correct(f0.factId, { text: cur.text, scope: cur.scope || 'global', version: cur.version, type: 'taboo', source: cur.source || null }); } catch (e) { c2 = { ok: false, error: String(e && e.stack || e).slice(0, 200) }; }
  const f3 = getF(f0.factId); out.steps.legacyTaboo = { ok: c2 && c2.ok, type: f3 && f3.type, workRefs: wrefs(f3) };
  chk('legacy_taboo_ok_keeps_workRefs', !!(c2 && c2.ok) && wrefs(f3).length > 0, { ok: c2 && c2.ok, type: f3 && f3.type, workRefs: wrefs(f3) });
  let c3; try { c3 = store.correct(f0.factId, { text: f3.text, scope: f3.scope || 'global', version: f3.version, type: 'fact', source: f3.source || null }); } catch (e) { c3 = { ok: false, error: String(e && e.stack || e).slice(0, 200) }; }
  const f4 = getF(f0.factId); const s4 = scan(); out.steps.legacyRestore = { ok: c3 && c3.ok, type: f4 && f4.type, workRefs: wrefs(f4), coverage: s4 };
  chk('legacy_restore_keeps_workRefs_and_gate_pass', !!(c3 && c3.ok) && wrefs(f4).length > 0 && s4.gate === true, { workRefs: wrefs(f4), gate: s4.gate, edges: s4.edges, workRefsEdge: s4.workRefs });
  out.pass = out.checks.every((c) => c.ok === true); fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
  console.log('DONE legacy-fix-offline pass=' + out.pass + ' checks=' + out.checks.filter((c) => c.ok).length + '/' + out.checks.length + ' → ' + OUT); if (!out.pass) process.exitCode = 1;
}
try { await main(); } catch (e) { console.error('FATAL', (e && e.stack) || e); out.fatal = String(e && e.stack || e); out.pass = false; try { fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.writeFileSync(OUT, JSON.stringify(out, null, 1)); } catch {} process.exitCode = 1; }
