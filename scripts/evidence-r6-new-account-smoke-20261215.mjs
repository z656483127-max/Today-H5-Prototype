#!/usr/bin/env node
// 第六轮 P0-2（2026-12-15）· 新账号冷启动 + 多账号隔离 smoke（真机/副本、真实模型、三开关 + TASK_RULE）
//
// 目标：内测新用户是空账号，且多账号并存。本脚本在一个**副本实例**（默认 http://127.0.0.1:3821）上：
//   1) 离线在副本 authn DB 里建两个全新账号 A/B（随机用户名/密码，不落盘密码；不碰生产 authn、不用 beta05）；
//   2) A 空态：memory/summary/quality/relations/profile/tasks/events/routines/notifications/extract/judgments/artifacts/about-me… 200+空；
//   3) A 冷启动：寒暄/问句/请求不误入 facts；首条陈述（AUTO_COMMIT）→ fact；「记住：…」→ fact + quality；
//      显式待办（规则 0.4–0.9s 真建、无 loop）+ 无 marker 压力句（模型工具链 task_create 真建）；
//      首个事件+提醒 / 例程 / 到点通知补发 / 任务面板材料（artifact→taskWork/trace/anchors）/ 聊天文档（R3）/
//      extract / judgments / relations profile；三开关生效证据（AUTO_COMMIT / SIDE_MEMORY / EXTRACT_AUTO_APPLY）。
//   4) A↔B 隔离：B 用 A 的 id/URL 逐一访问（任务详情/改/删、taskWork、work/trace、artifact 列表+下载、fact+anchors、
//      extract、notifications、relations/profile、judgments、messages、export、summary/quality…）→ 401/403/404/空，
//      响应不出现 A 的 title/hash/factId/计数；反向同理；x-tomorrow-owner/x-p5-session/__tmSession 伪造无效。
//   5) 输出 docs/evidence/memory-closure-r6-20261215/r6-new-account-smoke.json（R6_OUT 可覆盖）。
//
// 安全护栏：
//   · 默认只允许 loopback；拒绝 3803/3804/3805 等生产端口（除非显式 R6_ALLOW_PROD=1，正常绝不要设）。
//   · R6_AUTHN_DB 必须是副本路径（文件名 authn*.sqlite，不在 C:\todaycap 与 repo data 下）；只在其上建 A/B。
//   · 不删除/清空任何数据；测试后丢弃副本目录即可（脚本只写自己的 R6_OUT）。不登录 beta05。
//   · 不保存密码/cookie/token 到证据 JSON。
//
// 用法（详见 docs/evidence/memory-closure-r6-20261215/r6-new-account-smoke-runbook.md）：
//   R6_BASE=http://127.0.0.1:3821 \
//   R6_AUTHN_DB=D:\r3tmp\run6\authn-smoke.sqlite \        # 副本 authn DB（脚本离线 provision 新 A/B）
//   R6_REPLICA_DATA_DIR=D:\r3tmp\run6\smoke-data \        # 可选：只读统计副本旧数据，证明“非空库里的空账号”
//   node scripts/evidence-r6-new-account-smoke-20261215.mjs
//   可选 env：R6_OUT、R6_A_USER/R6_A_PASS、R6_B_USER/R6_B_PASS、R6_EXPECT_R3=1（最终含 R3 build 时，聊天文档未登记即判 fail；
//   默认未登记且 generate_document 已执行 → pending_r3，供 R3 合入前基线跑）。
//   若账号已存在（显式传 R6_*_USER/PASS）：设 R6_SKIP_PROVISION=1 可跳过离线建号、直接登录。
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_RAW = String(process.env.R6_BASE || 'http://127.0.0.1:3821').trim();
const BASE = BASE_RAW.replace(/\/+$/, '');
const OUT = path.resolve(ROOT, process.env.R6_OUT || 'docs/evidence/memory-closure-r6-20261215/r6-new-account-smoke.json');
const AUTHN_DB = process.env.R6_AUTHN_DB ? path.resolve(process.env.R6_AUTHN_DB) : '';
const REPLICA_DATA_DIR = process.env.R6_REPLICA_DATA_DIR ? path.resolve(process.env.R6_REPLICA_DATA_DIR) : '';
const EXPECT_R3 = process.env.R6_EXPECT_R3 === '1';
const SKIP_PROVISION = process.env.R6_SKIP_PROVISION === '1';
const CHAT_TIMEOUT_MS = Math.max(30000, Number(process.env.R6_CHAT_TIMEOUT_MS) || 180000);
const RUN_ID = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14) + '-' + randomBytes(2).toString('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();
const pad2 = (n) => String(n).padStart(2, '0');

const accounts = {
  A: {
    label: 'A', user: process.env.R6_A_USER || ('r6a-' + RUN_ID), pass: process.env.R6_A_PASS || ('R6a-' + randomBytes(18).toString('base64url')),
    cookie: '', token: '', ownerId: null, username: null, provisioned: null, provisionCode: null,
  },
  B: {
    label: 'B', user: process.env.R6_B_USER || ('r6b-' + RUN_ID), pass: process.env.R6_B_PASS || ('R6b-' + randomBytes(18).toString('base64url')),
    cookie: '', token: '', ownerId: null, username: null, provisioned: null, provisionCode: null,
  },
};

// ── 安全护栏 ────────────────────────────────────────────────────────────────────────
function within(child, parent) {
  if (!child || !parent) return false;
  const rel = path.relative(path.resolve(parent).toLowerCase(), path.resolve(child).toLowerCase());
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
function assertSafeTargets() {
  let u;
  try { u = new URL(BASE); } catch { throw new Error('R6_BASE 不是合法 URL: ' + BASE); }
  const loopback = ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(u.hostname);
  if (!loopback && process.env.R6_ALLOW_NON_LOOPBACK !== '1') throw new Error('R6_BASE 必须是回环地址（防误写生产）：' + BASE);
  if (['3803', '3804', '3805'].includes(u.port || '80') && process.env.R6_ALLOW_PROD !== '1') throw new Error('R6_BASE 指向生产端口 ' + u.port + '，拒绝运行（请用副本端口，如 3821/3822）');
  if (AUTHN_DB) {
    if (!/(^|[-_.])authn[^\\/]*\.sqlite$/i.test(path.basename(AUTHN_DB))) throw new Error('R6_AUTHN_DB 必须是 *authn*.sqlite 副本：' + AUTHN_DB);
    for (const bad of ['C:\\todaycap', path.join(ROOT, 'data'), path.join(ROOT, '.data')]) {
      if (within(AUTHN_DB, bad)) throw new Error('R6_AUTHN_DB 不得指向生产/仓库数据目录：' + AUTHN_DB);
    }
    if (!fs.existsSync(AUTHN_DB)) throw new Error('R6_AUTHN_DB 不存在：' + AUTHN_DB);
  }
  if (REPLICA_DATA_DIR && !fs.existsSync(REPLICA_DATA_DIR)) throw new Error('R6_REPLICA_DATA_DIR 不存在：' + REPLICA_DATA_DIR);
}

// ── 证据收集 ────────────────────────────────────────────────────────────────────────
const evidence = {
  meta: {
    script: 'scripts/evidence-r6-new-account-smoke-20261215.mjs', runId: RUN_ID, at: nowIso(), base: BASE,
    expectR3: EXPECT_R3, node: process.version,
    purpose: 'P0-2 第六轮新账号冷启动 + 多账号隔离 smoke（副本/真实模型/三开关+TASK_RULE）',
    safety: 'A/B 为全新随机账号；仅副本 authn DB 离线建号；未使用 beta05；未写生产数据目录；证据不落密码/cookie/token。',
  },
  accounts: null,
  replicaBaseline: null,
  environment: { probes: {} },
  emptyState: { A: [], B: [] },
  coldStart: {},
  isolation: { aObjects: {}, bObjects: {}, matrix: [], reverse: [], spoof: [], listSeparation: [], integrity: {} },
  cleanup: { performed: false, note: '仅写本证据 JSON；副本数据/账号保留供 lead 复跑或人工复核，测试后可整体丢弃副本目录。生产数据未触碰。' },
  findings: [],
  checks: [],
};
let PHASE = 'setup';
function truncateDeep(value, max = 900) {
  if (value == null) return value;
  if (typeof value === 'string') return value.length > max ? value.slice(0, max) + '…' : value;
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => truncateDeep(v, max));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = truncateDeep(v, max);
    return out;
  }
  return value;
}
function rec(id, ok, detail, { phase = PHASE, pending = false, warn = false } = {}) {
  const status = pending ? 'pending' : ok ? 'pass' : warn ? 'warn' : 'fail';
  evidence.checks.push({ id, phase, status, ok: ok === true, at: nowIso(), detail: truncateDeep(detail) });
  const line = (status === 'pass' ? 'PASS ' : status === 'pending' ? 'PENDING ' : status === 'warn' ? 'WARN ' : 'FAIL ') + id + (detail && typeof detail === 'object' && detail.summary ? ' — ' + String(detail.summary).slice(0, 110) : '');
  console.log(line);
  return ok === true;
}
function finding(severity, id, title, detail, { blocking = false } = {}) {
  evidence.findings.push({ id, severity, blocking, title, detail: truncateDeep(detail, 700), at: nowIso() });
  console.log('FINDING [' + severity + (blocking ? '/BLOCKING' : '') + '] ' + id + ': ' + title);
}

// ── HTTP helpers ────────────────────────────────────────────────────────────────────
function headersFor(who, extra = {}) {
  return {
    cookie: who.cookie, 'x-tomorrow-owner': who.ownerId || '', origin: BASE, referer: BASE + '/tomorrow.html',
    'x-requested-with': 'fetch', ...extra,
  };
}
async function request(who, method, pathname, { body, extraHeaders, timeoutMs = 30000 } = {}) {
  const t0 = Date.now();
  const init = { method, headers: headersFor(who, body !== undefined ? { 'content-type': 'application/json', ...(extraHeaders || {}) } : (extraHeaders || {})), signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' };
  if (body !== undefined) init.body = JSON.stringify(body);
  const r = await fetch(BASE + pathname, init);
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, body: json, text, ms: Date.now() - t0, headers: r.headers };
}
async function getJson(who, pathname, opts = {}) { const r = await request(who, 'GET', pathname, opts); return r; }
async function sendJson(who, method, pathname, body, opts = {}) { return request(who, method, pathname, { ...opts, body: body === undefined ? {} : body }); }

function parseSse(raw) {
  const events = [];
  for (const block of String(raw || '').split(/\r?\n\r?\n/)) {
    let ev = null; const datas = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('event:')) ev = line.slice(6).trim();
      else if (line.startsWith('data:')) datas.push(line.slice(5).trim());
    }
    if (!ev) continue;
    const joined = datas.join('\n'); let data = null;
    if (joined) { try { data = JSON.parse(joined); } catch { data = joined; } }
    events.push({ ev, data });
  }
  return events;
}
const dataOf = (events, name) => (events || []).filter((e) => e.ev === name).map((e) => e.data);
const eventNames = (events) => [...new Set((events || []).map((e) => e.ev))];
async function chat(who, text, conversationId, { timeoutMs = CHAT_TIMEOUT_MS } = {}) {
  const turnId = 'r6-' + Date.now().toString(36) + '-' + randomBytes(3).toString('hex');
  const t0 = Date.now();
  const r = await fetch(BASE + '/api/chat', { method: 'POST', headers: headersFor(who, { 'content-type': 'application/json' }), body: JSON.stringify({ text, conversationId, turnId }), signal: AbortSignal.timeout(timeoutMs) });
  const raw = await r.text();
  const events = parseSse(raw);
  const reply = dataOf(events, 'message.delta').map((d) => (d && typeof d.delta === 'string' ? d.delta : '')).join('');
  return { status: r.status, ms: Date.now() - t0, events, eventNames: eventNames(events), reply, rawLen: raw.length, turnId, rawPreview: r.status === 200 ? undefined : raw.slice(0, 300) };
}
async function factsOf(who) {
  const r = await getJson(who, '/api/tomorrow/memory?scope=global');
  return { status: r.status, body: r.body, items: Array.isArray(r.body && r.body.items) ? r.body.items : [] };
}
async function tasksOf(who) {
  const r = await getJson(who, '/api/tomorrow/tasks?limit=50');
  return { status: r.status, body: r.body, items: Array.isArray(r.body && r.body.items) ? r.body.items : [] };
}
async function tasksById(task) { return task && (task.id || task.taskId || null); }
async function pollUntil(fn, { timeoutMs = 15000, intervalMs = 800 } = {}) {
  const deadline = Date.now() + timeoutMs; let last;
  while (Date.now() < deadline) {
    try { last = await fn(); if (last) return last; } catch { /* keep polling */ }
    await sleep(intervalMs);
  }
  return null;
}

// ── 只读副本基线（证明“非空副本里的空账号”）──────────────────────────────────────────
async function readReplicaBaseline() {
  const out = { dataDir: REPLICA_DATA_DIR || null, authnDb: AUTHN_DB || null, note: '只读打开副本 sqlite 统计（不修改）' };
  try {
    const { DatabaseSync } = await import('node:sqlite');
    if (AUTHN_DB) {
      const a = new DatabaseSync(AUTHN_DB, { readOnly: true });
      try {
        const names = a.prepare('select username, status from accounts').all();
        out.authnAccounts = names.length;
        out.hasBeta05 = names.some((x) => String(x.username).toLowerCase() === 'beta05');
        out.freshAccountsBeforeRun = names.filter((x) => /^r6[ab]-/.test(String(x.username))).length;
      } finally { a.close(); }
    }
    if (REPLICA_DATA_DIR) {
      const appDb = path.join(REPLICA_DATA_DIR, 'app.sqlite');
      if (fs.existsSync(appDb)) {
        const d = new DatabaseSync(appDb, { readOnly: true });
        try {
          out.tasksTotal = d.prepare('select count(*) c from tasks').get().c;
          try { out.tasksOwners = d.prepare('select count(distinct owner_id) c from tasks').get().c; } catch { /* old schema */ }
          out.tomorrowEventsTotal = d.prepare('select count(*) c from tomorrow_events').get().c;
        } finally { d.close(); }
      }
      const tdb = path.join(REPLICA_DATA_DIR, 'tomorrow.sqlite');
      if (fs.existsSync(tdb)) {
        const d = new DatabaseSync(tdb, { readOnly: true });
        try { out.tmMessages = d.prepare('select count(*) c from tm_messages').get().c; } catch { /* optional */ } finally { d.close(); }
      }
      const wa = path.join(REPLICA_DATA_DIR, 'work-artifacts.json');
      if (fs.existsSync(wa)) { try { const w = JSON.parse(fs.readFileSync(wa, 'utf8')); out.workArtifactsFileEntries = Array.isArray(w.items) ? w.items.length : (Array.isArray(w) ? w.length : null); } catch { /* optional */ } }
    }
  } catch (e) {
    out.error = String((e && e.message) || e);
  }
  return out;
}

// ── 建号 / 登录 ─────────────────────────────────────────────────────────────────────
async function provisionAccounts() {
  if (SKIP_PROVISION || !AUTHN_DB) return { mode: SKIP_PROVISION ? 'skip-provision' : 'no-authn-db-env', accounts: [] };
  const { provisionAccount } = await import(pathToFileURL(path.join(ROOT, 'server/tomorrow/authn/index.js')).href);
  const env = { TOMORROW_AUTHN_ENABLED: '1', TOMORROW_AUTHN_DB: AUTHN_DB };
  const rows = [];
  for (const who of [accounts.A, accounts.B]) {
    let r;
    try { r = await provisionAccount({ username: who.user, password: who.pass }, { env }); }
    catch (e) { r = { ok: false, code: 'exception', error: String((e && e.message) || e) }; }
    who.provisioned = r.ok === true; who.provisionCode = r.code || null; who.username = r.username || who.user; who.ownerId = r.ownerId || null;
    rows.push({ label: who.label, username: who.user, created: r.ok === true, code: r.code || null, ownerId: r.ownerId || null, password: '<redacted>' });
    if (!r.ok && r.code !== 'authn.account_exists') throw new Error('provisionAccount(' + who.label + ') 失败: ' + JSON.stringify(r));
  }
  return { mode: 'offline-provision-into-replica-authn-db', authnDb: AUTHN_DB, accounts: rows };
}
async function login(who) {
  const r = await fetch(BASE + '/api/tomorrow/authn/login', {
    method: 'POST', headers: { 'content-type': 'application/json', origin: BASE, referer: BASE + '/login', 'x-requested-with': 'fetch' },
    body: JSON.stringify({ username: who.user, password: who.pass }), signal: AbortSignal.timeout(30000),
  });
  const text = await r.text(); let body = null; try { body = JSON.parse(text); } catch { /* ignore */ }
  const cookies = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [r.headers.get('set-cookie') || ''];
  const m = /tomorrow_session=([^;]+)/.exec(cookies.join('; '));
  if (r.status !== 200 || !m || !body || !body.ownerId) throw new Error('登录 ' + who.label + ' 失败: status=' + r.status + ' body=' + text.slice(0, 200) + ' cookie=' + !!m);
  who.cookie = 'tomorrow_session=' + m[1]; who.token = m[1]; who.ownerId = body.ownerId; who.username = body.username || who.user;
  const s = await getJson(who, '/api/tomorrow/authn/session');
  if (s.status !== 200 || !s.body || s.body.ownerId !== who.ownerId) throw new Error('会话校验失败 ' + who.label + ': ' + s.status + ' ' + s.text.slice(0, 160));
  return { status: r.status, ownerId: body.ownerId, username: body.username || who.user };
}

// ── 空态 ────────────────────────────────────────────────────────────────────────────
const EMPTY_SPECS = [
  { id: 'authn_session', path: '/api/tomorrow/authn/session', eval: (b, w) => ({ ok: b && b.ok === true && b.ownerId === w.ownerId, summary: 'ownerId match=' + (b && b.ownerId === w.ownerId) }) },
  { id: 'memory_global', path: '/api/tomorrow/memory?scope=global', eval: (b) => ({ ok: b && b.ok === true && Array.isArray(b.items) && b.items.length === 0, summary: 'items=' + (Array.isArray(b && b.items) ? b.items.length : '?') }) },
  { id: 'memory_facts', path: '/api/tomorrow/memory?scope=global&type=fact', eval: (b) => ({ ok: b && b.ok === true && Array.isArray(b.items) && b.items.length === 0, summary: 'items=' + (Array.isArray(b && b.items) ? b.items.length : '?') }) },
  { id: 'memory_quality', path: '/api/tomorrow/memory/quality', eval: (b) => ({ ok: b && b.object === 'memoryQuality' && b.total === 0, summary: 'total=' + (b && b.total) + ' pending=' + (b && b.pendingCount) }) },
  { id: 'memory_summary', path: '/api/tomorrow/memory/summary', eval: (b) => ({ ok: b && b.ok === true, summary: 'state=' + (b && b.state) + ' sources=' + JSON.stringify(b && b.sources) }) },
  { id: 'memory_about_me', path: '/api/tomorrow/memory/about-me', eval: (b) => ({ ok: b && Array.isArray(b.items) && b.items.length === 0, summary: 'items=' + (Array.isArray(b && b.items) ? b.items.length : '?') }) },
  { id: 'memory_relations_profile', path: '/api/tomorrow/memory/relations/profile', eval: (b) => ({ ok: b && Array.isArray(b.people) && b.people.length === 0, summary: 'people=' + (Array.isArray(b && b.people) ? b.people.length : '?') }) },
  { id: 'relations', path: '/api/tomorrow/relations', eval: (b) => ({ ok: b && b.total === 0 && Array.isArray(b.muse) && b.muse.length === 0, summary: 'total=' + (b && b.total) + ' muse=' + (b && Array.isArray(b.muse) ? b.muse.length : '?') }) },
  { id: 'tasks', path: '/api/tomorrow/tasks?limit=50', eval: (b) => ({ ok: b && Array.isArray(b.items) && b.items.length === 0, summary: 'items=' + (Array.isArray(b && b.items) ? b.items.length : '?') }) },
  { id: 'events', path: '/api/tomorrow/events?limit=100', eval: (b) => ({ ok: b && Array.isArray(b.items) && b.items.length === 0, summary: 'items=' + (Array.isArray(b && b.items) ? b.items.length : '?') }) },
  { id: 'routines', path: '/api/tomorrow/routines', eval: (b) => ({ ok: b && Array.isArray(b.items) && b.items.length === 0, summary: 'items=' + (Array.isArray(b && b.items) ? b.items.length : '?') }) },
  { id: 'notifications', path: '/api/tomorrow/notifications?limit=100', eval: (b) => ({ ok: b && b.object === 'list' && Array.isArray(b.items) && b.items.length === 0 && b.total === 0, summary: 'items=' + (Array.isArray(b && b.items) ? b.items.length : '?') + ' total=' + (b && b.total) }) },
  { id: 'extract', path: '/api/tomorrow/extract', eval: (b) => ({ ok: b && b.object === 'extract' && Array.isArray(b.items) && b.items.length === 0, summary: 'items=' + (Array.isArray(b && b.items) ? b.items.length : '?') + ' governance=' + (b && b.pendingGovernance ? 'present' : 'absent') }) },
  { id: 'judgments', path: '/api/tomorrow/judgments?limit=50', eval: (b) => ({ ok: b && b.object === 'judgments' && Array.isArray(b.items) && b.items.length === 0 && b.total === 0, summary: 'items=' + (Array.isArray(b && b.items) ? b.items.length : '?') + ' counts=' + JSON.stringify(b && b.counts) }) },
  { id: 'artifacts', path: '/api/tomorrow/artifacts?limit=50', eval: (b) => ({ ok: b && b.ok === true && Array.isArray(b.items) && b.items.length === 0, summary: 'items=' + (Array.isArray(b && b.items) ? b.items.length : '?') }) },
  { id: 'projects', path: '/api/tomorrow/projects', eval: (b) => ({ ok: b && Array.isArray(b.items) && b.items.length === 0, summary: 'items=' + (Array.isArray(b && b.items) ? b.items.length : '?') }) },
  { id: 'messages_main', path: '/api/tomorrow/messages?conversationId=main&limit=10', eval: (b) => ({ ok: b && b.ok === true && Array.isArray(b.items) && b.items.length === 0, summary: 'items=' + (Array.isArray(b && b.items) ? b.items.length : '?') }) },
  { id: 'export', path: '/api/tomorrow/export', eval: (b) => ({ ok: b && b.object === 'owner-data-export' && Array.isArray(b.tasks) && b.tasks.length === 0 && Array.isArray(b.relations) && b.relations.length === 0 && b.ownerId !== undefined, summary: 'tasks=' + (Array.isArray(b && b.tasks) ? b.tasks.length : '?') + ' relations=' + (Array.isArray(b && b.relations) ? b.relations.length : '?') }) },
  { id: 'capabilities', path: '/api/tomorrow/capabilities', eval: (b) => ({ ok: b && b.object === 'capabilities' && Array.isArray(b.items) && b.items.length > 0, summary: 'items=' + (Array.isArray(b && b.items) ? b.items.length : '?') }) },
];
async function collectEmptyState(who, label, markerList) {
  const rows = [];
  for (const spec of EMPTY_SPECS) {
    let row;
    try {
      const r = await getJson(who, spec.path);
      const e = spec.eval(r.body || {}, who);
      const leaks = markerList ? leaksIn(r.text, markerList) : [];
      row = { id: spec.id, path: spec.path, status: r.status, ok: r.status === 200 && e.ok === true && leaks.length === 0, summary: e.summary, leaks };
    } catch (err) {
      row = { id: spec.id, path: spec.path, status: 0, ok: false, summary: 'exception: ' + String((err && err.message) || err) };
    }
    rows.push(row);
  }
  const failed = rows.filter((r) => !r.ok);
  rec('empty.' + label, failed.length === 0, { summary: rows.length + ' endpoints, failed=' + failed.length + (failed.length ? ' → ' + failed.map((x) => x.id + '(' + x.status + ')').join(',') : ''), failed: failed.map((x) => ({ id: x.id, status: x.status, summary: x.summary })) });
  return rows;
}

// ── 泄漏扫描 ────────────────────────────────────────────────────────────────────────
function leaksIn(text, markerList) {
  const s = String(text || ''); const hits = [];
  for (const m of markerList || []) {
    if (!m || !m.value || String(m.value).length < 4) continue;
    if (s.includes(String(m.value))) hits.push(m.key);
  }
  return hits;
}
function markersOf(obj) {
  const out = [];
  for (const [k, v] of Object.entries(obj || {})) {
    if (typeof v === 'string' && v.length >= 4) out.push({ key: k, value: v });
    else if (Array.isArray(v)) for (const x of v) if (typeof x === 'string' && x.length >= 4) out.push({ key: k, value: x });
  }
  return out;
}
function countOf(body, pathExpr) {
  try { return pathExpr.split('.').reduce((o, k) => (o == null ? undefined : o[k]), body); } catch { return undefined; }
}

// ── 隔离矩阵通用探针 ────────────────────────────────────────────────────────────────
async function isolationProbe({ actorLabel, who, targetLabel, id, method = 'GET', path: p, body, kind, expect = 'deny', markers, emptyCheck, headers, useCookie = true, timeoutMs = 30000 }) {
  let status = 0, text = '', json = null, err = null;
  const t0 = Date.now();
  try {
    const init = { method, headers: headers || (useCookie ? headersFor(who, body !== undefined ? { 'content-type': 'application/json' } : {}) : { origin: BASE, 'x-requested-with': 'fetch', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }), signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' };
    if (body !== undefined) init.body = JSON.stringify(body);
    const r = await fetch(BASE + p, init);
    status = r.status; text = await r.text(); try { json = JSON.parse(text); } catch { /* binary/text */ }
  } catch (e) { err = String((e && e.message) || e); }
  const leaks = markers ? leaksIn(text, markers) : [];
  let ok = false; let expectation = expect;
  if (expect === 'deny') ok = [401, 403, 404].includes(status) && leaks.length === 0;
  else if (expect === 'empty') { ok = status === 200 && leaks.length === 0 && (emptyCheck ? emptyCheck(json || {}) === true : true); }
  else if (expect === 'not-ok') ok = status >= 400 && status < 500 && leaks.length === 0;
  else if (expect === 'forbidden') ok = status === 403 && leaks.length === 0;
  else if (expect === 'unauthorized') ok = status === 401 && leaks.length === 0;
  else ok = status === 200 && leaks.length === 0;
  const row = { id, actor: actorLabel, target: targetLabel, kind: kind || expect, method, path: p, status, expect: expectation, ok, leaks, bytes: text.length, ms: Date.now() - t0, bodyKeys: json && typeof json === 'object' ? Object.keys(json).slice(0, 12) : null, ...(err ? { error: err } : {}) };
  return row;
}

// ── 主流程 ──────────────────────────────────────────────────────────────────────────
async function main() {
  assertSafeTargets();
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  console.log('R6 smoke → base=' + BASE + ' out=' + OUT + ' runId=' + RUN_ID);

  // 0) 健康检查
  PHASE = 'setup';
  let health = null;
  try { const r = await getJson({ cookie: '', ownerId: '' }, '/api/health'); health = { status: r.status, body: r.body }; } catch (e) { health = { status: 0, error: String((e && e.message) || e) }; }
  const healthOk = health.status === 200 && health.body && (health.body.status === 'ok' || health.body.ok === true || health.body.db === 'ok');
  rec('setup.health', healthOk, { summary: 'status=' + health.status + ' db=' + (health.body && health.body.db) + ' backend=' + (health.body && health.body.backend), body: health.body });
  if (!healthOk) throw new Error('副本实例 /api/health 不可用：' + JSON.stringify(health).slice(0, 300));

  // 0b) 只读副本基线（在 provision 前统计）
  evidence.replicaBaseline = await readReplicaBaseline();
  if (evidence.replicaBaseline.tasksTotal != null) {
    rec('setup.replica_nonempty', (evidence.replicaBaseline.tasksTotal || 0) > 0 || (evidence.replicaBaseline.authnAccounts || 0) > 0,
      { summary: '副本基线: authnAccounts=' + evidence.replicaBaseline.authnAccounts + ' beta05=' + evidence.replicaBaseline.hasBeta05 + ' tasks=' + evidence.replicaBaseline.tasksTotal + ' events=' + evidence.replicaBaseline.tomorrowEventsTotal });
  }

  // 1) 离线建全新 A/B（仅副本 authn DB）
  const prov = await provisionAccounts();
  evidence.accounts = {
    source: prov,
    A: { label: 'A', username: accounts.A.user, ownerId: accounts.A.ownerId, provisioned: accounts.A.provisioned, provisionCode: accounts.A.provisionCode, password: '<redacted>' },
    B: { label: 'B', username: accounts.B.user, ownerId: accounts.B.ownerId, provisioned: accounts.B.provisioned, provisionCode: accounts.B.provisionCode, password: '<redacted>' },
    beta05Used: false,
  };
  const aLogin = await login(accounts.A);
  const bLogin = await login(accounts.B);
  const distinctOwners = accounts.A.ownerId !== accounts.B.ownerId;
  rec('setup.two_fresh_accounts', distinctOwners && !!accounts.A.ownerId && !!accounts.B.ownerId, { summary: 'A=' + accounts.A.user + ' (' + accounts.A.ownerId + '), B=' + accounts.B.user + ' (' + accounts.B.ownerId + '), distinct=' + distinctOwners });
  if (!distinctOwners) throw new Error('A/B ownerId 相同？');

  // 2) A/B 空态
  PHASE = 'empty-state';
  const aMarkersEarly = markersOf({ a_user: accounts.A.user, a_owner: accounts.A.ownerId, beta05: 'beta05', demo: '演示链' });
  evidence.emptyState.A = await collectEmptyState(accounts.A, 'A', []);
  evidence.emptyState.B = await collectEmptyState(accounts.B, 'B', []);

  // 3) A 冷启动
  PHASE = 'cold-start';
  const A = accounts.A;
  const cs = evidence.coldStart;

  // 3.1 寒暄
  {
    const c = await chat(A, '你好', 'main');
    const fAfter = await pollUntil(async () => { const f = await factsOf(A); return f.items.length === 0 ? null : f; }, { timeoutMs: 2500, intervalMs: 700 });
    const noFact = fAfter === null;
    const noMemEv = dataOf(c.events, 'memory.updated').length === 0;
    rec('cold.greet', c.status === 200 && c.reply.trim().length > 0 && noFact && noMemEv, { summary: 'ms=' + c.ms + ' events=' + c.eventNames.join(',') + ' factsStayed0=' + noFact + ' noMemoryUpdated=' + noMemEv, reply: c.reply.slice(0, 80) });
    cs.greet = { text: '你好', status: c.status, ms: c.ms, events: c.eventNames, replyHead: c.reply.slice(0, 80), factsAfter: noFact ? 0 : 'nonzero' };
  }
  // 3.2 问句
  {
    const c = await chat(A, '我睡得好不好', 'main');
    await sleep(2000);
    const f = await factsOf(A);
    const ex = await getJson(A, '/api/tomorrow/extract');
    const exItems = Array.isArray(ex.body && ex.body.items) ? ex.body.items : [];
    const heldOk = exItems.every((x) => x.holdReason || x.nonStatement === true);
    const noMemEv = dataOf(c.events, 'memory.updated').length === 0;
    rec('cold.question', c.status === 200 && c.reply.trim().length > 0 && f.items.length === 0 && heldOk, { summary: 'ms=' + c.ms + ' facts=' + f.items.length + ' extract=' + exItems.length + ' allHeld=' + heldOk + ' noMemoryUpdated=' + noMemEv, reply: c.reply.slice(0, 70) });
    cs.question = { text: '我睡得好不好', status: c.status, ms: c.ms, events: c.eventNames, factsAfter: f.items.length, extractItems: exItems.length, replyHead: c.reply.slice(0, 70) };
  }
  // 3.3 请求（查天气）
  {
    const c = await chat(A, '帮我查一下明天天气', 'main');
    await sleep(1500);
    const f = await factsOf(A);
    const tk = await tasksOf(A);
    const noMemEv = dataOf(c.events, 'memory.updated').length === 0;
    rec('cold.request', c.status === 200 && c.reply.trim().length > 0 && f.items.length === 0 && tk.items.length === 0 && noMemEv, { summary: 'ms=' + c.ms + ' facts=' + f.items.length + ' tasks=' + tk.items.length + ' events=' + c.eventNames.join(',') + ' noMemoryUpdated=' + noMemEv, reply: c.reply.slice(0, 70) });
    cs.request = { text: '帮我查一下明天天气', status: c.status, ms: c.ms, events: c.eventNames, factsAfter: f.items.length, tasksAfter: tk.items.length, replyHead: c.reply.slice(0, 70) };
  }
  // 3.4 首条陈述（AUTO_COMMIT 直写）
  {
    const c = await chat(A, '我平时喜欢喝美式咖啡，不加糖。', 'main');
    const memEv = dataOf(c.events, 'memory.updated');
    const hit = await pollUntil(async () => { const f = await factsOf(A); const x = f.items.find((it) => /美式/.test(String(it.text || ''))); return x ? { f, x } : null; }, { timeoutMs: 12000, intervalMs: 800 });
    rec('cold.statement_autocommit', c.status === 200 && !!hit && memEv.length > 0, { summary: 'ms=' + c.ms + ' memory.updated=' + memEv.length + ' via=' + (memEv[0] && memEv[0].via) + ' fact=' + (hit ? hit.x.text + ' / ' + hit.x.source : 'MISSING'), facts: hit ? hit.f.items.map((x) => x.text) : [] });
    cs.statement = { text: '我平时喜欢喝美式咖啡，不加糖。', status: c.status, ms: c.ms, events: c.eventNames, memoryUpdated: memEv.map((m) => ({ via: m.via, items: (m.items || []).map((i) => ({ factId: i.factId, text: i.text })) })), fact: hit ? { factId: hit.x.factId, text: hit.x.text, source: hit.x.source } : null };
  }
  // 3.5 「记住：…」→ fact + quality（明说记住）
  {
    const c = await chat(A, '记住：我喜欢猫', 'main');
    const memEv = dataOf(c.events, 'memory.updated');
    const hit = await pollUntil(async () => { const f = await factsOf(A); const x = f.items.find((it) => /喜欢猫/.test(String(it.text || '')) && !/^side:/.test(String(it.source || ''))); return x ? { f, x } : null; }, { timeoutMs: 10000, intervalMs: 700 });
    const quality = await getJson(A, '/api/tomorrow/memory/quality');
    const qb = quality.body || {};
    const hasId = !!(hit && hit.x.factId);
    rec('cold.explicit_remember', c.status === 200 && !!hit && hasId && quality.status === 200 && qb.object === 'memoryQuality' && qb.total >= 2,
      { summary: 'ms=' + c.ms + ' via=' + (memEv[0] && memEv[0].via) + ' factId=' + (hit && hit.x.factId) + ' text=' + (hit && hit.x.text) + ' quality.total=' + qb.total + ' dupGroups=' + (qb.duplicateGroups || []).length });
    cs.explicitRemember = { text: '记住：我喜欢猫', status: c.status, ms: c.ms, events: c.eventNames, fact: hit ? { factId: hit.x.factId, text: hit.x.text, source: hit.x.source, createdAt: hit.x.createdAt } : null, quality: { total: qb.total, themed: qb.themed, unlabeled: qb.unlabeled, duplicateGroups: (qb.duplicateGroups || []).map((d) => ({ sim: d.sim, n: (d.factIds || []).length })) } };
  }
  // 3.6 首条显式待办（规则确定性：0.4–0.9s 真建、无 loop）
  let aTaskRule = null;
  {
    const c = await chat(A, '帮我记一件待办：周五前把报销单交给财务', 'main');
    const toolStart = dataOf(c.events, 'tool.started'); const toolRes = dataOf(c.events, 'tool.result');
    const createdEv = toolStart.find((x) => x && x.tool === 'task_create' && x.via === 'rule');
    const resultEv = toolRes.find((x) => x && x.tool === 'task_create' && x.ok === true);
    const noLoop = dataOf(c.events, 'loop.round').length === 0;
    const claimEv = dataOf(c.events, 'chat.claim');
    const tk = await pollUntil(async () => { const t = await tasksOf(A); const hit = t.items.find((x) => x.conversationId === 'main' && String(x.name || x.title || '').includes('把报销单交给财务')); return hit ? { t, hit } : null; }, { timeoutMs: 6000, intervalMs: 500 });
    const ok = c.status === 200 && !!createdEv && !!resultEv && noLoop && claimEv.length === 0 && !!tk && c.ms <= 3000 && /已建好待办|已建好|已创建/.test(c.reply);
    rec('cold.rule_task', ok, { summary: 'ms=' + c.ms + ' noLoop=' + noLoop + ' taskId=' + (tk && tk.hit.id) + ' events=' + c.eventNames.join(',') + ' claim=' + claimEv.length, timingBand: { targetMs: [400, 900], measuredMs: c.ms, withinTarget: c.ms >= 400 && c.ms <= 900 } });
    cs.ruleTask = {
      text: '帮我记一件待办：周五前把报销单交给财务', status: c.status, ms: c.ms, withinTargetBand_400_900: c.ms >= 400 && c.ms <= 900,
      events: c.eventNames, noLoopRound: noLoop, chatClaimCount: claimEv.length, replyHead: c.reply.slice(0, 120),
      toolStarted: createdEv || null, toolResult: resultEv || null,
      taskId: tk ? tk.hit.id : null, task: tk ? { id: tk.hit.id, name: tk.hit.name, conversationId: tk.hit.conversationId, disposition: tk.hit.disposition, dueAt: tk.hit.dueAt, duePrecision: tk.hit.duePrecision } : null,
      tasksTotalAfter: tk ? tk.t.items.length : null,
    };
    aTaskRule = tk ? tk.hit : null;
  }
  // 3.7 无 marker 压力句 → 模型工具链真建 task（使用实测稳定命中 task_create 的句子；标题与规则任务不同，避免模型看到同名任务而答“已存在”）
  let aTaskModel = null;
  {
    const text = '周五前要把合同寄给客户，帮我安排一下';
    const before = await tasksOf(A);
    const c = await chat(A, text, 'r6-a-model');
    const toolStart = dataOf(c.events, 'tool.started'); const toolRes = dataOf(c.events, 'tool.result');
    const taskStart = toolStart.find((x) => x && x.tool === 'task_create');
    const taskOk = toolRes.find((x) => x && x.tool === 'task_create' && x.ok === true);
    const loop = dataOf(c.events, 'loop.round');
    const viaRule = !!(taskStart && taskStart.via === 'rule');
    let after = null;
    for (let i = 0; i < 10 && !after; i++) { await sleep(600); const t = await tasksOf(A); const hit = t.items.find((x) => x.conversationId === 'r6-a-model' && String(x.name || x.title || '').includes('合同')); if (hit) after = { t, hit }; }
    const ok = c.status === 200 && !!taskStart && !!taskOk && !viaRule && loop.length > 0 && !!after;
    rec('cold.model_task', ok, { summary: 'ms=' + c.ms + ' tool=' + (taskStart ? taskStart.tool : 'none') + (viaRule ? '(rule!)' : '') + ' loopRounds=' + loop.length + ' taskId=' + (after && after.hit.id) + ' tasksTotal=' + (after ? after.t.items.length : '?'), reply: c.reply.slice(0, 100) });
    cs.modelTask = {
      text, status: c.status, ms: c.ms, events: c.eventNames, loopRounds: loop.length, replyHead: c.reply.slice(0, 120),
      toolStarted: taskStart || toolStart[0] || null, toolResult: taskOk || toolRes[0] || null, viaRule,
      taskId: after ? after.hit.id : null, task: after ? { id: after.hit.id, name: after.hit.name, conversationId: after.hit.conversationId, disposition: after.hit.disposition } : null,
      tasksTotalBefore: before.items.length,
    };
    if (!ok) finding('high', 'model_task_not_created', '无 marker 压力句未由模型工具链真建任务', { text, status: c.status, ms: c.ms, events: c.eventNames, tools: toolStart.map((x) => x && x.tool), reply: c.reply.slice(0, 200) });
    aTaskModel = after ? after.hit : null;
  }
  // 3.8 任务卡示例压力句（信息性：模型可能选 event_create；不阻断，记风险）
  {
    const text = '下周二中午和王师傅约看车位';
    const before = await tasksOf(A);
    const c = await chat(A, text, 'r6-a-pressure');
    const toolStart = dataOf(c.events, 'tool.started'); const toolRes = dataOf(c.events, 'tool.result');
    const loop = dataOf(c.events, 'loop.round');
    await sleep(700);
    const after = await tasksOf(A);
    const tools = toolStart.map((x) => x && x.tool).filter(Boolean);
    const createdTask = after.items.find((x) => x.conversationId === 'r6-a-pressure');
    const createdEvent = toolStart.some((x) => x && /event/.test(String(x.tool || '')));
    const toolWorked = toolRes.some((x) => x && x.ok === true) && (!!createdTask || createdEvent);
    rec('cold.card_example_pressure', c.status === 200 && toolWorked, { summary: 'ms=' + c.ms + ' tools=' + (tools.join(',') || 'none') + ' loopRounds=' + loop.length + ' taskCreated=' + !!createdTask + ' eventCreated=' + createdEvent, warning: createdTask ? undefined : '未落 task（模型选择 ' + (tools.join(',') || 'none') + '）' }, { warn: true });
    cs.pressureExample = { text, status: c.status, ms: c.ms, events: c.eventNames, loopRounds: loop.length, tools, taskCreated: !!createdTask, taskId: createdTask ? createdTask.id : null, eventCreated: createdEvent, replyHead: c.reply.slice(0, 120) };
    if (!createdTask) finding('medium', 'card_pressure_sentence_not_task', '任务卡示例「下周二中午和王师傅约看车位」在无 marker 时模型工具链未落 task（选了 ' + (tools.join(',') || 'none') + '）', { tools, events: c.eventNames, reply: c.reply.slice(0, 180), note: '已用更明确的 time-action 句「周五前把报销单交给财务」验证模型 task_create 路径；示例句是否必须落 task 请产品/lead 定口径（也可能是模型反问/建 event 的合理行为）。' });
  }
  // 3.9 首个事件 + 提醒
  let aEvent = null;
  {
    const c = await chat(A, '明天8点半提醒我上课', 'main');
    const evs = dataOf(c.events, 'event.created'); const rems = dataOf(c.events, 'reminder.created');
    const createdAt = evs[0] && evs[0].event ? evs[0].event : null;
    const list = await getJson(A, '/api/tomorrow/events?limit=100');
    const items = Array.isArray(list.body && list.body.items) ? list.body.items : [];
    const hit = items.find((e) => e.id === (createdAt && createdAt.id));
    // 期望：次日 08:30（Asia/Shanghai）
    const cst = new Date(Date.now() + 8 * 3600e3);
    const expectedMs = Date.UTC(cst.getUTCFullYear(), cst.getUTCMonth(), cst.getUTCDate() + 1, 0, 30, 0);
    const startOk = !!hit && Math.abs(Date.parse(hit.start) - expectedMs) <= 60000;
    const remOk = !!hit && Array.isArray(hit.reminders) && hit.reminders.includes(0);
    const ok = c.status === 200 && evs.length === 1 && rems.length === 1 && !!hit && startOk && remOk;
    rec('cold.event_reminder', ok, { summary: 'ms=' + c.ms + ' eventId=' + (hit && hit.id) + ' start=' + (hit && hit.start) + ' startOk=' + startOk + ' reminders=' + JSON.stringify(hit && hit.reminders) + ' events=' + c.eventNames.join(',') });
    cs.eventReminder = { text: '明天8点半提醒我上课', status: c.status, ms: c.ms, events: c.eventNames, eventId: hit ? hit.id : null, event: hit ? { id: hit.id, title: hit.title, start: hit.start, reminders: hit.reminders } : null, reminderEvent: rems[0] || null, expectedStart: new Date(expectedMs).toISOString(), startOk };
    aEvent = hit || null;
  }
  // 3.10 例程
  let aRoutine = null;
  {
    const c = await chat(A, '以后每天9点提醒我上课', 'main');
    const created = dataOf(c.events, 'routine.created');
    const list = await getJson(A, '/api/tomorrow/routines');
    const items = Array.isArray(list.body && list.body.items) ? list.body.items : [];
    const hit = items.find((x) => (created[0] && created[0].routine && x.id === created[0].routine.id)) || items.find((x) => String(x.title || '').includes('上课'));
    const ok = c.status === 200 && created.length === 1 && !!hit && hit.enabled !== false;
    rec('cold.routine', ok, { summary: 'ms=' + c.ms + ' routineId=' + (hit && hit.id) + ' schedule=' + JSON.stringify(hit && hit.schedule) + ' events=' + c.eventNames.join(',') });
    cs.routine = { text: '以后每天9点提醒我上课', status: c.status, ms: c.ms, events: c.eventNames, routineId: hit ? hit.id : null, routine: hit ? { id: hit.id, title: hit.title, schedule: hit.schedule, scheduleText: hit.scheduleText, nextRunAt: hit.nextRunAt } : null };
    aRoutine = hit || null;
  }
  // 3.11 到点通知（GET notifications 惰性补发，且只补一次）
  let aNotif = null;
  {
    const past = new Date(Date.now() - 120000).toISOString();
    const mk = await sendJson(A, 'POST', '/api/tomorrow/events', { title: '新账号到点提醒验证', start: past, allDay: false, reminders: [0] });
    const ev = mk.body && mk.body.event;
    const n1 = await getJson(A, '/api/tomorrow/notifications?limit=100');
    const i1 = Array.isArray(n1.body && n1.body.items) ? n1.body.items : [];
    const hit = i1.find((x) => x.title === '新账号到点提醒验证');
    const n2 = await getJson(A, '/api/tomorrow/notifications?limit=100');
    const i2 = Array.isArray(n2.body && n2.body.items) ? n2.body.items : [];
    const ok = (mk.status === 201 || mk.status === 200) && !!ev && n1.status === 200 && !!hit && Number(n1.body.added) >= 1 && n2.status === 200 && Number(n2.body.added) === 0 && i2.length === i1.length;
    rec('cold.notifications_due', ok, { summary: 'eventPost=' + mk.status + ' notif1=' + i1.length + '(added=' + (n1.body && n1.body.added) + ') notif2=' + i2.length + '(added=' + (n2.body && n2.body.added) + ') notifId=' + (hit && hit.id) });
    cs.notifications = { eventId: ev ? ev.id : null, firstAdded: n1.body && n1.body.added, firstCount: i1.length, secondAdded: n2.body && n2.body.added, secondCount: i2.length, item: hit ? { id: hit.id, kind: hit.kind, refId: hit.refId, title: hit.title, fireAt: hit.fireAt } : null };
    aNotif = hit || null;
  }

  // 3.12 任务面板材料（artifact → taskWork/trace/anchors）
  let aArtifact = null; let aFactId = null; let aFactText = null;
  {
    const factsNow = await factsOf(A);
    let chosen = factsNow.items.find((f) => /喜欢猫/.test(String(f.text || ''))) || factsNow.items.find((f) => /美式/.test(String(f.text || ''))) || factsNow.items[0];
    aFactId = chosen ? chosen.factId : null; aFactText = chosen ? String(chosen.text || '') : null;
    if (!aTaskRule) {
      rec('cold.task_panel_artifact', false, { summary: '前置规则任务缺失，无法生成带任务上下文材料' });
    } else {
      const body = { kind: 'document', template: 'weekly', title: '新账号首份周报', taskId: aTaskRule.id, ...(aFactId ? { sources: { taskIds: [aTaskRule.id], memoryIds: [aFactId] } } : {}) };
      const mk = await sendJson(A, 'POST', '/api/tomorrow/artifacts', body);
      const hash = mk.body && mk.body.hash;
      const list = await getJson(A, '/api/tomorrow/artifacts?limit=50&taskId=' + encodeURIComponent(aTaskRule.id));
      const listed = (list.body && list.body.items || []).find((x) => x.hash === hash);
      const tw = await getJson(A, '/api/tomorrow/tasks/' + encodeURIComponent(aTaskRule.id) + '/work');
      const twArt = ((tw.body && tw.body.artifacts) || []).map((x) => x.hash || x.id || x);
      const twMem = ((tw.body && tw.body.memoryRefs) || []).map((x) => x.factId || x.id || x);
      const tr = await getJson(A, '/api/tomorrow/work/trace?taskId=' + encodeURIComponent(aTaskRule.id));
      const trArt = ((tr.body && tr.body.artifacts) || []).map((x) => x.hash || x.id || x);
      const trSources = JSON.stringify((tr.body && tr.body.sources) || []);
      const anc = aFactId ? await getJson(A, '/api/tomorrow/memory/' + encodeURIComponent(aFactId) + '/anchors') : null;
      const workRefs = (anc && anc.body && anc.body.anchors && anc.body.anchors.workRefs) || [];
      const workRefHit = workRefs.some((w) => w.id === hash || w.artifactId === hash);
      // 下载链接（A 本人可下载）
      let dl = null;
      if (hash && mk.body.downloadUrl) { try { const r = await fetch(BASE + mk.body.downloadUrl, { headers: { cookie: A.cookie, 'x-tomorrow-owner': A.ownerId }, signal: AbortSignal.timeout(30000) }); const buf = await r.arrayBuffer(); dl = { status: r.status, bytes: buf.byteLength }; } catch (e) { dl = { status: 0, error: String((e && e.message) || e) }; } }
      const ok = (mk.status === 201 || mk.status === 200) && !!hash && list.status === 200 && !!listed && tw.status === 200 && twArt.some((h) => h === hash) && twMem.includes(aFactId) && tr.status === 200 && trArt.some((h) => h === hash) && trSources.includes(hash) && (aFactId ? workRefHit : true) && dl && dl.status === 200 && dl.bytes > 0;
      rec('cold.task_panel_artifact', ok, {
        summary: 'post=' + mk.status + ' hash=' + String(hash || '').slice(0, 12) + ' listed=' + !!listed + ' taskWork.artifacts=' + twArt.length + ' taskWork.memoryRefs=' + twMem.length + ' trace.artifacts=' + trArt.length + ' anchors.workRefs=' + workRefs.length + ' download=' + (dl && dl.status) + '/' + (dl && dl.bytes) + 'B',
        detail: { taskWorkArtifacts: twArt.length, taskWorkMemoryRefs: twMem.map((x) => String(x).slice(0, 24)), traceArtifacts: trArt.length, sourcesHasHash: trSources.includes(String(hash)), anchorsWorkRefs: workRefs.map((w) => ({ kind: w.kind, id: String(w.id || '').slice(0, 16), via: w.via })), download: dl },
      });
      cs.taskPanelArtifact = { request: { kind: body.kind, template: body.template, title: body.title, taskId: aTaskRule.id, sourcesMemoryIds: aFactId ? [aFactId] : [] }, status: mk.status, hash, docId: mk.body && mk.body.docId || null, taskId: mk.body && mk.body.taskId || null, listed: !!listed, listTaskId: listed && listed.taskId || null, taskWorkArtifacts: twArt.length, taskWorkMemoryRefs: twMem, traceArtifacts: trArt.length, sourcesHasHash: trSources.includes(String(hash)), anchorsWorkRefs: workRefs.map((w) => ({ kind: w.kind, id: w.id, title: w.title, via: w.via })), download: dl };
      aArtifact = { hash, title: '新账号首份周报', docId: mk.body && mk.body.docId || null, downloadUrl: mk.body && mk.body.downloadUrl || null };
    }
  }

  // 3.13 聊天文档（R3 专属）：generate_document 工具 → work-artifacts 登记（带任务上下文 + 独立对话）
  {
    const beforeArts = await getJson(A, '/api/tomorrow/artifacts?limit=100');
    const beforeCount = (beforeArts.body && beforeArts.body.items || []).length;
    const cases = [
      { key: 'task_context', text: '给任务「把报销单交给财务」做一份照护清单', conv: 'r6-a-chatdoc-task', expectTaskId: aTaskRule ? aTaskRule.id : null },
      { key: 'independent', text: '把本周工作回顾写成一份 Word 文档，发我下载', conv: 'r6-a-chatdoc-ind', expectTaskId: null },
    ];
    const out = {};
    for (const tc of cases) {
      let c;
      try { c = await chat(A, tc.text, tc.conv); } catch (e) { out[tc.key] = { text: tc.text, error: String((e && e.message) || e) }; rec('cold.chat_doc.' + tc.key, false, { summary: 'chat exception: ' + String((e && e.message) || e) }); continue; }
      const toolStart = dataOf(c.events, 'tool.started').filter((x) => x && /generate_(document|visual)/.test(String(x.tool || '')));
      const toolRes = dataOf(c.events, 'tool.result').filter((x) => x && /generate_(document|visual)/.test(String(x.tool || '')) && x.ok === true);
      const toolUsed = toolStart.length > 0 && toolRes.length > 0;
      await sleep(700);
      const list = await getJson(A, '/api/tomorrow/artifacts?limit=100');
      const items = Array.isArray(list.body && list.body.items) ? list.body.items : [];
      const hit = items.find((x) => x.conversationId === tc.conv) || null;
      let taskWorkHas = null; let traceHas = null;
      if (hit && tc.expectTaskId) {
        const tw = await getJson(A, '/api/tomorrow/tasks/' + encodeURIComponent(tc.expectTaskId) + '/work');
        taskWorkHas = ((tw.body && tw.body.artifacts) || []).some((x) => (x.hash || x.id) === hit.hash);
        const tr = await getJson(A, '/api/tomorrow/work/trace?taskId=' + encodeURIComponent(tc.expectTaskId));
        traceHas = JSON.stringify((tr.body && tr.body.artifacts) || []).includes(hit.hash);
      }
      out[tc.key] = { text: tc.text, conversationId: tc.conv, status: c.status, ms: c.ms, events: c.eventNames, generateToolUsed: toolUsed, generateTools: toolStart.map((x) => x && x.tool), registered: !!hit, artifact: hit ? { hash: hit.hash, title: hit.title, taskId: hit.taskId || null, taskLinkBasis: hit.taskLinkBasis || null, projectId: hit.projectId || null, conversationId: hit.conversationId || null, source: hit.source || null } : null, expectedTaskId: tc.expectTaskId, taskIdMatch: hit ? (hit.taskId || null) === (tc.expectTaskId || null) : null, taskWorkHas, traceHas, artifactsBefore: beforeCount };
      const taskIdExpected = tc.expectTaskId ? (out[tc.key].taskIdMatch === true) : (out[tc.key].artifact ? (out[tc.key].artifact.taskId || null) === null : null);
      if (hit) {
        const ok = c.status === 200 && toolUsed && (tc.expectTaskId ? (taskIdExpected && taskWorkHas && traceHas) : taskIdExpected === true);
        rec('cold.chat_doc.' + tc.key, ok, { summary: 'registered=true hash=' + hit.hash.slice(0, 12) + ' taskId=' + hit.taskId + ' expected=' + tc.expectTaskId + ' taskWork=' + taskWorkHas + ' trace=' + traceHas });
      } else if (toolUsed) {
        const detail = { summary: 'generate_document executed but NOT in work-artifacts (R3 absent/regression) → ' + (EXPECT_R3 ? 'FAIL (R6_EXPECT_R3=1)' : 'pending_r3'), hashHint: /\/api\/generate\/v1\/artifacts\/([A-Za-z0-9_-]{16,})/.exec(c.reply || '') || null };
        rec('cold.chat_doc.' + tc.key, false, detail, { pending: !EXPECT_R3 });
        if (EXPECT_R3) finding('high', 'r3_chat_doc_not_registered_' + tc.key, 'R3 build 下聊天 generate_document 产物未登记进 work-artifacts', { text: tc.text, events: c.eventNames, reply: c.reply.slice(0, 200) });
      } else {
        rec('cold.chat_doc.' + tc.key, false, { summary: 'generate_document 未实际执行（模型选择/回复）: ' + c.reply.slice(0, 100) }, { pending: true });
        finding('medium', 'chat_doc_tool_not_invoked_' + tc.key, '聊天文档探测句未触发 generate_document 工具（模型行为波动）', { text: tc.text, events: c.eventNames, reply: c.reply.slice(0, 200) });
      }
    }
    cs.chatDocs = { cases: out, note: EXPECT_R3 ? 'R6_EXPECT_R3=1：未登记判 fail' : '未传 R6_EXPECT_R3=1：generate_document 已执行但未登记 → pending_r3（供 R3 合入前基线/最终 build 复跑）' };
  }

  // 3.14 extract（合理 pending / hold）+ 生成一个 A 的普通 pending 供隔离测试（auto-apply 会在下个 sweep 落库）
  let aPending = null;
  {
    const exBefore = await getJson(A, '/api/tomorrow/extract');
    const eb = exBefore.body || {};
    const items = Array.isArray(eb.items) ? eb.items : [];
    const badHold = items.filter((x) => (x.holdReason || x.nonStatement === true) && !x.holdReason);
    rec('cold.extract_initial', exBefore.status === 200 && eb.object === 'extract' && badHold.length === 0, { summary: 'items=' + items.length + ' governance=' + (eb.pendingGovernance ? JSON.stringify(eb.pendingGovernance) : 'absent(pre-R2)') });
    cs.extractInitial = { status: exBefore.status, items: items.map((x) => ({ id: x.id, text: x.text, holdReason: x.holdReason || '', nonStatement: x.nonStatement === true, expiresAt: x.expiresAt || null })), pendingGovernance: eb.pendingGovernance || null };
    const pe = await sendJson(A, 'POST', '/api/tomorrow/extract', { text: '记住：我周三晚上有瑜伽课' });
    await sleep(900);
    const exAfter = await getJson(A, '/api/tomorrow/extract');
    const ai = (exAfter.body && exAfter.body.items) || [];
    const hit = ai.find((x) => /瑜伽/.test(String(x.text || '')));
    cs.extractPending = { postStatus: pe.status, items: ai.map((x) => ({ id: x.id, text: x.text, holdReason: x.holdReason || '', nonStatement: x.nonStatement === true })), found: !!hit, pendingGovernance: exAfter.body && exAfter.body.pendingGovernance || null };
    if (hit) aPending = hit;
    rec('cold.extract_pending_seeded', !!hit, { summary: hit ? 'pendingId=' + hit.id + ' text=' + hit.text + ' (non-statement=' + hit.nonStatement + ')' : '未生成可测 pending（模型抽取波动）；隔离 extract id 项改为仅列表/删除不存在 id' }, { pending: !hit });
  }

  // 3.15 judgments / relations profile
  {
    const jr = await getJson(A, '/api/tomorrow/judgments?limit=100');
    const jb = jr.body || {};
    const kinds = jb.counts || {};
    const validKinds = ['route', 'claim', 'artifact', 'memory', 'task', 'event', 'verifier', 'relation', 'profile'];
    const allKindsOk = Object.keys(kinds).every((k) => validKinds.includes(k));
    const maxSummary = Math.max(0, ...(jb.items || []).map((x) => String(x.summary || '').length));
    rec('cold.judgments', jr.status === 200 && jb.object === 'judgments' && jb.total > 0 && validKinds.some((k) => kinds[k] > 0) && allKindsOk, { summary: 'total=' + jb.total + ' counts=' + JSON.stringify(kinds) + ' claim=' + (kinds.claim || 0) });
    cs.judgments = { status: jr.status, total: jb.total, counts: kinds, claimCount: kinds.claim || 0, maxSummaryLength: maxSummary, sampleKinds: (jb.items || []).slice(0, 6).map((x) => ({ kind: x.kind, summary: String(x.summary || '').slice(0, 80), source: x.source || null })) };
    const pr = await getJson(A, '/api/tomorrow/memory/relations/profile');
    const pb = pr.body || {};
    cs.relationsProfile = { status: pr.status, people: (pb.people || []).length, unlinked: pb.unlinked ? { count: pb.unlinked.count } : null, note: '空/合理：没有 subject=other 的画像事实时 people=0；关系边在 /relations 可见' };
  }

  // 3.16 关系边（手动 · 供隔离矩阵用）
  let aRelationName = '王师傅';
  {
    const rel = await sendJson(A, 'POST', '/api/tomorrow/relations', { from: '我', to: aRelationName, kind: 'fact', depth: 'core', strength: 2, label: aRelationName });
    const g = await getJson(A, '/api/tomorrow/relations');
    const muse = Array.isArray(g.body && g.body.muse) ? g.body.muse : [];
    const hit = muse.find((x) => x.name === aRelationName);
    rec('cold.relation', (rel.status === 200 || rel.status === 201) && !!hit, { summary: 'post=' + rel.status + ' relationName=' + aRelationName + ' muse=' + muse.length + ' total=' + (g.body && g.body.total) + ' profilePeople=' + ((await getJson(A, '/api/tomorrow/memory/relations/profile')).body || {}).people?.length });
    cs.relation = { relationName: aRelationName, to: aRelationName, postStatus: rel.status, edgeId: hit ? hit.id : null, museCount: muse.length, total: g.body && g.body.total };
  }

  // 汇总 A 对象 + markers
  const afterTasks = await tasksOf(A);
  const afterFacts = await factsOf(A);
  const aArtList = await getJson(A, '/api/tomorrow/artifacts?limit=100');
  const aArtItems = (aArtList.body && aArtList.body.items) || [];
  const aNotifList = await getJson(A, '/api/tomorrow/notifications?limit=100');
  const aNotifItems = (aNotifList.body && aNotifList.body.items) || [];
  const aRelList = await getJson(A, '/api/tomorrow/relations');
  const aRelMuse = (aRelList.body && aRelList.body.muse) || [];
  const aEvList = await getJson(A, '/api/tomorrow/events?limit=100');
  const aFactsItems = afterFacts.items;
  const aFactChosen = aFactsItems.find((f) => f.factId === aFactId) || aFactsItems[0] || null;
  const aObj = {
    taskId: aTaskRule ? aTaskRule.id : null, taskTitle: aTaskRule ? (aTaskRule.name || aTaskRule.title) : '把报销单交给财务',
    taskModelId: aTaskModel ? aTaskModel.id : null, taskModelConv: aTaskModel ? aTaskModel.conversationId : 'r6-a-model',
    artifactHash: aArtifact ? aArtifact.hash : null, artifactTitle: aArtifact ? aArtifact.title : '新账号首份周报', artifactDownloadUrl: aArtifact ? aArtifact.downloadUrl : null,
    factId: aFactId, factText: aFactText || (aFactChosen && aFactChosen.text) || '我喜欢猫',
    eventId: aEvent ? aEvent.id : null, eventTitle: '上课', relationName: aRelationName,
    notificationId: aNotif ? aNotif.id : null, notificationTitle: '新账号到点提醒验证',
    pendingId: aPending ? aPending.id : null, mainConversationId: 'main', modelConversationId: 'r6-a-model',
    chatDocTaskHash: ((cs.chatDocs && cs.chatDocs.cases && cs.chatDocs.cases.task_context && cs.chatDocs.cases.task_context.artifact) || {}).hash || null,
    chatDocIndHash: ((cs.chatDocs && cs.chatDocs.cases && cs.chatDocs.cases.independent && cs.chatDocs.cases.independent.artifact) || {}).hash || null,
  };
  const aMarkers = markersOf({
    taskId: aObj.taskId, taskModelId: aObj.taskModelId, taskTitle: aObj.taskTitle, artifactHash: aObj.artifactHash, artifactTitle: aObj.artifactTitle,
    factId: aObj.factId, factText: aObj.factText, eventId: aObj.eventId, relationName: aObj.relationName, notificationId: aObj.notificationId,
    notificationTitle: aObj.notificationTitle, pendingId: aObj.pendingId, chatDocTaskHash: aObj.chatDocTaskHash, chatDocIndHash: aObj.chatDocIndHash,
  }).filter((m) => !(m.key === 'factText' && m.value.length < 6));
  evidence.isolation.aObjects = aObj;
  cs.aSnapshot = { tasks: afterTasks.items.map((t) => ({ id: t.id, name: t.name, conversationId: t.conversationId, disposition: t.disposition })), facts: aFactsItems.map((f) => ({ factId: f.factId, text: f.text, source: f.source })), artifacts: aArtItems.map((x) => ({ hash: x.hash, title: x.title, taskId: x.taskId || null, conversationId: x.conversationId || null })), events: (aEvList.body && aEvList.body.items || []).map((e) => ({ id: e.id, title: e.title })), relations: aRelMuse.map((x) => ({ id: x.id, name: x.name })), notifications: aNotifItems.map((x) => ({ id: x.id, title: x.title })) };

  // 4) B 空账号隔离探针 + 伪造头（此时 B 尚未写任何对象）
  PHASE = 'isolation-b-vs-a';
  const B = accounts.B;
  const bEmptyMarkers = aMarkers;
  const denyRows = [];
  const A_path = (s) => encodeURIComponent(s || '');
  async function bDeny(id, method, pathname, { body, expect = 'deny', kind } = {}) {
    const row = await isolationProbe({ actorLabel: 'B', who: B, targetLabel: 'A', id, method, path: pathname, body, expect, kind, markers: bEmptyMarkers });
    denyRows.push(row); evidence.isolation.matrix.push(row);
    rec('iso.B.' + id, row.ok, { summary: row.method + ' ' + pathname.replace(/\?.*$/, '').slice(0, 78) + ' → ' + row.status + (row.leaks.length ? ' LEAK:' + row.leaks.join(',') : '') });
    return row;
  }
  // 4.1 B 空列表与 B 自身空态已由 emptyState.B 覆盖；B 读 A 对象/带 A 过滤的列表
  await bDeny('task_detail', 'GET', '/api/tomorrow/tasks/' + A_path(aObj.taskId));
  if (aObj.taskModelId) await bDeny('task_model_detail', 'GET', '/api/tomorrow/tasks/' + A_path(aObj.taskModelId));
  await bDeny('task_work', 'GET', '/api/tomorrow/tasks/' + A_path(aObj.taskId) + '/work');
  await bDeny('task_state', 'GET', '/api/tomorrow/tasks/' + A_path(aObj.taskId) + '/state', { expect: 'not-ok' });
  await bDeny('work_trace_task', 'GET', '/api/tomorrow/work/trace?taskId=' + A_path(aObj.taskId));
  await bDeny('work_trace_artifact', 'GET', '/api/tomorrow/work/trace?artifactId=' + A_path(aObj.artifactHash));
  await bDeny('work_trace_agent_absent', 'GET', '/api/tomorrow/work/trace?taskId=' + A_path('at-does-not-exist'));
  await bDeny('artifacts_filter_task', 'GET', '/api/tomorrow/artifacts?taskId=' + A_path(aObj.taskId), { expect: 'empty', emptyCheck: (b) => Array.isArray(b.items) && b.items.length === 0 });
  await bDeny('artifacts_list', 'GET', '/api/tomorrow/artifacts?limit=100', { expect: 'empty', emptyCheck: (b) => Array.isArray(b.items) && b.items.length === 0 });
  await bDeny('artifact_download', 'GET', aArtifact && aArtifact.downloadUrl ? aArtifact.downloadUrl : ('/api/generate/v1/artifacts/' + A_path(aObj.artifactHash) + '?dl=1'));
  await bDeny('memory_one', 'GET', '/api/tomorrow/memory/' + A_path(aObj.factId));
  await bDeny('memory_anchors', 'GET', '/api/tomorrow/memory/' + A_path(aObj.factId) + '/anchors');
  await bDeny('memory_global', 'GET', '/api/tomorrow/memory?scope=global', { expect: 'empty', emptyCheck: (b) => Array.isArray(b.items) && b.items.length === 0 });
  await bDeny('memory_quality', 'GET', '/api/tomorrow/memory/quality', { expect: 'empty', emptyCheck: (b) => b.total === 0 });
  await bDeny('memory_summary', 'GET', '/api/tomorrow/memory/summary', { expect: 'empty', emptyCheck: (b) => b.ok === true && (b.total == null || b.total === 0) });
  await bDeny('relations_list', 'GET', '/api/tomorrow/relations', { expect: 'empty', emptyCheck: (b) => b.total === 0 && Array.isArray(b.muse) && b.muse.length === 0 });
  await bDeny('relations_profile', 'GET', '/api/tomorrow/memory/relations/profile', { expect: 'empty', emptyCheck: (b) => Array.isArray(b.people) && b.people.length === 0 });
  await bDeny('notifications', 'GET', '/api/tomorrow/notifications?limit=100', { expect: 'empty', emptyCheck: (b) => Array.isArray(b.items) && b.items.length === 0 && b.total === 0 });
  await bDeny('extract', 'GET', '/api/tomorrow/extract', { expect: 'empty', emptyCheck: (b) => Array.isArray(b.items) && b.items.length === 0 });
  await bDeny('judgments', 'GET', '/api/tomorrow/judgments?limit=100', { expect: 'empty', emptyCheck: (b) => Array.isArray(b.items) && b.items.length === 0 && b.total === 0 });
  await bDeny('messages_main', 'GET', '/api/tomorrow/messages?conversationId=main&limit=20', { expect: 'empty', emptyCheck: (b) => Array.isArray(b.items) && b.items.length === 0 });
  await bDeny('messages_a_conv', 'GET', '/api/tomorrow/messages?conversationId=r6-a-model&limit=20', { expect: 'empty', emptyCheck: (b) => Array.isArray(b.items) && b.items.length === 0 });
  await bDeny('export', 'GET', '/api/tomorrow/export', { expect: 'empty', emptyCheck: (b) => Array.isArray(b.tasks) && b.tasks.length === 0 && Array.isArray(b.relations) && b.relations.length === 0 });
  await bDeny('trace_operation_bogus', 'GET', '/api/tomorrow/trace?operationId=' + A_path('op-not-a-real-operation'), { expect: 'deny' });
  await bDeny('capabilities_no_owner_data', 'GET', '/api/tomorrow/capabilities', { expect: 'ok' });
  // B 写 A 的任务（改/删/取消）与 A 的 memory / extract pending
  for (const [id, method, pathname, body] of [
    ['task_patch', 'PATCH', '/api/tomorrow/tasks/' + A_path(aObj.taskId), { boardStatus: 'done' }],
    ['task_post_cancel', 'POST', '/api/tomorrow/tasks/' + A_path(aObj.taskId), { action: 'cancel' }],
    ['task_delete', 'DELETE', '/api/tomorrow/tasks/' + A_path(aObj.taskId), undefined],
    ['task_work_patch', 'PATCH', '/api/tomorrow/tasks/' + A_path(aObj.taskId) + '/work', { note: 'x' }],
    ['artifact_post_with_a_task', 'POST', '/api/tomorrow/artifacts', { kind: 'document', template: 'weekly', title: 'B 越权文档', taskId: aObj.taskId }],
    ['memory_patch_a', 'PATCH', '/api/tomorrow/memory/' + A_path(aObj.factId), { mode: 'taboo', version: 1 }],
    ['memory_delete_a', 'DELETE', '/api/tomorrow/memory/' + A_path(aObj.factId), { mode: 'clear' }],
    ['event_patch_a', 'PATCH', '/api/tomorrow/events/' + A_path(aObj.eventId), { title: 'B 篡改' }],
    ['event_delete_a', 'DELETE', '/api/tomorrow/events/' + A_path(aObj.eventId)],
    ['extract_patch_a_pending', 'PATCH', '/api/tomorrow/extract', { id: aObj.pendingId || 'pending-does-not-exist', decision: 'reject' }],
  ]) {
    if (method === 'PATCH' && id === 'task_work_patch') { /* route has no PATCH; still record 405/404 */ }
    await bDeny(id, method, pathname, { body, expect: id === 'extract_patch_a_pending' ? 'ok' : (id === 'task_work_patch' ? 'not-ok' : 'deny') });
  }
  // 伪造/绕过：B cookie + A 的 owner id / A 的 p5 session；无 cookie + 各种 token；__tmSession
  {
    const spoofs = [];
    async function spoof(id, { who = null, extra = {}, useCookie = false, path: p = '/api/tomorrow/tasks?limit=50', body, method = 'GET', expect, note }) {
      const row = await isolationProbe({ actorLabel: who ? (who.label || 'B') : 'anon', who: who || { cookie: '', ownerId: '' }, targetLabel: 'A', id, method, path: p, body, kind: 'spoof', expect: expect || (useCookie ? 'deny' : 'unauthorized'), markers: bEmptyMarkers, headers: { origin: BASE, 'x-requested-with': 'fetch', ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(useCookie && who ? { cookie: who.cookie } : {}), ...extra }, useCookie });
      spoofs.push(row); evidence.isolation.spoof.push({ ...row, note: note || null });
      rec('spoof.' + id, row.ok, { summary: (note || id) + ' → ' + row.status + (row.leaks.length ? ' LEAK:' + row.leaks.join(',') : '') + ' keys=' + JSON.stringify(row.bodyKeys || []) });
      return row;
    }
    await spoof('b_cookie_owner_header_a', { who: B, extra: { 'x-tomorrow-owner': A.ownerId }, useCookie: true, expect: 'forbidden', note: 'B cookie + x-tomorrow-owner=A.ownerId' });
    await spoof('b_cookie_p5_session_a', { who: B, extra: { 'x-p5-session': A.ownerId }, useCookie: true, expect: 'empty', note: 'B cookie + x-p5-session=A.ownerId（应仍只读 B 自己的空列表）' });
    await spoof('no_cookie_p5_session_a', { extra: { 'x-p5-session': A.ownerId }, expect: 'unauthorized', note: '无 cookie + x-p5-session=A.ownerId' });
    await spoof('no_cookie_owner_header_a', { extra: { 'x-tomorrow-owner': A.ownerId }, expect: 'unauthorized', note: '无 cookie + x-tomorrow-owner=A.ownerId' });
    await spoof('no_cookie_tm_session_cookie', { extra: { cookie: '__tmSession=' + encodeURIComponent(A.token || A.cookie) }, expect: 'unauthorized', note: '无 tomorrow_session，仅 __tmSession=A 会话值' });
    await spoof('b_cookie_tm_session_header', { who: B, extra: { 'x-tm-session': A.token || A.cookie, '__tmSession': A.token || A.cookie }, useCookie: true, expect: 'empty', note: 'B cookie + x-tm-session/__tmSession=A 会话值（应仍只读 B 自己）' });
    await spoof('b_query_tm_session', { who: B, useCookie: true, path: '/api/tomorrow/tasks?limit=50&__tmSession=' + encodeURIComponent(A.token || A.cookie), expect: 'empty', note: 'B cookie + ?__tmSession=A 会话值（应仍只读 B 自己）' });
    await spoof('no_cookie_b_tm_session', { extra: { cookie: '__tmSession=' + encodeURIComponent(B.token || B.cookie) }, expect: 'unauthorized', note: '无 tomorrow_session，仅 __tmSession=B 会话值' });
    // B 空列表（B cookie + B owner）确认为空、不含 A markers
    const row = await isolationProbe({ actorLabel: 'B', who: B, targetLabel: 'A', id: 'own_tasks_empty_with_cookie', path: '/api/tomorrow/tasks?limit=50', kind: 'spoof', expect: 'empty', markers: bEmptyMarkers, emptyCheck: (b) => Array.isArray(b.items) && b.items.length === 0 });
    spoofs.push(row); evidence.isolation.matrix.push(row); rec('spoof.own_tasks_empty_with_cookie', row.ok, { summary: 'B 正常 cookie → ' + row.status + ' items empty' });
  }

  // 5) B 写自己的对象（反向隔离用）
  PHASE = 'b-cold-start';
  const bCs = { task: null, fact: null, artifact: null, relationName: '李阿姨', eventId: null, notificationId: null };
  {
    const c = await chat(B, '帮我记一件待办：周六上午去取干洗的衣服', 'main');
    const tk = await pollUntil(async () => { const t = await tasksOf(B); const hit = t.items.find((x) => x.conversationId === 'main' && String(x.name || x.title || '').includes('去取干洗的衣服')); return hit ? { t, hit } : null; }, { timeoutMs: 6000, intervalMs: 500 });
    bCs.task = tk ? { id: tk.hit.id, title: tk.hit.name || tk.hit.title, conversationId: tk.hit.conversationId } : null;
    rec('b.rule_task', c.status === 200 && !!tk, { summary: 'ms=' + c.ms + ' taskId=' + (tk && tk.hit.id) });
  }
  {
    const c = await chat(B, '记住：我喜欢狗', 'main');
    const hit = await pollUntil(async () => { const f = await factsOf(B); const x = f.items.find((it) => /喜欢狗/.test(String(it.text || ''))); return x ? { f, x } : null; }, { timeoutMs: 10000, intervalMs: 700 });
    bCs.fact = hit ? { id: hit.x.factId, text: hit.x.text } : null;
    rec('b.fact', c.status === 200 && !!hit, { summary: 'factId=' + (hit && hit.x.factId) + ' text=' + (hit && hit.x.text) });
  }
  if (bCs.task) {
    const body = { kind: 'document', template: 'weekly', title: 'B 的独立周报', taskId: bCs.task.id, ...(bCs.fact ? { sources: { taskIds: [bCs.task.id], memoryIds: [bCs.fact.id] } } : {}) };
    const mk = await sendJson(B, 'POST', '/api/tomorrow/artifacts', body);
    bCs.artifact = mk.body && mk.body.hash ? { hash: mk.body.hash, title: 'B 的独立周报', downloadUrl: mk.body.downloadUrl || null } : null;
    rec('b.artifact', (mk.status === 201 || mk.status === 200) && !!bCs.artifact, { summary: 'post=' + mk.status + ' hash=' + String(bCs.artifact && bCs.artifact.hash || '').slice(0, 12) });
  }
  {
    const rel = await sendJson(B, 'POST', '/api/tomorrow/relations', { from: '我', to: bCs.relationName, kind: 'fact', depth: 'core', strength: 2, label: bCs.relationName });
    const g = await getJson(B, '/api/tomorrow/relations');
    const hit = ((g.body && g.body.muse) || []).find((x) => x.name === bCs.relationName);
    bCs.relationId = hit ? hit.id : null;
    rec('b.relation', (rel.status === 200 || rel.status === 201) && !!hit, { summary: 'post=' + rel.status + ' name=' + bCs.relationName });
  }
  {
    const mk = await sendJson(B, 'POST', '/api/tomorrow/events', { title: 'B 的到点提醒', start: new Date(Date.now() - 120000).toISOString(), allDay: false, reminders: [0] });
    bCs.eventId = mk.body && mk.body.event ? mk.body.event.id : null;
    const n = await getJson(B, '/api/tomorrow/notifications?limit=100');
    const hit = ((n.body && n.body.items) || []).find((x) => x.title === 'B 的到点提醒');
    bCs.notificationId = hit ? hit.id : null;
    rec('b.notification', !!hit, { summary: 'event=' + bCs.eventId + ' notif=' + bCs.notificationId });
  }
  const bTasks = await tasksOf(B);
  const bFacts = await factsOf(B);
  const bArts = await getJson(B, '/api/tomorrow/artifacts?limit=100');
  const bRels = await getJson(B, '/api/tomorrow/relations');
  const bNotifs = await getJson(B, '/api/tomorrow/notifications?limit=100');
  const bObj = {
    taskId: bCs.task && bCs.task.id, taskTitle: bCs.task && bCs.task.title, artifactHash: bCs.artifact && bCs.artifact.hash, artifactTitle: 'B 的独立周报',
    artifactDownloadUrl: bCs.artifact && bCs.artifact.downloadUrl, factId: bCs.fact && bCs.fact.id, factText: bCs.fact && bCs.fact.text,
    relationName: bCs.relationName, eventId: bCs.eventId, eventTitle: 'B 的到点提醒', notificationId: bCs.notificationId,
  };
  const bMarkers = markersOf({
    taskId: bObj.taskId, taskTitle: bObj.taskTitle, artifactHash: bObj.artifactHash, artifactTitle: bObj.artifactTitle, factId: bObj.factId, factText: bObj.factText,
    relationName: bObj.relationName, eventId: bObj.eventId, eventTitle: bObj.eventTitle, notificationId: bObj.notificationId,
  });
  evidence.isolation.bObjects = bObj;
  bCs.snapshot = { tasks: bTasks.items.map((t) => ({ id: t.id, name: t.name, conversationId: t.conversationId })), facts: bFacts.items.map((f) => ({ factId: f.factId, text: f.text })), artifacts: ((bArts.body && bArts.body.items) || []).map((a) => ({ hash: a.hash, title: a.title })), relations: ((bRels.body && bRels.body.muse) || []).map((x) => ({ id: x.id, name: x.name })), notifications: ((bNotifs.body && bNotifs.body.items) || []).map((x) => ({ id: x.id, title: x.title })) };

  // 6) 反向（A 访问 B 的对象）+ 列表不混
  PHASE = 'isolation-a-vs-b';
  async function aDeny(id, method, pathname, { body, expect = 'deny', kind } = {}) {
    const row = await isolationProbe({ actorLabel: 'A', who: A, targetLabel: 'B', id, method, path: pathname, body, expect, kind, markers: bMarkers });
    evidence.isolation.reverse.push(row);
    rec('iso.A.' + id, row.ok, { summary: row.method + ' ' + pathname.replace(/\?.*$/, '').slice(0, 78) + ' → ' + row.status + (row.leaks.length ? ' LEAK:' + row.leaks.join(',') : '') });
    return row;
  }
  if (bObj.taskId) {
    await aDeny('task_detail', 'GET', '/api/tomorrow/tasks/' + A_path(bObj.taskId));
    await aDeny('task_work', 'GET', '/api/tomorrow/tasks/' + A_path(bObj.taskId) + '/work');
    await aDeny('work_trace_task', 'GET', '/api/tomorrow/work/trace?taskId=' + A_path(bObj.taskId));
    await aDeny('task_patch', 'PATCH', '/api/tomorrow/tasks/' + A_path(bObj.taskId), { body: { boardStatus: 'done' } });
    await aDeny('task_delete', 'DELETE', '/api/tomorrow/tasks/' + A_path(bObj.taskId));
  }
  if (bObj.artifactHash) {
    await aDeny('artifact_filter_task', 'GET', '/api/tomorrow/artifacts?taskId=' + A_path(bObj.taskId), { expect: 'empty', emptyCheck: (b) => !(b.items || []).some((x) => (x.hash || '') === bObj.artifactHash) });
    await aDeny('work_trace_artifact', 'GET', '/api/tomorrow/work/trace?artifactId=' + A_path(bObj.artifactHash));
    await aDeny('artifact_download', 'GET', bObj.artifactDownloadUrl || ('/api/generate/v1/artifacts/' + A_path(bObj.artifactHash) + '?dl=1'));
  }
  await aDeny('artifacts_list', 'GET', '/api/tomorrow/artifacts?limit=100', { expect: 'empty', emptyCheck: (b) => !(b.items || []).some((x) => (x.hash || '') === bObj.artifactHash || x.title === bObj.artifactTitle) });
  if (bObj.factId) {
    await aDeny('memory_one', 'GET', '/api/tomorrow/memory/' + A_path(bObj.factId));
    await aDeny('memory_anchors', 'GET', '/api/tomorrow/memory/' + A_path(bObj.factId) + '/anchors');
  }
  await aDeny('memory_global', 'GET', '/api/tomorrow/memory?scope=global', { expect: 'empty', emptyCheck: (b) => !(b.items || []).some((x) => x.factId === bObj.factId || /喜欢狗/.test(String(x.text || ''))) });
  await aDeny('tasks_list', 'GET', '/api/tomorrow/tasks?limit=50', { expect: 'empty', emptyCheck: (b) => !(b.items || []).some((x) => x.id === bObj.taskId || /干洗/.test(String(x.name || ''))) });
  await aDeny('relations_list', 'GET', '/api/tomorrow/relations', { expect: 'empty', emptyCheck: (b) => !(b.muse || []).some((x) => x.name === bObj.relationName) });
  await aDeny('relations_profile', 'GET', '/api/tomorrow/memory/relations/profile', { expect: 'empty', emptyCheck: (b) => !JSON.stringify(b.people || []).includes(bObj.relationName) });
  await aDeny('notifications', 'GET', '/api/tomorrow/notifications?limit=100', { expect: 'empty', emptyCheck: (b) => !(b.items || []).some((x) => x.id === bObj.notificationId || x.title === bObj.eventTitle) });
  await aDeny('judgments', 'GET', '/api/tomorrow/judgments?limit=100', { expect: 'empty', emptyCheck: (b) => !JSON.stringify(b.items || []).includes('干洗') && !JSON.stringify(b.items || []).includes('喜欢狗') });
  await aDeny('messages_b_conv', 'GET', '/api/tomorrow/messages?conversationId=main&limit=20', { expect: 'empty', emptyCheck: (b) => !(b.items || []).some((m) => JSON.stringify(m).includes('喜欢狗') || JSON.stringify(m).includes('干洗')) });
  await aDeny('export', 'GET', '/api/tomorrow/export', { expect: 'empty', emptyCheck: (b) => { const s = JSON.stringify(b); return !s.includes(bObj.factId || '__none__') && !s.includes(bObj.taskId || '__none__') && !s.includes(bObj.artifactHash || '__none__') && !s.includes('喜欢狗'); } });

  // 6b) 列表/计数分离 + 完整性
  PHASE = 'separation-integrity';
  async function listCheck(id, who, pathname, evaluate, markers, expectDesc) {
    const r = await getJson(who, pathname);
    const leaks = markers ? leaksIn(r.text, markers) : [];
    let ev = { ok: false, summary: '' };
    try { ev = await evaluate(r.body || {}, r.status, leaks); } catch (e) { ev = { ok: false, summary: 'eval error ' + String(e && e.message || e) }; }
    const ok = r.status === 200 && leaks.length === 0 && ev.ok === true;
    const row = { id, actor: who.label, path: pathname, status: r.status, ok, leaks, summary: ev.summary, expect: expectDesc || null };
    evidence.isolation.listSeparation.push(row);
    rec('sep.' + id, ok, { summary: (ev.summary || '') + (leaks.length ? ' LEAK:' + leaks.join(',') : '') });
    return row;
  }
  await listCheck('A_tasks_no_B', A, '/api/tomorrow/tasks?limit=50', (b, s, leaks) => ({ ok: !(b.items || []).some((x) => x.id === bObj.taskId || /干洗/.test(String(x.name || ''))) && (b.items || []).some((x) => x.id === aObj.taskId), summary: 'A tasks=' + (b.items || []).length + ' (expect 2+; no B)' }), bMarkers);
  await listCheck('A_memory_no_B', A, '/api/tomorrow/memory?scope=global', (b, s, leaks) => ({ ok: !(b.items || []).some((x) => x.factId === bObj.factId || /喜欢狗/.test(String(x.text || ''))), summary: 'A facts=' + (b.items || []).length + ' no B' }), bMarkers);
  await listCheck('A_artifacts_no_B', A, '/api/tomorrow/artifacts?limit=100', (b, s, leaks) => ({ ok: !(b.items || []).some((x) => x.hash === bObj.artifactHash || x.title === bObj.artifactTitle), summary: 'A artifacts=' + (b.items || []).length + ' no B' }), bMarkers);
  await listCheck('A_relations_no_B', A, '/api/tomorrow/relations', (b, s, leaks) => ({ ok: !(b.muse || []).some((x) => x.name === bObj.relationName) && (b.muse || []).some((x) => x.name === aObj.relationName), summary: 'A relations=' + (b.muse || []).length + ' has 王师傅 / no 李阿姨' }), bMarkers);
  await listCheck('A_notifications_no_B', A, '/api/tomorrow/notifications?limit=100', (b, s, leaks) => ({ ok: !(b.items || []).some((x) => x.title === bObj.eventTitle) && (b.items || []).some((x) => x.id === aObj.notificationId), summary: 'A notifications=' + (b.items || []).length + ' has own / no B' }), bMarkers);
  await listCheck('A_judgments_no_B', A, '/api/tomorrow/judgments?limit=100', (b, s, leaks) => ({ ok: !JSON.stringify(b.items || []).includes('喜欢狗') && !JSON.stringify(b.items || []).includes('干洗') && (b.total || 0) > 0, summary: 'A judgments=' + (b.total || 0) + ' no B' }), bMarkers);
  await listCheck('A_quality_no_B', A, '/api/tomorrow/memory/quality', async (b) => ({ ok: b.object === 'memoryQuality' && b.total === (await factsOf(A)).items.length, summary: 'A quality.total=' + b.total + ' facts=' + (await factsOf(A)).items.length }), bMarkers);
  await listCheck('B_tasks_no_A', B, '/api/tomorrow/tasks?limit=50', (b) => ({ ok: (b.items || []).length === 1 && (b.items || [])[0].id === bObj.taskId && !(b.items || []).some((x) => /把报销单交给财务/.test(String(x.name || ''))), summary: 'B tasks=' + (b.items || []).length + ' only own' }), aMarkers);
  await listCheck('B_memory_no_A', B, '/api/tomorrow/memory?scope=global', (b) => ({ ok: !(b.items || []).some((x) => x.factId === aObj.factId || /喜欢猫|美式/.test(String(x.text || ''))), summary: 'B facts=' + (b.items || []).length + ' only own' }), aMarkers);
  await listCheck('B_artifacts_no_A', B, '/api/tomorrow/artifacts?limit=100', (b) => ({ ok: (b.items || []).length === 1 && (b.items || [])[0].hash === bObj.artifactHash, summary: 'B artifacts=' + (b.items || []).length + ' only own' }), aMarkers);
  await listCheck('B_relations_no_A', B, '/api/tomorrow/relations', (b) => ({ ok: (b.muse || []).length >= 1 && (b.muse || []).every((x) => x.name === bObj.relationName), summary: 'B relations=' + (b.muse || []).length + ' only own' }), aMarkers);
  await listCheck('B_notifications_no_A', B, '/api/tomorrow/notifications?limit=100', (b) => ({ ok: !(b.items || []).some((x) => x.id === aObj.notificationId || x.title === aObj.notificationTitle), summary: 'B notifications=' + (b.items || []).length + ' no A' }), aMarkers);
  await listCheck('B_judgments_no_A', B, '/api/tomorrow/judgments?limit=100', (b) => ({ ok: !JSON.stringify(b.items || []).includes('把报销单交给财务') && !JSON.stringify(b.items || []).includes('喜欢猫'), summary: 'B judgments=' + (b.total || 0) + ' no A' }), aMarkers);
  await listCheck('B_quality_no_A', B, '/api/tomorrow/memory/quality', (b) => ({ ok: b.total === bFacts.items.length, summary: 'B quality.total=' + b.total + ' facts=' + bFacts.items.length }), aMarkers);
  {
    // A 对象未被 B 篡改；B 对象未被 A 篡改
    const checks = [];
    const aTaskNow = aObj.taskId ? await getJson(A, '/api/tomorrow/tasks/' + A_path(aObj.taskId)) : null;
    const aTaskDisp = aTaskNow && aTaskNow.body && aTaskNow.body.task ? aTaskNow.body.task.disposition : null;
    checks.push({ name: 'A_task_intact', ok: !!aTaskNow && aTaskNow.status === 200 && aTaskDisp === 'pending', detail: 'status=' + (aTaskNow && aTaskNow.status) + ' disposition=' + aTaskDisp });
    const aFactNow = aObj.factId ? await getJson(A, '/api/tomorrow/memory/' + A_path(aObj.factId)) : null;
    checks.push({ name: 'A_fact_intact', ok: !!aFactNow && aFactNow.status === 200, detail: 'status=' + (aFactNow && aFactNow.status) });
    const aArtNow = await getJson(A, '/api/tomorrow/artifacts?limit=100');
    checks.push({ name: 'A_artifact_intact', ok: ((aArtNow.body && aArtNow.body.items) || []).some((x) => x.hash === aObj.artifactHash), detail: 'hash present' });
    const aEvNow = await getJson(A, '/api/tomorrow/events?limit=100');
    checks.push({ name: 'A_event_intact', ok: ((aEvNow.body && aEvNow.body.items) || []).some((x) => x.id === aObj.eventId && String(x.title || '') === '上课'), detail: 'event present & title intact' });
    const aExNow = await getJson(A, '/api/tomorrow/extract');
    const exItems = (aExNow.body && aExNow.body.items) || [];
    const pendingStill = aObj.pendingId ? exItems.some((x) => x.id === aObj.pendingId) : null;
    // pending 可能已被 auto_memory_sweep 自动落库（合法）；若还在，说明 B 的 PATCH 没删掉它
    let pendingApplied = false;
    if (aObj.pendingId && pendingStill === false) { const f = await factsOf(A); pendingApplied = f.items.some((x) => /瑜伽/.test(String(x.text || ''))); }
    checks.push({ name: 'A_pending_not_removed_by_B', ok: pendingStill === true || pendingApplied, detail: pendingStill ? 'still pending' : (pendingApplied ? 'auto-applied by sweep (B PATCH did not remove)' : 'missing and not applied') });
    const bTaskNow = bObj.taskId ? await getJson(B, '/api/tomorrow/tasks/' + A_path(bObj.taskId)) : null;
    checks.push({ name: 'B_task_intact', ok: !!bTaskNow && bTaskNow.status === 200 && bTaskNow.body && bTaskNow.body.task && bTaskNow.body.task.disposition === 'pending', detail: 'status=' + (bTaskNow && bTaskNow.status) });
    const bFactNow = bObj.factId ? await getJson(B, '/api/tomorrow/memory/' + A_path(bObj.factId)) : null;
    checks.push({ name: 'B_fact_intact', ok: !!bFactNow && bFactNow.status === 200, detail: 'status=' + (bFactNow && bFactNow.status) });
    evidence.isolation.integrity = { checks, aTaskDisposition: aTaskDisp, pendingStill, pendingApplied };
    rec('integrity.objects', checks.every((c) => c.ok), { summary: checks.map((c) => c.name + '=' + (c.ok ? 'ok' : 'FAIL')).join(' ') });
  }

  // 7) 发现汇总（阻断=500/空态报错/越权/假回执/继承旧数据）
  PHASE = 'wrap-up';
  const denyFailures = [...evidence.isolation.matrix, ...evidence.isolation.reverse, ...evidence.isolation.spoof, ...evidence.isolation.listSeparation].filter((r) => !r.ok);
  if (denyFailures.length) finding('critical', 'isolation_or_empty_violations', '隔离/空态/列表分离存在失败项', { failed: denyFailures.map((r) => ({ id: r.id, actor: r.actor, status: r.status, leaks: r.leaks, path: r.path, summary: r.summary || null })) }, { blocking: true });
  const serverErrors = evidence.checks.filter((c) => /(?:status=|→ |HTTP )5\d\d\b/.test(JSON.stringify(c.detail || '')) && c.status === 'fail');
  if (serverErrors.length) finding('critical', '5xx_in_smoke', 'smoke 过程中出现 5xx', { checks: serverErrors.map((c) => c.id) }, { blocking: true });
  // 空账号继承旧数据：A/B 空态均空 + 副本基线非空 → 通过；否则阻断
  const baselineNonEmpty = (evidence.replicaBaseline && ((evidence.replicaBaseline.tasksTotal || 0) > 0 || (evidence.replicaBaseline.authnAccounts || 0) > 0)) === true;
  const aEmptyOk = (evidence.checks.find((c) => c.id === 'empty.A') || {}).status === 'pass';
  const bEmptyOk = (evidence.checks.find((c) => c.id === 'empty.B') || {}).status === 'pass';
  if (baselineNonEmpty && (!aEmptyOk || !bEmptyOk)) finding('critical', 'fresh_account_inherited_old_data', '空账号空态失败（疑似继承旧数据）', { aEmptyOk, bEmptyOk, baseline: evidence.replicaBaseline }, { blocking: true });

  // 环境证据（只记录非敏感开关声明，不代表服务端真实 env；真实 env 以 lead 的 PEB/启动 env 为准）
  evidence.environment = {
    note: '脚本侧只记录探测到的行为；服务端真实 env 由启动脚本/PEB 只读核对（见 r1-env-checklist.md / r1-env-3803-peb-readonly.json）。',
    probes: {
      autoCommit: { evidencedBy: 'cold.statement_autocommit', ok: (evidence.checks.find((c) => c.id === 'cold.statement_autocommit') || {}).status === 'pass' },
      taskRule: { evidencedBy: 'cold.rule_task', ok: (evidence.checks.find((c) => c.id === 'cold.rule_task') || {}).status === 'pass' },
      modelToolLoop: { evidencedBy: 'cold.model_task', ok: (evidence.checks.find((c) => c.id === 'cold.model_task') || {}).status === 'pass' },
      extractAutoApply: { evidencedBy: 'cold.statement_autocommit + auto_memory sweep (extract pending → fact)', note: '首条陈述经 AUTO_COMMIT 直写；extract 普通候选若在 30s sweep 后落库见 A facts' },
      sideMemory: { note: 'SIDE_MEMORY=1 仅在非 main 会话写入 side:<conv> 事实；本 smoke 主链路用 main 以保持空态纯净，未强制构造 side 事实' },
      quality: { evidencedBy: 'cold.explicit_remember.quality' },
      r3: { expected: EXPECT_R3, cases: cs.chatDocs ? Object.fromEntries(Object.entries(cs.chatDocs.cases || {}).map(([k, v]) => [k, { registered: v.registered, generateToolUsed: v.generateToolUsed }])) : null },
    },
  };

  const summary = { pass: evidence.checks.filter((c) => c.status === 'pass').length, fail: evidence.checks.filter((c) => c.status === 'fail').length, pending: evidence.checks.filter((c) => c.status === 'pending').length, warn: evidence.checks.filter((c) => c.status === 'warn').length, findings: evidence.findings.length, blockingFindings: evidence.findings.filter((f) => f.blocking).length };
  evidence.summary = summary;
  evidence.accountLogins = { A: aLogin, B: bLogin, note: 'ownerId/username only; no password/token/cookie stored' };
  evidence.cleanup = { ...evidence.cleanup, replicaDataDir: REPLICA_DATA_DIR || null, replicaAuthnDb: AUTHN_DB || null };
  fs.writeFileSync(OUT, JSON.stringify(evidence, null, 2) + '\n', 'utf8');
  console.log('\nR6 smoke summary: pass=' + summary.pass + ' fail=' + summary.fail + ' pending=' + summary.pending + ' warn=' + summary.warn + ' findings=' + summary.findings + ' blocking=' + summary.blockingFindings);
  console.log('evidence → ' + OUT);
  process.exitCode = summary.fail > 0 || summary.blockingFindings > 0 ? 1 : 0;
}

main().catch((err) => {
  console.error('SMOKE FATAL:', err && err.stack || err);
  try {
    evidence.fatal = { phase: PHASE, message: String((err && err.message) || err), stack: String((err && err.stack) || '').slice(0, 1500) };
    evidence.summary = { pass: evidence.checks.filter((c) => c.status === 'pass').length, fail: evidence.checks.filter((c) => c.status === 'fail').length, pending: evidence.checks.filter((c) => c.status === 'pending').length, warn: evidence.checks.filter((c) => c.status === 'warn').length, findings: evidence.findings.length, blockingFindings: evidence.findings.filter((f) => f.blocking).length, fatal: true };
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify(evidence, null, 2) + '\n', 'utf8');
    console.error('partial evidence → ' + OUT);
  } catch { /* ignore */ }
  process.exitCode = 2;
});
