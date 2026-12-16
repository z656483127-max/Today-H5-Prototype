#!/usr/bin/env node
// R7.1 V2 · 动态写侧 live 复核（3843 最新 build：3b9acc4c；不依赖模型的路径）：
//   clean final3 副本 coverage → POST memory 新 fact → POST artifacts 引用它（应投影 workRefs）
//   → PATCH correct（workRefs 应保留）→ 聊天规则型 reminder「明天下午提醒我交方案」（应写 scheduleEvent source）
//   → 写后数据副本 coverage（ownerOrphan/sourceOrphan 0、requiredEdges 100%、workRefs required=covered、scheduleEvent.source covered）
// 用法：V2_BASE=http://127.0.0.1:3843 V2_DATA_DIR=D:\r3tmp\run7\r71-final-v2b-data V2_AUTHN_DB=... V2_CODE_DIR=... node scripts/today-align/verify-v2-r71-dynamic-live.mjs
import fs from 'node:fs'; import path from 'node:path'; import { spawnSync } from 'node:child_process'; import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CODE_DIR = path.resolve(process.env.V2_CODE_DIR || 'C:\\Users\\Administrator\\Desktop\\Today-H5-Prototype');
const BASE = String(process.env.V2_BASE || 'http://127.0.0.1:3843').replace(/\/+$/, '');
const DATA = path.resolve(process.env.V2_DATA_DIR || 'D:\\r3tmp\\run7\\r71-final-v2b-data');
const CLEAN = path.resolve(process.env.V2_CLEAN_DATA_DIR || 'D:\\r3tmp\\run7\\r71-final3-data'); // 干净 final3 只读对照（API 写入的是 v2b-data 副本）
const COPY = path.resolve(process.env.V2_DYNAMIC_COPY || 'D:\\r3tmp\\run7\\r71-v2b-dynamic-copy');
const EVID = path.resolve(process.env.V2_EVID_DIR || path.join(ROOT, 'docs/handover/today-align-walk/v2/r71'));
const RUN = 'm' + Date.now().toString(36);
const out = { meta: { script: 'verify-v2-r71-dynamic-live.mjs', at: new Date().toISOString(), base: BASE, data: DATA, copy: COPY, run: RUN }, checks: [], steps: {} };
const chk = (id, ok, detail) => { out.checks.push({ id, ok: ok === true, detail }); console.log((ok === true ? 'PASS ' : 'FAIL ') + id + (detail ? ' — ' + JSON.stringify(detail).slice(0, 380) : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function login() { const r = await fetch(BASE + '/api/tomorrow/authn/login', { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE, referer: BASE + '/user-login.html', 'x-requested-with': 'fetch' }, body: JSON.stringify({ username: 'beta05', password: (process.env.BETA05_PASSWORD || '') }) }); const t = await r.text(); const m = /tomorrow_session=([^;]+)/.exec(r.headers.getSetCookie().join('; ')); if (!m) throw new Error('login fail ' + r.status + ' ' + t.slice(0, 120)); const j = JSON.parse(t); return { cookie: 'tomorrow_session=' + m[1], ownerId: j.ownerId }; }
const H = (w, extra = {}) => ({ cookie: w.cookie, 'x-tomorrow-owner': w.ownerId, origin: BASE, referer: BASE + '/tomorrow.html', 'x-requested-with': 'fetch', ...extra });
async function get(w, p) { const r = await fetch(BASE + p, { headers: H(w) }); const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {} return { status: r.status, json: j, text: t }; }
async function send(w, method, p, b, timeoutMs = 60000) { const r = await fetch(BASE + p, { method, headers: H(w, { 'content-type': 'application/json' }), body: JSON.stringify(b), signal: AbortSignal.timeout(timeoutMs) }); const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {} return { status: r.status, json: j, text: t }; }
function scan(dir, outFile) { const r = spawnSync(process.execPath, [path.join(CODE_DIR, 'scripts/today-align/coverage-scan.mjs'), '--data', dir, '--out', outFile], { encoding: 'utf8', env: { ...process.env, NODE_NO_WARNINGS: '1' }, timeout: 180000 }); let j = null; try { j = JSON.parse(fs.readFileSync(outFile, 'utf8')); } catch {} if (!j) throw new Error('coverage scan failed: ' + (r.stderr || '').slice(-300)); const e = j.edges.find((x) => x.edge === 'fact.workRefs'); const ev = j.edges.find((x) => x.edge === 'scheduleEvent.source'); return { gate: j.gate.pass, failing: j.gate.failing, nodes: j.coverage.requiredNodes, ownerOrphan: j.coverage.ownerOrphan, sourceOrphan: j.coverage.sourceOrphan, crossOwner: j.coverage.crossOwner, requiredEdges: j.coverage.requiredEdgeCovered + '/' + j.coverage.requiredEdgeTotal, workRefs: e ? { total: e.total, covered: e.covered, missing: (e.missingSamples || []).slice(0, 5) } : null, scheduleEventSource: ev ? { total: ev.total, covered: ev.covered } : null, anchor: (() => { const a = j.edges.find((x) => x.edge === 'artifact.anchor'); return a ? { total: a.total, covered: a.covered } : null; })(), gaps: (j.gaps.top || []).filter((g) => g.orphan).map((g) => g.d) }; }
async function main() {
  // 0) clean final3 扫描（只读原目录 r71-final3-data；不是正在被 API 写入的 v2b-data 副本）
  const clean = scan(CLEAN, path.join(EVID, 'coverage-r71-final3-clean.json'));
  out.steps.clean = clean; chk('clean.final3_gate_pass', clean.gate === true && clean.ownerOrphan === 0 && clean.sourceOrphan === 0 && clean.requiredEdges === '199/199', clean);
  const w = await login();
  const mem0 = await get(w, '/api/tomorrow/memory?scope=global'); out.steps.memoryBefore = { status: mem0.status, count: (mem0.json && (mem0.json.items || [])).length };
  // 1) POST memory 新 fact
  const mtxt = '我下周五要带豆包去宠物医院复查';
  const mr = await send(w, 'POST', '/api/tomorrow/memory', { text: mtxt, scope: 'global', type: 'fact', source: 'v2-dynamic-live', subject: 'self', certainty: 'stated' });
  const factId = mr.json && mr.json.fact && mr.json.fact.factId; out.steps.newFact = { status: mr.status, factId, text: mr.json && mr.json.fact && mr.json.fact.text, version: mr.json && mr.json.fact && mr.json.fact.version, factKind: mr.json && mr.json.fact && mr.json.fact.factKind, code: mr.json && mr.json.code };
  chk('memory.create_fact', mr.status === 200 && !!factId, out.steps.newFact);
  if (!factId) throw new Error('no factId');
  // 2) POST artifacts 引用新 fact（真实 taskId、不传合成 conversationId）
  const taskId = 'task-mxni1e6k-bjt1';
  const ar = await send(w, 'POST', '/api/tomorrow/artifacts', { kind: 'document', template: 'weekly', title: 'V2 最终动态复核周报', taskId, requestKey: 'v2-r71-live-' + RUN, sources: { taskIds: [taskId], memoryIds: [factId] } });
  out.steps.artifact = { status: ar.status, ok: ar.json && ar.json.ok, hash: ar.json && ar.json.hash, title: ar.json && ar.json.title, docId: ar.json && ar.json.docId, docVersion: ar.json && ar.json.docVersion, code: ar.json && ar.json.code, message: ar.json && ar.json.message };
  chk('artifact.create_referencing_fact', ar.status === 201 && ar.json && ar.json.ok === true, out.steps.artifact);
  if (!(ar.status === 201 && ar.json && ar.json.ok)) throw new Error('artifact create failed');
  const anc1 = await get(w, '/api/tomorrow/memory/' + encodeURIComponent(factId) + '/anchors'); const wr1 = (anc1.json && ((anc1.json.anchors && anc1.json.anchors.workRefs) || anc1.json.workRefs || anc1.json.items || [])) || [];
  out.steps.anchorsAfterArtifact = { status: anc1.status, keys: anc1.json ? Object.keys(anc1.json) : [], workRefs: wr1 };
  chk('anchors.workrefs_projected', wr1.length > 0, { workRefs: wr1 });
  // 3) PATCH correct
  const cur = (await get(w, '/api/tomorrow/memory/' + encodeURIComponent(factId))).json || {};
  const curFact = cur.fact || cur.item || cur; const ver = curFact.version || (mr.json.fact && mr.json.fact.version) || 1;
  const newText = mtxt + '（已确认）';
  // UI 同款 legacy PATCH：无 mode（public/js/tomorrow-chat.js:5307：{ text, scope, version, source }）——7e327ba3 修复的路径
  const cr = await send(w, 'PATCH', '/api/tomorrow/memory/' + encodeURIComponent(factId), { text: newText, scope: curFact.scope || 'global', version: ver, source: '更正 · ' + (curFact.source || '') });
  const anc2 = await get(w, '/api/tomorrow/memory/' + encodeURIComponent(factId) + '/anchors'); const wr2 = (anc2.json && ((anc2.json.anchors && anc2.json.anchors.workRefs) || anc2.json.workRefs || anc2.json.items || [])) || [];
  out.steps.correction = { status: cr.status, ok: cr.json && cr.json.ok, code: cr.json && cr.json.code, versionBefore: ver, versionAfter: cr.json && cr.json.fact && cr.json.fact.version, workRefsAfter: wr2 };
  chk('correction.ok_and_workrefs_retained', cr.status === 200 && cr.json && cr.json.ok === true && wr2.length > 0, { status: cr.status, workRefs: wr2 });
  // 4) 规则型聊天 reminder（不依赖模型；p11 在 402 下也通过）
  const conv = 'v2-live-' + RUN; const turnId = 'v2-live-turn-' + RUN;
  let chat; try { chat = await send(w, 'POST', '/api/chat', { text: '明天下午提醒我交方案', conversationId: conv, turnId }, 30000); } catch (e) { chat = { status: 0, error: String(e && e.message || e) }; }
  const evs = await get(w, '/api/tomorrow/events');
  out.steps.chatReminder = { status: chat.status, ms: 0, reply: chat.json && (chat.json.reply || chat.json.text || (chat.json.message && String(chat.json.message).slice(0, 120))), code: chat.json && chat.json.code, keys: chat.json ? Object.keys(chat.json).slice(0, 12) : [], eventsStatus: evs.status, eventsCount: (evs.json && (evs.json.items || evs.json.events || [])).length };
  console.log('  chat reminder:', JSON.stringify(out.steps.chatReminder).slice(0, 300));
  // 5) copy 写后数据 → coverage
  fs.rmSync(COPY, { recursive: true, force: true }); fs.cpSync(DATA, COPY, { recursive: true });
  const dyn = scan(COPY, path.join(EVID, 'coverage-r71-final3-dynamic-live.json'));
  out.steps.dynamic = dyn;
  // 事件来源行（只读 copy）
  let evRow = null; try { const { DatabaseSync } = await import('node:sqlite'); const db = new DatabaseSync(path.join(COPY, 'app.sqlite'), { readOnly: true }); evRow = db.prepare('select id,title,source_kind,source_basis,source_conversation_id,source_turn_id,created_at from tomorrow_schedule_events order by rowid desc limit 3').all(); db.close(); } catch (e) { evRow = [{ error: String(e && e.message || e) }]; }
  out.steps.recentScheduleEvents = evRow;
  let ws = null; try { const wsJ = JSON.parse(fs.readFileSync(path.join(COPY, 'work-artifacts.json'), 'utf8')); ws = (wsJ.items || []).slice(-2).map((a) => ({ hash: String(a.hash || '').slice(0, 12), title: a.title, taskId: a.taskId, conv: a.conversationId, anchor: !!(a.taskId || a.projectId || a.conversationId), sources: (a.sources || []).map((s) => s.type + ':' + String(s.id || s.factId || '').slice(0, 14)) })); } catch {}
  out.steps.artifactsTail = ws;
  const ev = (evRow || []).find((x) => x.id && /交方案/.test(String(x.title || '')));
  chk('chat.reminder_event_source_fields', !!(ev && ev.source_kind && ev.source_conversation_id), ev || evRow);
  chk('dynamic.coverage_gate_pass', dyn.gate === true && dyn.ownerOrphan === 0 && dyn.sourceOrphan === 0 && dyn.requiredEdges.split('/')[0] === dyn.requiredEdges.split('/')[1], dyn);
  chk('dynamic.workrefs_required_covered', !!(dyn.workRefs && dyn.workRefs.total >= 8 && dyn.workRefs.covered === dyn.workRefs.total), dyn.workRefs);
  chk('dynamic.schedule_source_covered', !!(dyn.scheduleEventSource && dyn.scheduleEventSource.total >= 1 && dyn.scheduleEventSource.covered === dyn.scheduleEventSource.total), dyn.scheduleEventSource);
  out.pass = out.checks.every((c) => c.ok === true);
  fs.mkdirSync(EVID, { recursive: true }); fs.writeFileSync(path.join(EVID, process.env.V2_LIVE_OUT || 'dynamic-live-3843.json'), JSON.stringify(out, null, 1));
  console.log('DONE dynamic-live pass=' + out.pass + ' checks=' + out.checks.filter((c) => c.ok).length + '/' + out.checks.length);
  if (!out.pass) process.exitCode = 1;
}
try { await main(); } catch (e) { console.error('FATAL', (e && e.stack) || e); out.fatal = String(e && e.stack || e); out.pass = false; try { fs.mkdirSync(EVID, { recursive: true }); fs.writeFileSync(path.join(EVID, process.env.V2_LIVE_OUT || 'dynamic-live-3843.json'), JSON.stringify(out, null, 1)); } catch {} process.exitCode = 1; }
