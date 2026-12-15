#!/usr/bin/env node
// R7.1 V2 · 写后（主段+探针+extras+dynamic-live）动态 coverage 扫描：
//   复制 live 数据 → raw 扫描 → 仅归档/移除 V2 authz 探针测试对象（事件标题 V2越权探针提醒-* + 其派生提醒）→ clean 扫描。
//   测试对象只是 V2 authz 阶段经 POST /events 无来源创建的探针事件；真实用户/聊天 reminder 对象不动。
// 用法：V2_DATA_DIR=... V2_LABEL=r71final2 V2_DYNAMIC_DIR=... node scripts/today-align/verify-v2-r71-after-all-scan.mjs
import fs from 'node:fs'; import path from 'node:path'; import { spawnSync } from 'node:child_process'; import { fileURLToPath } from 'node:url'; import { DatabaseSync } from 'node:sqlite';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CODE_DIR = path.resolve(process.env.V2_CODE_DIR || 'C:\\Users\\Administrator\\Desktop\\Today-H5-Prototype');
const SRC = path.resolve(process.env.V2_DATA_DIR || 'D:\\r3tmp\\run7\\r71-final5-v2-data');
const DST = path.resolve(process.env.V2_DYNAMIC_DIR || (SRC + '-dynamic-all'));
const LABEL = String(process.env.V2_LABEL || 'r71final2').replace(/[^a-z0-9_-]/gi, '');
const EVID = path.join(ROOT, 'docs/handover/today-align-walk/v2', LABEL);
const out = { meta: { script: 'verify-v2-r71-after-all-scan.mjs', at: new Date().toISOString(), src: SRC, dst: DST, label: LABEL, codeDir: CODE_DIR }, testCleanup: {}, checks: [] };
const chk = (id, ok, detail) => { out.checks.push({ id, ok: ok === true, detail }); console.log((ok === true ? 'PASS ' : 'FAIL ') + id + (detail ? ' — ' + JSON.stringify(detail).slice(0, 460) : '')); };
function scan(dir, file) { const r = spawnSync(process.execPath, [path.join(CODE_DIR, 'scripts/today-align/coverage-scan.mjs'), '--data', dir, '--out', file], { encoding: 'utf8', env: { ...process.env, NODE_NO_WARNINGS: '1' }, timeout: 180000 }); const j = JSON.parse(fs.readFileSync(file, 'utf8')); const e = j.edges.find((x) => x.edge === 'fact.workRefs'); const ev = j.edges.find((x) => x.edge === 'scheduleEvent.source'); return { gate: j.gate.pass, failing: j.gate.failing, nodes: j.coverage.requiredNodes, ownerOrphan: j.coverage.ownerOrphan, sourceOrphan: j.coverage.sourceOrphan, crossOwner: j.coverage.crossOwner, requiredEdges: j.coverage.requiredEdgeCovered + '/' + j.coverage.requiredEdgeTotal, legacy: j.coverage.legacy, workRefs: e ? { total: e.total, covered: e.covered, missing: (e.missingSamples || []).slice(0, 8) } : null, scheduleEventSource: ev ? { total: ev.total, covered: ev.covered, missing: (ev.missingSamples || []).slice(0, 8) } : null, anchor: (() => { const a = j.edges.find((x) => x.edge === 'artifact.anchor'); return a ? { total: a.total, covered: a.covered, missing: (a.missingSamples || []).slice(0, 8) } : null; })(), failedEdges: j.edges.filter((x) => x.gateRequired !== false && x.covered !== x.total).map((x) => ({ domain: x.domain, edge: x.edge, covered: x.covered, total: x.total, missing: (x.missingSamples || []).slice(0, 8) })), gaps: (j.gaps.top || []).filter((g) => g.orphan).map((g) => ({ d: g.domain, orphan: g.orphan })) }; }
fs.rmSync(DST, { recursive: true, force: true }); fs.cpSync(SRC, DST, { recursive: true });
const evidDir = EVID; fs.mkdirSync(evidDir, { recursive: true });
const raw = scan(DST, path.join(evidDir, 'coverage-dynamic-all-raw.json')); out.steps = { raw };
console.log('RAW dynamic-all:', JSON.stringify({ gate: raw.gate, failing: raw.failing, nodes: raw.nodes, ownerOrphan: raw.ownerOrphan, sourceOrphan: raw.sourceOrphan, edges: raw.requiredEdges, workRefs: raw.workRefs, scheduleEventSource: raw.scheduleEventSource, anchor: raw.anchor, failedEdges: raw.failedEdges, gaps: raw.gaps }));
// test cleanup: authz probe events + derived notifications only (in copy)
let cleanedEvents = [], cleanedNotifs = [];
{ const db = new DatabaseSync(path.join(DST, 'app.sqlite')); const rows = db.prepare("select id,title from tomorrow_schedule_events where title like 'V2越权探针提醒-%' and deleted_at is null").all(); for (const r of rows) db.prepare('update tomorrow_schedule_events set deleted_at=? where id=?').run(new Date().toISOString(), r.id); cleanedEvents = rows.map((r) => ({ id: r.id, title: r.title })); db.close(); }
{ const nf = path.join(DST, 'work-notifications.json'); if (fs.existsSync(nf)) { const j = JSON.parse(fs.readFileSync(nf, 'utf8')); const arr = Array.isArray(j) ? j : (j.items || []); const evIds = new Set(cleanedEvents.map((x) => x.id)); const keep = arr.filter((x) => !(evIds.has(String(x.refId || '')) || /V2越权探针提醒-/.test(String(x.title || '')))); cleanedNotifs = arr.filter((x) => !keep.includes(x)).map((x) => ({ id: x.id, title: x.title, refId: x.refId })); fs.writeFileSync(nf, JSON.stringify(Array.isArray(j) ? keep : { ...j, items: keep })); } }
out.testCleanup = { eventsArchived: cleanedEvents, notificationsRemoved: cleanedNotifs };
const clean = scan(DST, path.join(evidDir, 'coverage-dynamic-all-clean.json')); out.steps.clean = clean;
console.log('CLEAN dynamic-all (test events/notifs excluded):', JSON.stringify({ gate: clean.gate, failing: clean.failing, nodes: clean.nodes, ownerOrphan: clean.ownerOrphan, sourceOrphan: clean.sourceOrphan, edges: clean.requiredEdges, workRefs: clean.workRefs, scheduleEventSource: clean.scheduleEventSource, anchor: clean.anchor, failedEdges: clean.failedEdges, gaps: clean.gaps }));
chk('dynamic_all_clean.gate_pass', clean.gate === true && clean.ownerOrphan === 0 && clean.sourceOrphan === 0 && clean.crossOwner === 0 && clean.failedEdges.length === 0, { gate: clean.gate, failing: clean.failing, nodes: clean.nodes, edges: clean.requiredEdges, workRefs: clean.workRefs, scheduleEventSource: clean.scheduleEventSource, anchor: clean.anchor, failedEdges: clean.failedEdges });
out.pass = out.checks.every((c) => c.ok === true);
fs.writeFileSync(path.join(evidDir, 'dynamic-all-summary.json'), JSON.stringify(out, null, 1));
console.log('DONE after-all-scan pass=' + out.pass + ' → ' + path.join(evidDir, 'dynamic-all-summary.json'));
if (!out.pass) process.exitCode = 1;
