#!/usr/bin/env node
// Today-Align R7.1 · E1 Gate environment snapshot / flags check.
// 目的：Gate/走查/审计副本必须与生产同款关键 feature flags；缺 FEED_BATCHES=1/CARD_SCHEMA_V2=1 等 → Gate 直接 fail，
// 防止「副本没带生产开关」被误判为 Today 代码回归。
// 参考：scripts/ops/runtime-switches.json + 生产 PEB 关键值（lead 2026-12-15 实测 @PID 13692）+ live /api/health?detail=1 flags。
// 用法：
//   node scripts/today-align/env-snapshot.mjs --from-ps1 D:\r3tmp\start-r71-gate.ps1 --out <out>/env-snapshot.json
//   node scripts/today-align/env-snapshot.mjs --from-env --out <out>/env-snapshot.json
//   node scripts/today-align/env-snapshot.mjs --from-json <out>/env-snapshot.json --check --base http://127.0.0.1:3835
//   node scripts/today-align/env-snapshot.mjs --emit-ps1 <out>/prodlike-env.ps1   # 生成可 dot-source 的生产同款 env
// 只读：不写产品/生产；仅读取 switches/prod snapshot/start ps1 与本地 live GET（authn/login + /api/health + /api/tomorrow/feed/batches）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(HERE, '..', '..');

// 生产 PEB 关键值（lead 2026-12-15 实测 @PID 13692；与 runtime-switches 互补）。
export const PROD_CONFIRMED = Object.freeze({
  FEED_BATCHES: '1', CARD_SCHEMA_V2: '1', TCK_CARD: '1', TCK_PREGEN: '1', QA_CARD_V2: '1', REAL_MODEL_ENABLED: '1',
  TOMORROW_MEMORY_AUTO_COMMIT: '1', TOMORROW_SIDE_MEMORY: '1', TOMORROW_EXTRACT_AUTO_APPLY: '1', TOMORROW_EXTRACT_MODEL: '1',
  TOMORROW_RELATION_EXTRACT: '1', TOMORROW_CHAT_TOOL_LOOP: '1', TOMORROW_CHAT_LOOP_MAX_MS: '120000', TOMORROW_CHAT_TASK_RULE: '1',
  TOMORROW_QUALITY_V1: '1', TOMORROW_RUNTIME_V1: '1', TOMORROW_PLAN_V1: '0',
  TOMORROW_STORE_MESSAGES: 'dual', TOMORROW_STORE_USAGE: 'dual', TOMORROW_STORE_AGENT_TASKS: 'dual',
  TOMORROW_DELIVERY_OUTCOME_JOURNAL: '1', TOMORROW_ACT_OUTCOME_V2: '1', TOMORROW_ADMISSION_STATE_V2: '1', TOMORROW_ADMISSION_VISIBILITY: '1',
  TOMORROW_EVENT_CONTRACT_V2: '1', TOMORROW_CONNECTORS_V1: '1', TOMORROW_CHAT_FILES: '1', TOMORROW_CALC_TOOLS: '1',
  TOMORROW_MEMORY_MERGE: '1', TOMORROW_MEMORY_CHANGES: '1', TOMORROW_MEMORY_TASK_LINK: '1', TOMORROW_MEMORY_TOPICS: '1',
  PUSH_JUDGE_DRYRUN: '1', TOMORROW_PROACTIVE_SHADOW: '1', TOMORROW_VERIFIER: '1', TOMORROW_AGENT_TASKS: '1', TOMORROW_FAIR_FEED: '1',
  TOMORROW_IMPORTANCE_LEDGER: '1', TOMORROW_IMPORTANCE_DEFERRAL_MAX: '3', TOMORROW_INTERRUPT_BUDGET: '1', TOMORROW_THRESHOLD_TUNE: '1',
  TOMORROW_PROMPT_PREFIX_CACHE: '1', TOMORROW_MODEL_FALLBACK: '1', TOMORROW_SOURCE_RUNS: '1', LABEL_PRODUCER_ENABLED: '1', TOMORROW_DS_FILES: '1',
});

// E1 必查关键 flags（缺/错=Gate fail）。实际 env 名 → 期望值（优先 PROD_CONFIRMED，其次 switches）。
export const CRITICAL_FLAGS = Object.freeze([
  'FEED_BATCHES', 'CARD_SCHEMA_V2', 'REAL_MODEL_ENABLED', 'TOMORROW_CHAT_TASK_RULE', 'TOMORROW_SIDE_MEMORY',
  'TOMORROW_CHAT_TOOL_LOOP', 'TOMORROW_CHAT_LOOP_MAX_MS', 'TOMORROW_QUALITY_V1', 'TOMORROW_MEMORY_AUTO_COMMIT',
  'TOMORROW_EXTRACT_AUTO_APPLY', 'TOMORROW_DELIVERY_OUTCOME_JOURNAL', 'TOMORROW_STORE_USAGE', 'TOMORROW_STORE_MESSAGES',
  'TOMORROW_STORE_AGENT_TASKS', 'TOMORROW_RUNTIME_V1', 'TOMORROW_PLAN_V1', 'TOMORROW_ACT_OUTCOME_V2',
  'TOMORROW_ADMISSION_STATE_V2', 'TOMORROW_ADMISSION_VISIBILITY', 'TOMORROW_EVENT_CONTRACT_V2', 'TOMORROW_CONNECTORS_V1',
  'TOMORROW_CHAT_FILES', 'TOMORROW_CALC_TOOLS', 'TOMORROW_MEMORY_MERGE', 'TOMORROW_MEMORY_CHANGES',
  'TOMORROW_MEMORY_TASK_LINK', 'TOMORROW_MEMORY_TOPICS', 'PUSH_JUDGE_DRYRUN', 'TOMORROW_PROACTIVE_SHADOW', 'TOMORROW_VERIFIER',
  'TOMORROW_AGENT_TASKS', 'TOMORROW_FAIR_FEED', 'TOMORROW_IMPORTANCE_LEDGER', 'TOMORROW_IMPORTANCE_DEFERRAL_MAX',
  'TOMORROW_INTERRUPT_BUDGET', 'TOMORROW_THRESHOLD_TUNE', 'TOMORROW_PROMPT_PREFIX_CACHE', 'TOMORROW_MODEL_FALLBACK',
  'TOMORROW_SOURCE_RUNS', 'LABEL_PRODUCER_ENABLED', 'TOMORROW_DS_FILES', 'TOMORROW_OCR_ENABLED', 'TOMORROW_SUITE_WEB_TOOLS',
  'TCK_CARD', 'TCK_PREGEN', 'QA_CARD_V2', 'TOMORROW_EXTRACT_MODEL', 'TOMORROW_RELATION_EXTRACT',
]);

// 实例相关/敏感/走查限流键不参与「与 switches 全等」比较（各自理由写进报告）。
export const SKIP_SWITCH_COMPARE = Object.freeze({
  TOMORROW_SQLITE_PATH: 'instance path (copy-specific)',
  TOMORROW_AUTHN_DB: 'instance path (copy-specific)',
  TOMORROW_AUTHN_ORIGIN: 'instance origin (copy-specific)',
  STORE_DATA_DIR: 'instance path (copy-specific)',
  TOMORROW_AUTHN_ALLOW_HTTP_LAN: 'gate loopback-only walkthrough (prod may allow LAN)',
  TOMORROW_CHAT_RATE_MAX: 'V1 walkthrough rate relax (gate start-r71-gate sets 0; prod 20; not a Today feature flag)',
  TOMORROW_CHAT_DAILY_TOKEN_BUDGET: 'V1 walkthrough budget relax (gate sets 0; prod 5000000; not a Today feature flag)',
  FEED_BATCHES_CURSOR_SECRET: 'secret (never snapshot value; health storage.feedBatchesCursorSecret reports configured; prod PEB absent)',
});

export const ALLOWED_VALUE_ALTS = Object.freeze({
  TOMORROW_CHAT_RATE_MAX: ['0', '20'],
  TOMORROW_CHAT_DAILY_TOKEN_BUDGET: ['0', '5000000'],
});

export function parseArgs(argv = process.argv.slice(2)) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2); const n = argv[i + 1];
      if (n == null || n.startsWith('--')) out[k] = true; else { out[k] = n; i++; }
    } else out._.push(a);
  }
  return out;
}

export function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

// 解析 start-*.ps1 里的 `$env:NAME = 'value'` / "$env:NAME = \"value\"" 行；不执行脚本。
export function readEnvPs1(file) {
  const text = fs.readFileSync(file, 'utf8');
  const keys = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*\$env:([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m) continue;
    const name = m[1]; let raw = m[2].trim();
    let val;
    if (/^".*"$/.test(raw)) { try { val = JSON.parse(raw); } catch { val = raw.slice(1, -1); } }
    else if (/^'.*'$/.test(raw)) val = raw.slice(1, -1).replace(/''/g, "'");
    else if (/^-?\d+(\.\d+)?$/.test(raw)) val = raw;
    else continue; // expressions / $p etc
    keys[name] = String(val);
  }
  return { keys, source: 'ps1:' + file };
}

export function normalizeSnapshot(input) {
  // 支持 {keys:{...}} / {env:{...}} / 扁平 map
  if (!input || typeof input !== 'object') return null;
  const keys = input.keys && typeof input.keys === 'object' ? input.keys
    : input.env && typeof input.env === 'object' ? input.env : input;
  const out = {};
  for (const [k, v] of Object.entries(keys)) if (typeof k === 'string' && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')) out[k] = String(v);
  return out;
}

export function loadProdReference(root = DEFAULT_ROOT) {
  const cands = [
    path.join(root, 'docs', 'evidence', 'memory-closure-r6-20261215', 'r1-env-3803-peb-readonly.json'),
    'C:/todaycap/batch1-switches/evidence/peb-after-restart.json',
  ];
  for (const p of cands) {
    const j = readJson(p, null);
    if (j && j.keys && typeof j.keys === 'object') return { path: p, keys: j.keys, pid: j.pid || null, note: 'prod PEB snapshot (read-only)' };
  }
  return { path: null, keys: {}, pid: null, note: 'prod PEB snapshot not found; fallback to runtime-switches + lead-confirmed constants' };
}

export function buildExpected({ root = DEFAULT_ROOT, switchesPath = null } = {}) {
  const swPath = switchesPath || path.join(root, 'scripts', 'ops', 'runtime-switches.json');
  const sw = readJson(swPath, null);
  const switches = (sw && sw.switches) || {};
  const prod = loadProdReference(root);
  // critical 期望值：PROD_CONFIRMED（lead 实测）→ switches → prod snapshot
  const expected = {};
  for (const k of CRITICAL_FLAGS) {
    const v = PROD_CONFIRMED[k] ?? switches[k] ?? (prod.keys && prod.keys[k] != null ? String(prod.keys[k]) : undefined);
    if (v !== undefined) expected[k] = String(v);
  }
  // 额外 switches 键（非 skip）：必须与 runtime-switches 一致
  const switchExpected = {};
  for (const [k, v] of Object.entries(switches)) {
    if (Object.prototype.hasOwnProperty.call(SKIP_SWITCH_COMPARE, k)) continue;
    switchExpected[k] = String(v);
  }
  return { switchesPath: swPath, switches: sw.switches || {}, prodRef: prod, critical: expected, switchExpected };
}

async function baseLogin(base, env = {}) {
  const username = env.TODAY_ALIGN_USERNAME || 'beta05';
  const password = env.TODAY_ALIGN_PASSWORD || (process.env.BETA05_PASSWORD || '');
  try {
    const r = await fetch(base.replace(/\/+$/, '') + '/api/tomorrow/authn/login', {
      method: 'POST', headers: { 'content-type': 'application/json', origin: base.replace(/\/+$/, ''), referer: base.replace(/\/+$/, '') + '/login', 'x-requested-with': 'fetch' },
      body: JSON.stringify({ username, password }), signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return { ok: false, cookie: '', error: 'login HTTP ' + r.status };
    const sc = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [r.headers.get('set-cookie') || ''];
    const m = /tomorrow_session=([^;]+)/.exec(sc.join(';'));
    return m ? { ok: true, cookie: 'tomorrow_session=' + m[1] } : { ok: false, cookie: '', error: 'no session cookie' };
  } catch (e) { return { ok: false, cookie: '', error: String((e && e.message) || e).slice(0, 120) }; }
}

// live 只读探针（不写 store / 不触模型）：/api/health?detail=1 flags + /api/tomorrow/feed/batches 200/today batch items。
export async function probeLiveGateEnv(base, { cookie = '', env = {}, now = Date.now(), expectedDayKey = null } = {}) {
  const out = { base: base ? base.replace(/\/+$/, '') : null, ok: false, checks: [], failures: [] };
  if (!base) { out.skipped = true; return out; }
  const b = out.base;
  let ck = cookie;
  if (!ck) { const l = await baseLogin(b, env); if (!l.ok) { out.failures.push('login: ' + l.error); return out; } ck = l.cookie; }
  const H = { cookie: ck, origin: b, referer: b + '/tomorrow.html', 'x-requested-with': 'fetch', accept: 'application/json' };
  try {
    const hr = await fetch(b + '/api/health?detail=1', { headers: H, signal: AbortSignal.timeout(10000) });
    let hb = null; try { hb = await hr.json(); } catch { /* ignore */ }
    const flags = hb && hb.flags ? hb.flags : null;
    out.health = { status: hr.status, version: hb && hb.version ? hb.version : null, flags: flags || null, storage: hb && hb.storage ? hb.storage : null };
    if (hr.status !== 200 || !flags) out.failures.push('health?detail=1: HTTP ' + hr.status + ' / no flags');
    else {
      if (flags.FEED_BATCHES !== true) out.failures.push('health flags.FEED_BATCHES != true');
      if (flags.CARD_SCHEMA_V2 !== true) out.failures.push('health flags.CARD_SCHEMA_V2 != true');
      out.checks.push({ name: 'live_health_flags', pass: flags.FEED_BATCHES === true && flags.CARD_SCHEMA_V2 === true, detail: 'FEED_BATCHES=' + flags.FEED_BATCHES + ' CARD_SCHEMA_V2=' + flags.CARD_SCHEMA_V2 });
    }
  } catch (e) { out.failures.push('health?detail=1: ' + String((e && e.message) || e).slice(0, 100)); }
  try {
    const fr = await fetch(b + '/api/tomorrow/feed/batches?timeZone=Asia/Shanghai', { headers: H, signal: AbortSignal.timeout(10000) });
    let fb = null; try { fb = await fr.json(); } catch { /* ignore */ }
    const batches = fb && Array.isArray(fb.batches) ? fb.batches : [];
    const dayKey = expectedDayKey || null;
    const target = batches.find((x) => x && x.dayKey === dayKey) || batches[0] || null;
    const items = target && Array.isArray(target.items) ? target.items : [];
    out.feedBatches = { status: fr.status, dayKey: target ? target.dayKey : null, batchId: target ? target.batchId : null, itemCount: items.length, firstIds: items.slice(0, 5).map((x) => x && (x.id || x.taskId || x.cardId)).filter(Boolean) };
    if (fr.status !== 200) out.failures.push('feed/batches HTTP ' + fr.status + '（FEED_BATCHES 未开/副本 env 不含生产开关？）');
    else if (!target || items.length < 1) out.failures.push('feed/batches 200 但今日 batch 空（expected dayKey=' + String(dayKey) + '）');
    else if (dayKey && target.dayKey !== dayKey) out.failures.push('feed/batches dayKey=' + target.dayKey + ' != expected ' + dayKey);
    out.checks.push({ name: 'live_feed_batches', pass: fr.status === 200 && items.length >= 1 && (!dayKey || target.dayKey === dayKey), detail: 'HTTP ' + fr.status + ' dayKey=' + (target && target.dayKey) + ' items=' + items.length + ' first=' + out.feedBatches.firstIds.join(',') });
  } catch (e) { out.failures.push('feed/batches: ' + String((e && e.message) || e).slice(0, 100)); }
  out.ok = out.failures.length === 0;
  return out;
}

// E1 Gate env 检查（audit 调用；fixture 模式 not_applicable，不参与 gate）。
export async function checkEnvGate(opts = {}) {
  const { root = DEFAULT_ROOT, base = null, cookie = '', env = {}, now = Date.now(), expectedDayKey = null } = opts;
  const exp = buildExpected({ root, switchesPath: opts.switchesPath || null });
  const result = {
    schemaVersion: 'today-align-envgate-v1', checkedAt: new Date().toISOString(),
    status: 'fail', source: null, snapshot: null,
    expected: { criticalCount: Object.keys(exp.critical).length, switchCount: Object.keys(exp.switchExpected).length, switchesPath: exp.switchesPath, prodRef: { path: exp.prodRef.path, pid: exp.prodRef.pid, note: exp.prodRef.note } },
    checks: [], failures: [], allowedOverrides: [], liveProbe: null,
  };
  // snapshot
  let snap = null; let source = null; let snapPath = null;
  try {
    if (opts.envSnapshotPath && fs.existsSync(opts.envSnapshotPath)) { snap = normalizeSnapshot(readJson(opts.envSnapshotPath, null)); source = 'json:' + opts.envSnapshotPath; snapPath = opts.envSnapshotPath; }
    else if (opts.envPs1Path && fs.existsSync(opts.envPs1Path)) { const r = readEnvPs1(opts.envPs1Path); snap = r.keys; source = r.source; snapPath = opts.envPs1Path; }
    else if (opts.envKeys && typeof opts.envKeys === 'object') { snap = normalizeSnapshot(opts.envKeys); source = 'process-env'; }
  } catch (e) { result.failures.push('snapshot read error: ' + String((e && e.message) || e).slice(0, 120)); }
  result.source = source; result.snapshot = snap ? { path: snapPath, keyCount: Object.keys(snap).length } : null;
  if (!snap) {
    result.failures.push('missing env snapshot（用 env-snapshot.mjs --from-ps1 <gate start.ps1> --out <out>/env-snapshot.json，或 audit --env-ps1/--env-snapshot）；无快照无法证明 Gate 与生产同款 flags');
  } else {
    // critical
    for (const [k, want] of Object.entries(exp.critical)) {
      const got = snap[k];
      if (got === undefined) { result.failures.push(`critical_missing:${k} (want ${want})`); result.checks.push({ name: 'critical:' + k, pass: false, actual: null, expected: want }); continue; }
      const ok = String(got) === String(want);
      if (!ok) result.failures.push(`critical_mismatch:${k} actual=${got} expected=${want}`);
      result.checks.push({ name: 'critical:' + k, pass: ok, actual: String(got), expected: String(want) });
    }
    // switches
    for (const [k, want] of Object.entries(exp.switchExpected)) {
      const got = snap[k];
      if (got === undefined) { result.failures.push(`switch_missing:${k} (want ${want})`); result.checks.push({ name: 'switch:' + k, pass: false, actual: null, expected: want }); continue; }
      const ok = String(got) === String(want);
      if (!ok) {
        const alts = ALLOWED_VALUE_ALTS[k];
        if (alts && alts.includes(String(got))) { result.allowedOverrides.push({ key: k, actual: String(got), prod: String(want), reason: SKIP_SWITCH_COMPARE[k] || 'allowed alt' }); result.checks.push({ name: 'switch:' + k, pass: true, actual: String(got), expected: String(want), override: true }); continue; }
        result.failures.push(`switch_mismatch:${k} actual=${got} expected=${want}`);
        result.checks.push({ name: 'switch:' + k, pass: false, actual: String(got), expected: String(want) });
      } else result.checks.push({ name: 'switch:' + k, pass: true, actual: String(got), expected: String(want) });
    }
    // secret 仅记录（prod PEB 无此值；不要求；live health 会报 configured）
    result.secretConfigured = snap.FEED_BATCHES_CURSOR_SECRET ? String(snap.FEED_BATCHES_CURSOR_SECRET).length >= 32 : null;
  }
  // live probe
  result.liveProbe = await probeLiveGateEnv(base, { cookie, env, now, expectedDayKey });
  if (base) for (const f of result.liveProbe.failures || []) result.failures.push('live:' + f);
  result.status = result.failures.length === 0 ? 'pass' : 'fail';
  result.checks.push({ name: 'env_gate', pass: result.status === 'pass', detail: result.failures.length ? result.failures.slice(0, 6).join(' | ') : 'prod-like critical+switches+live flags all ok' });
  return result;
}

// ---- CLI ----
async function main() {
  const args = parseArgs();
  const root = path.resolve(args.root || DEFAULT_ROOT);
  const env = { ...process.env, TODAY_ALIGN_USERNAME: process.env.TODAY_ALIGN_USERNAME || 'beta05', TODAY_ALIGN_PASSWORD: process.env.TODAY_ALIGN_PASSWORD || (process.env.BETA05_PASSWORD || '') };
  const outPath = args.out ? path.resolve(args.out) : null;
  let snap = null, source = null;
  if (args['from-ps1']) { const r = readEnvPs1(path.resolve(args['from-ps1'])); snap = r.keys; source = r.source; }
  else if (args['from-json']) { snap = normalizeSnapshot(readJson(path.resolve(args['from-json']), null)); source = 'json:' + path.resolve(args['from-json']); }
  else if (args['from-env']) {
    snap = {};
    for (const [k, v] of Object.entries(process.env)) if (typeof v === 'string' && (/^(FEED_BATCHES|CARD_SCHEMA_V2|REAL_MODEL_ENABLED|TASK_RULE|SIDE_MEMORY|TOOL_LOOP|QUALITY_V1|AUTO_COMMIT|EXTRACT_AUTO_APPLY|OUTCOME_JOURNAL|STORE_USAGE|TOMORROW_|TCK_|QA_CARD|LABEL_PRODUCER|PUSH_JUDGE|MANAGE_BYPASS|ROUTINES_TICK|TASK_REAPER|REAL_OBSERVATION|SCHEDULER_ENABLED|FEED_BATCHES_CURSOR_SECRET|BRIEF_JOBS)/.test(k))) snap[k] = v;
    source = 'process-env';
  } else if (args['emit-ps1']) {
    const exp = buildExpected({ root, switchesPath: args.switches || null });
    const lines = ['# prod-like Gate env (A1 env-snapshot --emit-ps1); dot-source before launch; instance paths/AUTHN_ORIGIN/SQLITE/AUTHN_DB/STORE_DATA_DIR/FEED_BATCHES_CURSOR_SECRET must be set by launcher'];
    const skip = new Set([...Object.keys(SKIP_SWITCH_COMPARE), 'TOMORROW_SQLITE_PATH', 'TOMORROW_AUTHN_ORIGIN', 'TOMORROW_AUTHN_DB', 'STORE_DATA_DIR', 'FEED_BATCHES_CURSOR_SECRET']);
    for (const [k, v] of Object.entries({ ...exp.switches, ...exp.critical })) { if (skip.has(k)) continue; lines.push(`$env:${k} = '${String(v).replace(/'/g, "''")}'`); }
    fs.mkdirSync(path.dirname(path.resolve(args['emit-ps1'])), { recursive: true });
    fs.writeFileSync(path.resolve(args['emit-ps1']), lines.join('\n') + '\n');
    console.log('wrote ' + path.resolve(args['emit-ps1']) + ' (' + lines.length + ' lines)');
    return;
  } else {
    // auto: env TODAY_ALIGN_ENV_PS1 or D:\r3tmp\start-r71-gate.ps1
    const autoPs1 = process.env.TODAY_ALIGN_ENV_PS1 || ['D:/r3tmp/start-r71-gate.ps1'].find((p) => fs.existsSync(p));
    if (autoPs1) { const r = readEnvPs1(autoPs1); snap = r.keys; source = r.source; }
  }
  if (snap) {
    const snapshot = { schemaVersion: 'today-align-env-snapshot-v1', createdAt: new Date().toISOString(), source, keyCount: Object.keys(snap).length, keys: snap, note: 'Gate env snapshot (values only for non-secret flags; FEED_BATCHES_CURSOR_SECRET should be redacted if present)' };
    if (outPath) { fs.mkdirSync(path.dirname(outPath), { recursive: true }); fs.writeFileSync(outPath, JSON.stringify(snapshot, null, 2) + '\n'); console.log('snapshot: wrote ' + outPath + ' (' + snapshot.keyCount + ' keys, source=' + source + ')'); }
    else if (!args.check) console.log(JSON.stringify(snapshot, null, 2));
  }
  if (args.check || args.base || !snap) {
    const cookie = args.cookie || '';
    let expectedDayKey = null;
    if (args.base) { try { const { businessDateOf } = await import(pathToFileURL(path.join(root, 'scripts/today-align/lib/common.mjs')).href); expectedDayKey = businessDateOf(args.now || Date.now()); } catch { /* ignore */ } }
    const res = await checkEnvGate({ root, base: args.base || null, cookie, env, now: args.now || Date.now(), expectedDayKey, switchesPath: args.switches || null, envSnapshotPath: outPath || null, envPs1Path: args['from-ps1'] || null });
    if (args.json) { fs.mkdirSync(path.dirname(path.resolve(args.json)), { recursive: true }); fs.writeFileSync(path.resolve(args.json), JSON.stringify(res, null, 2) + '\n'); }
    if (!args.quiet) {
      console.log('E1 env gate: ' + res.status.toUpperCase() + ' · snapshot=' + (res.snapshot ? res.snapshot.keyCount + ' keys @ ' + res.snapshot.path : 'MISSING') + ' · live=' + (res.liveProbe && res.liveProbe.checks ? res.liveProbe.checks.map((c) => c.name + ':' + (c.pass ? 'ok' : 'FAIL')).join(',') : 'n/a'));
      if (res.allowedOverrides.length) console.log('allowed overrides: ' + res.allowedOverrides.map((o) => o.key + '=' + o.actual + ' (prod ' + o.prod + ')').join('; '));
      for (const f of res.failures.slice(0, 20)) console.log('  FAIL ' + f);
    }
    process.exit(res.status === 'pass' ? 0 : 1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((e) => { console.error('env-snapshot failed:', (e && e.stack) || e); process.exit(1); });
}
