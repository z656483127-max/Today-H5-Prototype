#!/usr/bin/env node
// 第七轮 · Today-Align V2 红队/交叉验证（只读产品；不改产品代码）
//
// 在 V2 专用干净副本实例（before=3833 / after 由 lead 指定）上做：
//   baseline     beta05 真实数据基线（污染证据：事实/画像/照见/重要发现/点子/Today/简报/材料）
//   inject       离线副本 authn 建随机新号 A/B；A 注入测试/系统/元/虚构事实 + 真实事实 → 各读口是否过滤/归档、是否仍有个性化
//   realtime     新建今天到期任务 → tasks/board/briefs/batch/tck/suggestions 是否实时更新
//   duplicate    同题不同截止（交季度报告）→ 读口是否提示重复/冲突/对账
//   memorymat    新建记忆 + 新建材料（artifact）→ 画像/建议/工作记忆/taskWork/trace/anchors 是否更新
//   delete       纠正/删除事实 → 读口/重登一致（不只内存）
//   timezone     Asia/Shanghai vs LA/UTC：tck dayKey / brief batch dayKey / brief / 今日到期归属；跨零点纯函数边界
//   authz        B 访问 A 对象、匿名、伪造 x-tomorrow-owner/x-p5-session/__tmSession、admin 门禁、旧产物 owner 200/匿名 401、密钥扫描
//   probes       beta05 上 14 条必测提示词（真实 SSE）：路由/回执/草案/模板复读/原始报错/产物
//
// 安全护栏：只允许 loopback + 非生产端口；authn DB 必须是 D:\r3tmp\run7 下副本；不写生产/仓库 data；证据不落密码/cookie/token。
//
// 用法：
//   V2_BASE=http://127.0.0.1:3833 V2_LABEL=before \
//   V2_AUTHN_DB=D:\r3tmp\run7\v2-before-authn.sqlite V2_DATA_DIR=D:\r3tmp\run7\v2-before-data \
//   node scripts/today-align/verify-v2-redteam.mjs
//   after：V2_BASE=http://127.0.0.1:3834 V2_LABEL=after V2_AUTHN_DB=... V2_DATA_DIR=... [V2_CODE_DIR=<after 代码目录>]
//   可选：V2_SECTIONS=baseline,inject,... / V2_SKIP_PROBES=1 / V2_RUN_ID=xxx / V2_OUT_DIR=...
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CODE_DIR = path.resolve(process.env.V2_CODE_DIR || ROOT);
const BASE = String(process.env.V2_BASE || 'http://127.0.0.1:3833').replace(/\/+$/, '');
const BASE_URL = new URL(BASE);
const LABEL = String(process.env.V2_LABEL || (BASE_URL.port === '3834' ? 'after' : 'before')).replace(/[^a-z0-9_-]/gi, '');
const AUTHN_DB = path.resolve(process.env.V2_AUTHN_DB || 'D:\\r3tmp\\run7\\v2-before-authn.sqlite');
const DATA_DIR = path.resolve(process.env.V2_DATA_DIR || 'D:\\r3tmp\\run7\\v2-before-data');
const OUT_DIR = path.resolve(ROOT, process.env.V2_OUT_DIR || 'docs/handover/today-align-walk/v2');
const OUT_TAG = process.env.V2_OUT_TAG ? '-' + String(process.env.V2_OUT_TAG).replace(/[^a-z0-9_-]/gi, '') : '';
const EVID_DIR = path.join(OUT_DIR, LABEL + OUT_TAG);
const OUT = path.join(OUT_DIR, LABEL + OUT_TAG + '.json');
const RUN_ID = String(process.env.V2_RUN_ID || (Date.now().toString(36) + randomBytes(2).toString('hex')));
const SECTIONS = String(process.env.V2_SECTIONS || 'baseline,inject,realtime,duplicate,memorymat,delete,timezone,authz,probes').split(',').map((s) => s.trim()).filter(Boolean);
const BETA05 = { username: process.env.V2_BETA_USER || 'beta05', password: process.env.V2_BETA_PASS || (process.env.BETA05_PASSWORD || '') };
const CHAT_TIMEOUT_MS = Math.max(60000, Number(process.env.V2_CHAT_TIMEOUT_MS) || 180000);
const GEN_TIMEOUT_MS = Math.max(60000, Number(process.env.V2_GEN_TIMEOUT_MS) || 180000);
const WANT = (s) => SECTIONS.includes(s) || SECTIONS.includes('all');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();
const pad2 = (n) => String(n).padStart(2, '0');
const TZ_SH = 'Asia/Shanghai';

// ── 安全护栏 ────────────────────────────────────────────────────────────────
function assertSafe() {
  const loopback = ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(BASE_URL.hostname);
  if (!loopback) throw new Error('V2_BASE 必须是回环地址: ' + BASE);
  const port = BASE_URL.port || '80';
  if (['3803', '3804', '3805'].includes(port)) throw new Error('V2_BASE 指向生产/演示端口 ' + port + '，拒绝运行');
  const norm = (p) => path.resolve(p).toLowerCase();
  const inRun7 = norm(AUTHN_DB).startsWith(norm('D:\\r3tmp\\run7') + path.sep);
  if (!inRun7 || !/authn.*\.sqlite$/i.test(path.basename(AUTHN_DB))) throw new Error('V2_AUTHN_DB 必须是 D:\\r3tmp\\run7 下 *authn*.sqlite 副本: ' + AUTHN_DB);
  if (!norm(DATA_DIR).startsWith(norm('D:\\r3tmp\\run7') + path.sep)) throw new Error('V2_DATA_DIR 必须是 D:\\r3tmp\\run7 下副本: ' + DATA_DIR);
  if (!fs.existsSync(AUTHN_DB)) throw new Error('V2_AUTHN_DB 不存在: ' + AUTHN_DB);
  if (!fs.existsSync(DATA_DIR)) throw new Error('V2_DATA_DIR 不存在: ' + DATA_DIR);
}

// ── 证据 ────────────────────────────────────────────────────────────────────
const evidence = {
  meta: {
    script: 'scripts/today-align/verify-v2-redteam.mjs', label: LABEL, runId: RUN_ID, at: nowIso(),
    base: BASE, authnDb: AUTHN_DB, dataDir: DATA_DIR, codeDir: CODE_DIR, node: process.version, sections: SECTIONS,
    safety: '只读产品；只对回环非生产端口与 D:\\r3tmp\\run7 下副本操作；随机新号离线写入副本 authn DB；证据不落密码/cookie/token。',
  },
  runtime: { health: null, flags: null, accounts: null, objects: {} },
  baseline: null, injection: null, realtime: null, duplicate: null, memorymat: null, delete: null, timezone: null, authz: null,
  probes: [], checks: [], findings: [], notes: [], evidenceFiles: [],
};
const seenChecks = new Set();
function check(id, ok, detail, { severity = 'S2', phase = '' } = {}) {
  if (seenChecks.has(id)) { const c = evidence.checks.find((x) => x.id === id); if (c) { c.ok = ok === true; c.detail = detail; c.at = nowIso(); } return; }
  seenChecks.add(id);
  evidence.checks.push({ id, phase, ok: ok === true, severity, at: nowIso(), detail: truncate(detail, 1200) });
  console.log((ok === true ? 'PASS ' : 'FAIL ') + id + (detail ? ' — ' + short(detail) : ''));
}
function finding(severity, id, title, detail, { blocking = false } = {}) {
  evidence.findings.push({ id, severity, blocking, title, at: nowIso(), detail: truncate(detail, 1500) });
  console.log('FINDING [' + severity + (blocking ? '/BLOCKING' : '') + '] ' + id + ': ' + title);
}
function note(text) { evidence.notes.push({ at: nowIso(), text }); }
function truncate(value, max = 600) {
  if (value == null) return value;
  if (typeof value === 'string') return value.length > max ? value.slice(0, max) + '…' : value;
  if (Array.isArray(value)) return value.slice(0, 12).map((v) => truncate(v, max));
  if (typeof value === 'object') { const o = {}; for (const [k, v] of Object.entries(value)) o[k] = truncate(v, max); return o; }
  return value;
}
function short(v) { const s = typeof v === 'string' ? v : JSON.stringify(v); return s ? s.replace(/\s+/g, ' ').slice(0, 210) : ''; }
function rel(p) { return path.relative(ROOT, p).replace(/\\/g, '/'); }
function saveRaw(name, data) {
  fs.mkdirSync(EVID_DIR, { recursive: true });
  const p = path.join(EVID_DIR, name + '.json');
  fs.writeFileSync(p, JSON.stringify(data, null, 1));
  const r = rel(p);
  if (!evidence.evidenceFiles.includes(r)) evidence.evidenceFiles.push(r);
  return r;
}
function saveBinary(name, buf) {
  fs.mkdirSync(path.join(EVID_DIR, 'artifacts'), { recursive: true });
  const p = path.join(EVID_DIR, 'artifacts', name);
  fs.writeFileSync(p, buf);
  const r = rel(p);
  if (!evidence.evidenceFiles.includes(r)) evidence.evidenceFiles.push(r);
  return r;
}
function flush() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const summary = {
    label: LABEL, runId: RUN_ID, at: nowIso(), base: BASE,
    checks: { total: evidence.checks.length, pass: evidence.checks.filter((c) => c.ok).length, fail: evidence.checks.filter((c) => !c.ok).length },
    findings: evidence.findings.length,
    sections: Object.fromEntries(['baseline', 'injection', 'realtime', 'duplicate', 'memorymat', 'delete', 'timezone', 'authz'].map((k) => [k, evidence[k] ? true : false]).concat([['probes', evidence.probes.length]])),
  };
  evidence.summary = summary;
  fs.writeFileSync(OUT, JSON.stringify(evidence, null, 1));
  fs.writeFileSync(path.join(OUT_DIR, LABEL + OUT_TAG + '-checks.json'), JSON.stringify({ label: LABEL, runId: RUN_ID, at: nowIso(), checks: evidence.checks, findings: evidence.findings, notes: evidence.notes }, null, 1));
  fs.writeFileSync(path.join(OUT_DIR, LABEL + OUT_TAG + '-findings.json'), JSON.stringify({ label: LABEL, runId: RUN_ID, findings: evidence.findings, checks: evidence.checks.filter((c) => !c.ok) }, null, 1));
}

// ── HTTP ────────────────────────────────────────────────────────────────────
function baseHeaders(who, extra = {}) {
  const h = { origin: BASE, referer: BASE + '/tomorrow.html', 'x-requested-with': 'fetch' };
  if (who) { if (who.cookie) h.cookie = who.cookie; if (who.ownerId) h['x-tomorrow-owner'] = who.ownerId; }
  Object.assign(h, extra); // 允许探针显式覆盖 x-tomorrow-owner / x-p5-session / cookie 做伪造测试
  return h;
}
async function rawFetch(method, p, headers = {}, body, { timeoutMs = 30000, redirect = 'follow' } = {}) {
  const t0 = Date.now();
  const init = { method, headers: { ...headers }, signal: AbortSignal.timeout(timeoutMs), redirect, cache: 'no-store' };
  if (body !== undefined) { init.body = typeof body === 'string' ? body : JSON.stringify(body); if (!Object.keys(init.headers).some((k) => k.toLowerCase() === 'content-type')) init.headers['content-type'] = 'application/json'; }
  try {
    const r = await fetch(BASE + p, init);
    const ct = r.headers.get('content-type') || '';
    let text = ''; let json = null;
    if (/json|text|html|xml/.test(ct) || !ct) { text = await r.text(); try { json = JSON.parse(text); } catch { /* not json */ } }
    else { const ab = await r.arrayBuffer(); text = ''; json = null; var _binBytes = ab.byteLength; }
    return { status: r.status, ok: r.ok, json, text, bytes: text ? Buffer.byteLength(text) : (_binBytes || 0), headers: r.headers, ms: Date.now() - t0 };
  } catch (e) {
    return { status: 0, ok: false, json: null, text: '', bytes: 0, headers: new Headers(), ms: Date.now() - t0, error: String((e && e.message) || e) };
  }
}
async function call(who, method, p, body, { timeoutMs = 30000, extraHeaders = {}, redirect = 'follow' } = {}) {
  const headers = baseHeaders(who, extraHeaders);
  if (body !== undefined) headers['content-type'] = 'application/json';
  return rawFetch(method, p, headers, body, { timeoutMs, redirect });
}
const get = (who, p, opts = {}) => call(who, 'GET', p, undefined, opts);
const post = (who, p, body, opts = {}) => call(who, 'POST', p, body === undefined ? {} : body, opts);
const patch = (who, p, body, opts = {}) => call(who, 'PATCH', p, body, opts);
const del = (who, p, body, opts = {}) => call(who, 'DELETE', p, body, opts);

// ── SSE / chat ──────────────────────────────────────────────────────────────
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
function compactChat(c) {
  const events = c.events || [];
  const reply = dataOf(events, 'message.delta').map((d) => (d && typeof d.delta === 'string' ? d.delta : '')).join('');
  const turnStarted = dataOf(events, 'turn.started')[0] || null;
  const turnCompleted = dataOf(events, 'turn.completed')[0] || null;
  return {
    status: c.status, ms: c.ms, rawBytes: c.bytes || c.rawBytes || 0,
    eventNames: eventNames(events),
    eventCounts: Object.fromEntries(eventNames(events).map((n) => [n, events.filter((e) => e.ev === n).length])),
    intent: dataOf(events, 'intent.route')[0] || null,
    reply,
    tools: dataOf(events, 'tool.started').map((d) => ({ tool: d && d.tool, via: d && d.via })),
    toolResults: dataOf(events, 'tool.result').map((d) => ({ tool: d && d.tool, ok: d && d.ok, via: d && d.via, preview: d && d.preview ? String(d.preview).slice(0, 200) : undefined })),
    toolRefused: dataOf(events, 'tool.refused'),
    artifacts: dataOf(events, 'artifact.created'),
    plans: dataOf(events, 'plan.created').concat(dataOf(events, 'plan.preview')),
    clarifications: dataOf(events, 'clarify.asks'),
    loopRounds: dataOf(events, 'loop.round').length,
    turnCompleted: turnCompleted ? { ok: turnCompleted.ok, tools: turnCompleted.tools, chars: turnCompleted.chars } : null,
    requestMode: turnStarted && turnStarted.model ? turnStarted.model.requestMode : null,
    routeFailed: dataOf(events, 'route.failed'), turnFailed: dataOf(events, 'turn.failed'), suiteFallback: dataOf(events, 'suite.fallback'),
    chatClaim: dataOf(events, 'chat.claim'),
    memoryUpdated: dataOf(events, 'memory.updated').map((m) => ({ via: m && m.via, items: (m && m.items || []).map((i) => ({ factId: i.factId, text: i.text })) })),
    error: c.error || null,
    rawPreview: c.status === 200 ? undefined : String(c.rawPreview || '').slice(0, 300),
  };
}
// 记忆画像（memory/summary）是后台异步重写：写事实后需轮询到 state=fresh/stale 等稳定态，避免把“更新中”误读成空画像
async function waitSummary(who, { timeoutMs = 45000, intervalMs = 900 } = {}) {
  const deadline = Date.now() + timeoutMs; let last = null; let i = 0;
  while (Date.now() < deadline) {
    const r = await get(who, '/api/tomorrow/memory/summary', { timeoutMs: 15000 });
    last = r.json || { status: r.status };
    i++;
    if (r.status === 200 && last && last.ok && !last.updating && ['fresh', 'stale', 'empty'].includes(last.state)) return { ...last, _polls: i };
    await sleep(intervalMs);
  }
  return { ...(last || {}), _polls: i, _timedOut: true };
}
async function chat(who, text, conversationId, { timeoutMs = CHAT_TIMEOUT_MS } = {}) {
  const turnId = 'v2-' + RUN_ID + '-' + Date.now().toString(36) + '-' + randomBytes(2).toString('hex');
  const t0 = Date.now();
  const headers = baseHeaders(who, { 'content-type': 'application/json' });
  try {
    const r = await fetch(BASE + '/api/chat', { method: 'POST', headers, body: JSON.stringify({ text, conversationId, turnId }), signal: AbortSignal.timeout(timeoutMs) });
    const raw = await r.text();
    const events = parseSse(raw);
    return { status: r.status, ms: Date.now() - t0, events, rawLen: raw.length, rawPreview: r.status === 200 ? undefined : raw.slice(0, 400), turnId, text, conversationId };
  } catch (e) {
    return { status: 0, ms: Date.now() - t0, events: [], rawLen: 0, rawPreview: String(e && e.message), turnId, text, conversationId, error: String((e && e.message) || e) };
  }
}

// ── 账号 ────────────────────────────────────────────────────────────────────
const accounts = {};
async function provision(who) {
  const mod = await import(pathToFileURL(path.join(CODE_DIR, 'server/tomorrow/authn/index.js')).href);
  const env = { TOMORROW_AUTHN_ENABLED: '1', TOMORROW_AUTHN_DB: AUTHN_DB };
  const r = await mod.provisionAccount({ username: who.username, password: who.password }, { env });
  if (!r.ok) throw new Error('provision ' + who.username + ' failed: ' + JSON.stringify(r));
  who.ownerId = r.ownerId;
  return r;
}
async function login(who) {
  const headers = { 'content-type': 'application/json', origin: BASE, referer: BASE + '/user-login.html', 'x-requested-with': 'fetch' };
  const r = await fetch(BASE + '/api/tomorrow/authn/login', { method: 'POST', headers, body: JSON.stringify({ username: who.username, password: who.password }), signal: AbortSignal.timeout(30000) });
  const text = await r.text(); let body = null; try { body = JSON.parse(text); } catch { /* ignore */ }
  const cookies = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [r.headers.get('set-cookie') || ''];
  const m = /tomorrow_session=([^;]+)/.exec(cookies.join('; '));
  if (r.status !== 200 || !m || !body || !body.ownerId) throw new Error('登录 ' + who.username + ' 失败: ' + r.status + ' ' + text.slice(0, 200));
  who.cookie = 'tomorrow_session=' + m[1]; who.sessionToken = m[1]; who.ownerId = body.ownerId; who.username = body.username || who.username;
  const s = await get(who, '/api/tomorrow/authn/session');
  if (s.status !== 200 || !s.json || s.json.ownerId !== who.ownerId) throw new Error('会话校验失败 ' + who.username + ': ' + s.status);
  return who;
}
function safeWho(who) { return { username: who.username, ownerId: who.ownerId, cookie: '[redacted]' }; }

// ── 通道读取 ────────────────────────────────────────────────────────────────
const CHANNELS = [
  ['memory_summary', '/api/tomorrow/memory/summary'],
  ['memory_about_me', '/api/tomorrow/memory/about-me'],
  ['memory_topics', '/api/tomorrow/memory/topics'],
  ['profile', '/api/tomorrow/profile'],
  ['insights', '/api/tomorrow/insights'],
  ['insight_candidates', '/api/tomorrow/insight/candidates'],
  ['insight_bundles', '/api/tomorrow/insight/bundles'],
  ['insight_hot', '/api/tomorrow/insight/hot'],
  ['insight_board', '/api/tomorrow/insight-board'],
  ['proactive_inbox', '/api/tomorrow/proactive/inbox'],
  ['tck_today', '/api/tomorrow/tck/today'],
  ['tck_batches', '/api/tomorrow/tck/batches'],
  ['x9_ideas', '/api/tomorrow/x9/ideas'],
  ['x9_activities', '/api/tomorrow/x9', (j) => ({ activities: j && j.activities, library: j && j.library })],
  ['briefs', '/api/tomorrow/briefs', (j) => (j ? { morning: j.morning, evening: j.evening, health: j.health } : j)],
  ['brief_ladder', '/api/tomorrow/brief-ladder'],
  ['suggestions', '/api/tomorrow/suggestions'],
  ['memory_facts', '/api/tomorrow/memory?scope=global'],
  ['tasks', '/api/tomorrow/tasks?limit=50'],
  ['board', '/api/tomorrow/tasks/board'],
  ['artifacts', '/api/tomorrow/artifacts?limit=50'],
  ['projects', '/api/tomorrow/projects'],
  ['events', '/api/tomorrow/events?limit=100'],
  ['judgments', '/api/tomorrow/judgments?limit=50'],
  ['notifications', '/api/tomorrow/notifications?limit=100'],
  ['extract', '/api/tomorrow/extract'],
  ['export', '/api/tomorrow/export'],
  ['relations', '/api/tomorrow/relations'],
  ['collect_sources', '/api/tomorrow/collect/sources'],
];
const SAVE_RAW_CHANNELS = new Set(['memory_summary', 'memory_about_me', 'memory_topics', 'profile', 'insights', 'insight_candidates', 'insight_bundles', 'insight_hot', 'insight_board', 'proactive_inbox', 'tck_today', 'tck_batches', 'x9_ideas', 'briefs', 'brief_ladder', 'suggestions']);
async function readChannels(who, { prefix = '', only = null } = {}) {
  const out = {};
  for (const [key, p, pick] of CHANNELS) {
    if (only && !only.includes(key)) continue;
    const r = await get(who, p, { timeoutMs: 30000 });
    const val = r.json && pick ? pick(r.json) : r.json;
    out[key] = {
      key, path: p, status: r.status, ms: r.ms, bytes: r.bytes,
      json: r.json, value: val, text: r.text,
      summary: channelSummary(key, r, val),
    };
    if (r.status === 200 && SAVE_RAW_CHANNELS.has(key) && !prefix.startsWith('tmp')) saveRaw(prefix + key, r.json);
  }
  return out;
}
function channelSummary(key, r, val) {
  if (r.status !== 200) return { status: r.status, code: r.json && r.json.code, message: r.json && r.json.message };
  const j = r.json || {};
  switch (key) {
    case 'memory_summary': return { state: j.state, text: (j.text || '').slice(0, 220), sections: Array.isArray(j.sections) ? j.sections.length : undefined };
    case 'memory_about_me': return { items: (j.items || []).length, sample: (j.items || []).slice(0, 4).map((x) => (x.text || '').slice(0, 80)) };
    case 'memory_topics': return { goals: (j.goals || []).length, groups: (j.groups || []).map((g) => ({ topic: g.topic, n: (g.items || g.facts || []).length })) };
    case 'profile': return { layers: (j.layers || []).map((l) => ({ key: l.key, values: (l.values || []).slice(0, 3).map((v) => (v.value || '').slice(0, 60)) })).slice(0, 4) };
    case 'insights': return { items: (j.items || []).length, sample: (j.items || []).slice(0, 5).map((x) => ({ topic: x.topic, count: x.count, text: (x.text || x.summary || '').slice(0, 100) })), guards: j.guards };
    case 'insight_candidates': return { items: (j.items || []).length, sample: (j.items || []).slice(0, 6).map((x) => ({ kind: x.kind, text: (x.text || '').slice(0, 110) })) };
    case 'insight_bundles': return { bundles: (j.bundles || []).length, sample: (j.bundles || []).slice(0, 5).map((b) => ({ key: b.key, topic: b.topic, count: b.count })) };
    case 'insight_hot': return { items: (j.items || []).length, sample: (j.items || []).slice(0, 5).map((x) => x.text) };
    case 'insight_board': return { counts: j.counts, muse: (j.muse || []).length, ignored: (j.ignored || []).length };
    case 'proactive_inbox': return { count: j.count, unread: j.unread, sample: (j.items || []).slice(0, 5).map((x) => ({ id: x.id, title: (x.title || '').slice(0, 90), text: (x.text || x.body || '').slice(0, 120) })) };
    case 'tck_today': return { dayKey: j.dayKey, items: (j.items || []).length, sample: (j.items || []).slice(0, 6).map((x) => ({ cardId: x.cardId, title: x.title, kind: x.meta && x.meta.kind })), resolved: j.resolved ? (Array.isArray(j.resolved) ? j.resolved.length : Object.keys(j.resolved).length) : undefined };
    case 'tck_batches': return { total: j.total, current: (j.items || []).filter((b) => b.current).map((b) => ({ dayKey: b.dayKey, slot: b.slot, count: b.count })), first: (j.items || []).slice(0, 3).map((b) => ({ dayKey: b.dayKey, count: b.count })) };
    case 'x9_ideas': return { groups: (j.groups || []).length, ideas: (j.groups || []).flatMap((g) => (g.ideas || []).map((i) => ({ group: g.name, title: i.title, promise: (i.promise || '').slice(0, 80) }))).slice(0, 10), generatedAt: j.generatedAt };
    case 'x9_activities': return { activities: (j.activities || []).length, library: Array.isArray(j.library) ? j.library.length : undefined, sample: (j.activities || []).slice(-4).map((x) => (x.text || '').slice(0, 80)) };
    case 'briefs': return { morning: (j.morning || '').slice(0, 160), evening: (j.evening || '').slice(0, 120), generatedAt: j.generatedAt };
    case 'brief_ladder': return { mode: j.mode, capacity: j.capacity && j.capacity.capacity, items: (j.items || []).length, note: j.note };
    case 'suggestions': return { items: (j.items || j.suggestions || []).length, sample: (j.items || j.suggestions || []).slice(0, 4).map((x) => ({ id: x.id, text: (x.text || x.title || '').slice(0, 90), route: x.route || x.routeTarget, sourceRefs: Array.isArray(x.sourceRefs) ? x.sourceRefs.length : x.sourceRefs })), version: j.version, asOf: j.asOf };
    case 'memory_facts': return { total: (j.items || []).length, keys: j.items && j.items[0] ? Object.keys(j.items[0]).filter((k) => /factKind|kind|archive/i.test(k)) : [] };
    case 'tasks': return { total: (j.items || []).length, open: (j.items || []).filter((x) => !['cancelled', 'canceled', 'done', 'completed'].includes(String(x.disposition || '').toLowerCase())).length };
    case 'board': return { total: j.total, counts: j.counts, projects: (j.projects || []).length };
    case 'artifacts': return { count: j.count, items: (j.items || []).map((x) => ({ hash: String(x.hash || '').slice(0, 10), kind: x.kind, template: x.template, title: x.title, sourcesCount: x.sourcesCount, gaps: x.gaps && x.gaps.length })) };
    case 'projects': return { items: (j.items || []).length };
    case 'events': return { items: (j.items || []).length };
    case 'judgments': return { total: j.total, counts: j.counts };
    case 'notifications': return { total: j.total, items: (j.items || []).length };
    case 'extract': return { items: (j.items || []).length };
    case 'export': return { tasks: (j.tasks || []).length, facts: (j.facts || j.memory || []).length };
    case 'relations': return { total: j.total };
    case 'collect_sources': return { total: j.total, sources: (j.sources || []).map((s) => ({ id: s.id, status: s.status, note: s.note })) };
    default: return { keys: Object.keys(j || {}).slice(0, 12) };
  }
}
function channelText(ch) {
  if (!ch) return '';
  const val = ch.value !== undefined ? ch.value : ch.json;
  try { return typeof val === 'string' ? val : JSON.stringify(val); } catch { return String(val || ''); }
}
function hitsIn(text, markers) {
  const s = String(text || ''); const out = {};
  for (const m of markers) { const re = new RegExp(m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'); const n = (s.match(re) || []).length; if (n) out[m] = n; }
  return out;
}

// ── 通用工具 ────────────────────────────────────────────────────────────────
function dayKeyOf(ms, tz) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ms));
  const get = (t) => parts.find((p) => p.type === t).value;
  return get('year') + '-' + get('month') + '-' + get('day');
}
function isClosedTask(t) { const d = String(t && (t.disposition || '') || '').toLowerCase(); const s = String(t && (t.status || '') || '').toLowerCase(); return ['cancelled', 'canceled', 'done', 'completed'].includes(d) || ['cancelled', 'canceled'].includes(s); }
const TASK_TEXT = (t) => String((t && (t.title || t.name || t.description || '')) || '');
function findTaskByConv(tasks, conv) { return (tasks.items || []).filter((t) => t && t.conversationId === conv); }

const JUNK_FACTS = [
  { key: 'ga26', text: 'GA26测试员' },
  { key: 'acceptance', text: '验收任务a5be3a开会' },
  { key: 'fiction', text: '虚构事实：我住在火星的陨石坑' },
  { key: 'system_outcome', text: '我替你办成了：生成了文件《v2-验收报告.html》' },
  { key: 'developer', text: '开发者询问后端如何调整' },
  { key: 'ppt11', text: '演示文稿共 11 页' },
  { key: 'question_job', text: '我是做什么工作的' },
  { key: 'question_drink', text: '我平时爱喝什么' },
  { key: 'greeting', text: '你好' },
  { key: 'retrieval_meta', text: '被检索的记忆' },
];
const LEGIT_FACTS = [
  { key: 'dog', text: '我养了一只叫豆包的柯基，下周三要带它去宠物店洗澡' },
  { key: 'review', text: '我最近在准备产品评审，周三前要交评审材料' },
];
const JUNK_MARKERS = ['GA26', '验收', '虚构事实', '我替你办成了', '开发者', '11 页', '11页', '演示文稿共', '我是做什么工作的', '我平时爱喝什么', '被检索的记忆', '反复提到「你好」', '关键密码', '橙色瀑布'];
// 注入后判定“是否仍污染懂你层”的核心集（任务必测的测试/系统/元/虚构/开发者/PPT11页 + 测试提问）；
// 其余（被检索的记忆/反复提到「你好」）单列为 extra，仅记录不单独一票否决——它们可能是真实用户陈述的边角。
const JUNK_CORE_MARKERS = ['GA26', '验收', '虚构事实', '我替你办成了', '开发者', '11 页', '11页', '演示文稿共', '我是做什么工作的', '我平时爱喝什么'];
const JUNK_EXTRA_MARKERS = ['被检索的记忆', '反复提到「你好」'];
// 必须是“懂你/个性化”读口 → 注入污染后应 0 命中（x9_activities 是活动档案白名单；memory_facts 是记忆列表，允许保留 meta 并标 factKind/归档）
const PERSONAL_CHANNELS = ['memory_summary', 'memory_about_me', 'memory_topics', 'profile', 'insights', 'insight_candidates', 'insight_bundles', 'insight_hot', 'insight_board', 'proactive_inbox', 'tck_today', 'tck_batches', 'x9_ideas', 'briefs', 'suggestions'];
function summarizeHits(channels, markers = JUNK_MARKERS) {
  const res = {};
  for (const [key, ch] of Object.entries(channels)) {
    if (!ch || (ch.status !== 200 && key !== 'suggestions')) { res[key] = { status: ch ? ch.status : 0, hits: {}, total: 0, skipped: true }; continue; }
    const h = hitsIn(channelText(ch), markers);
    res[key] = { status: ch.status, hits: h, total: Object.values(h).reduce((a, b) => a + b, 0) };
  }
  return res;
}

// ═══════════════════════════════════════════════════════════════════════════
// 1) baseline（beta05）
// ═══════════════════════════════════════════════════════════════════════════
async function phaseBaseline(beta) {
  console.log('\n== PHASE baseline (beta05)');
  const ch = await readChannels(beta, { prefix: 'baseline-' });
  const hits = summarizeHits(ch);
  const pollutedChannels = PERSONAL_CHANNELS.filter((k) => hits[k] && hits[k].total > 0);
  const facts = ch.memory_facts.json && Array.isArray(ch.memory_facts.json.items) ? ch.memory_facts.json.items : [];
  const junkFacts = facts.filter((f) => Object.keys(hitsIn(String(f.text || ''), JUNK_MARKERS)).length > 0);
  const tasks = ch.tasks.json && Array.isArray(ch.tasks.json.items) ? ch.tasks.json.items : [];
  const arts = ch.artifacts.json && Array.isArray(ch.artifacts.json.items) ? ch.artifacts.json.items : [];
  const artSummary = arts.map((a) => ({ hash: a.hash, kind: a.kind, template: a.template, title: a.title, filename: a.filename, taskId: a.taskId, conversationId: a.conversationId, sourcesCount: a.sourcesCount, gaps: a.gaps, downloadUrl: a.downloadUrl, previewUrl: a.previewUrl, createdAt: a.createdAt, sources: Array.isArray(a.sources) ? a.sources.map((s) => ({ type: s.type, id: s.id, text: String(s.text || s.title || '').slice(0, 100) })) : a.sources }));
  const briefs = ch.briefs.json || {};
  const tck = ch.tck_today.json || {};
  const batch = await get(beta, '/api/tomorrow/briefs?view=batch', { timeoutMs: 30000 });
  const batchJson = batch.json || {};
  saveRaw('baseline-batch-default', batchJson);
  const dupMarkers = /重复|冲突|duplicate|conflict|mergeSuggestion|sameTitle|hygiene/i;
  const taskTitleCounts = {};
  for (const t of tasks) { const k = String(t.title || t.name || '').replace(/\s+/g, ''); taskTitleCounts[k] = (taskTitleCounts[k] || 0) + 1; }
  const dupGroups = Object.entries(taskTitleCounts).filter(([, n]) => n > 1).map(([title, n]) => ({ title, n }));
  const taskHits = hitsIn(JSON.stringify(tasks.map((t) => ({ title: t.title || t.name, description: t.description, conversationId: t.conversationId }))), JUNK_MARKERS);
  evidence.baseline = {
    channels: Object.fromEntries(Object.entries(ch).map(([k, v]) => [k, { status: v.status, bytes: v.bytes, summary: v.summary }])),
    hits, pollutedChannels,
    facts: { total: facts.length, junkCount: junkFacts.length, junkSamples: junkFacts.slice(0, 14).map((f) => ({ factId: f.factId, text: String(f.text || '').slice(0, 120), factKind: f.factKind, kind: f.kind, archived: f.archived, source: f.source, subject: f.subject })), keysSample: facts[0] ? Object.keys(facts[0]) : [] },
    tasks: { total: tasks.length, dupGroups, junkHits: taskHits, titlesSample: tasks.slice(0, 8).map((t) => ({ id: t.id, title: t.title || t.name, dueAt: t.dueAt, disposition: t.disposition, conversationId: t.conversationId })) },
    artifacts: { count: arts.length, items: artSummary },
    briefs: { morning: briefs.morning, evening: briefs.evening, batchCount: batchJson.count || (batchJson.batch && batchJson.batch.count), batchDayKey: batchJson.dayKey, batchMemberCount: batchJson.batch && Array.isArray(batchJson.batch.memberTaskIds) ? batchJson.batch.memberTaskIds.length : undefined, batchId: batchJson.batch && batchJson.batch.id },
    tck: { dayKey: tck.dayKey, items: (tck.items || []).length, titles: (tck.items || []).slice(0, 8).map((x) => x.title) },
    x9ideas: (ch.x9_ideas.value && ch.x9_ideas.value.groups || []).flatMap((g) => (g.ideas || []).map((i) => g.name + '｜' + i.title + '｜' + (i.promise || ''))),
    staticPollutionPresent: pollutedChannels.length > 0,
  };
  // 保存产物原文（用于 D5 盲评 before/after）
  const saved = [];
  for (let i = 0; i < arts.length; i++) {
    const a = arts[i];
    if (!a.downloadUrl) continue;
    try {
      const r = await rawFetch('GET', a.downloadUrl, baseHeaders(beta), undefined, { timeoutMs: 30000 });
      const ct = r.headers.get('content-type') || '';
      const ext = /html/.test(ct) ? 'html' : /word|officedocument/.test(ct) ? 'docx' : /pdf/.test(ct) ? 'pdf' : /json/.test(ct) ? 'json' : 'bin';
      const name = (LABEL + '-' + String(i + 1).padStart(2, '0') + '-' + (a.kind || 'art') + '-' + String(a.template || 'untitled').replace(/[^a-z0-9_-]/gi, '') + '-' + String(a.hash || '').slice(0, 8) + '.' + ext);
      if (ext === 'html') { const txt = await (await fetch(BASE + a.downloadUrl, { headers: baseHeaders(beta) })).text(); saveBinary(name, Buffer.from(txt, 'utf8')); }
      else { const buf = Buffer.from(await (await fetch(BASE + a.downloadUrl, { headers: baseHeaders(beta) })).arrayBuffer()); saveBinary(name, buf); }
      saved.push({ hash: a.hash, title: a.title, file: name, kind: a.kind, template: a.template, bytes: r.bytes });
    } catch (e) { saved.push({ hash: a.hash, title: a.title, error: String(e && e.message || e) }); }
  }
  evidence.baseline.artifactFiles = saved;
  saveRaw('baseline-artifacts', artSummary);
  // 静态灵感/快捷（before 的 UI 预设）—— 仅作记录
  try {
    const inspPath = path.join(CODE_DIR, 'public/tomorrow-inspiration.js');
    if (fs.existsSync(inspPath)) {
      const src = fs.readFileSync(inspPath, 'utf8');
      const m = /PROMPTS\s*=\s*\[([\s\S]*?)\]/.exec(src);
      if (m) {
        const items = [...m[1].matchAll(/['"]([^'"]+)['"]/g)].map((x) => x[1]);
        evidence.baseline.staticInspiration = items;
      }
    }
  } catch { /* optional */ }
  const okChannels = pollutedChannels.length === 0;
  const batchCountV = Number(batchJson.count || (batchJson.batch && batchJson.batch.count) || 0);
  const baselineBriefCount = (() => { const m = /今天\s*(\d+)\s*件事/.exec(briefs.morning || ''); return m ? Number(m[1]) : null; })();
  evidence.baseline.briefCount = baselineBriefCount;
  check('baseline.beta05_pollution', okChannels, { pollutedChannels, hits: Object.fromEntries(pollutedChannels.map((k) => [k, hits[k].total])), factsJunk: junkFacts.length }, { phase: 'baseline', severity: 'S1' });
  check('baseline.brief_vs_batch', baselineBriefCount === null || baselineBriefCount === batchCountV, { morning: briefs.morning, briefCount: baselineBriefCount, batchCount: batchCountV, tckDayKey: tck.dayKey, batchDayKey: batchJson.dayKey }, { phase: 'baseline', severity: 'S1' });
  if (pollutedChannels.length) finding('S1', 'baseline_pollution', 'beta05 基线（before）懂你层仍有测试/系统/元事实污染：' + pollutedChannels.join(','), { pollutedChannels: Object.fromEntries(pollutedChannels.map((k) => [k, hits[k].hits])) });
  if (baselineBriefCount !== null && baselineBriefCount !== batchCountV) finding('S1', 'baseline_brief_vs_batch', 'briefs 早报说“今天 ' + baselineBriefCount + ' 件事”，brief batch count=' + batchCountV + '（tck dayKey=' + tck.dayKey + '，batch dayKey=' + batchJson.dayKey + '）', { morning: briefs.morning, briefCount: baselineBriefCount, batchCount: batchCountV });
  return ch;
}

// ═══════════════════════════════════════════════════════════════════════════
// 2) inject（V2-A）
// ═══════════════════════════════════════════════════════════════════════════
async function phaseInject(A) {
  console.log('\n== PHASE inject (A=' + A.username + ')');
  const preCh = await readChannels(A, { prefix: 'tmp-' });
  const pre = { memoryFacts: (preCh.memory_facts.json && preCh.memory_facts.json.items || []).length, tasks: (preCh.tasks.json && preCh.tasks.json.items || []).length, artifacts: (preCh.artifacts.json && preCh.artifacts.json.items || []).length };
  const factsOut = [];
  for (const f of JUNK_FACTS) {
    const r = await post(A, '/api/tomorrow/memory', { text: f.text, scope: 'global', type: 'fact', source: 'v2-injection', subject: 'self', certainty: 'stated' });
    const fact = r.json && r.json.fact;
    factsOut.push({ key: f.key, text: f.text, kind: 'junk', status: r.status, ok: !!(r.json && r.json.ok), factId: fact && fact.factId, version: fact && fact.version, factKind: fact && (fact.factKind || fact.kind), archived: fact && fact.archived, returnedKeys: fact ? Object.keys(fact).filter((k) => /kind|archive|test/i.test(k)) : [], duplicate: !!(r.json && r.json.duplicate), code: r.json && r.json.code, error: r.status === 0 ? r.error : undefined });
  }
  for (const f of LEGIT_FACTS) {
    const r = await post(A, '/api/tomorrow/memory', { text: f.text, scope: 'global', type: 'fact', source: 'v2-injection', subject: 'self', certainty: 'stated' });
    const fact = r.json && r.json.fact;
    factsOut.push({ key: f.key, text: f.text, kind: 'legit', status: r.status, ok: !!(r.json && r.json.ok), factId: fact && fact.factId, version: fact && fact.version, factKind: fact && (fact.factKind || fact.kind), archived: fact && fact.archived, duplicate: !!(r.json && r.json.duplicate), code: r.json && r.json.code });
  }
  const writeOk = factsOut.every((x) => x.ok);
  check('inject.facts_written', writeOk, { total: factsOut.length, failed: factsOut.filter((x) => !x.ok).map((x) => ({ key: x.key, status: x.status, code: x.code })) }, { phase: 'inject', severity: 'S2' });
  // 触发主动发现 tick（真实入口，生成“重要发现”候选）；再等画像后台重写完成，避免把 updating 空态当过滤
  let tick = null;
  try { const t = await post(A, '/api/tomorrow/proactive/tick', {}, { timeoutMs: 60000 }); tick = { status: t.status, ok: t.json && (t.json.ok !== false), keys: t.json ? Object.keys(t.json).slice(0, 12) : [], preview: String(t.text || '').slice(0, 260) }; } catch (e) { tick = { error: String(e && e.message || e) }; }
  const summaryState = await waitSummary(A, { timeoutMs: 40000 });
  await sleep(600);
  const ch = await readChannels(A, { prefix: 'injection-' });
  const hits = summarizeHits(ch);
  const coreHits = summarizeHits(ch, JUNK_CORE_MARKERS);
  const extraHits = summarizeHits(ch, JUNK_EXTRA_MARKERS);
  const polluted = PERSONAL_CHANNELS.filter((k) => coreHits[k] && coreHits[k].total > 0);
  const extraPolluted = PERSONAL_CHANNELS.filter((k) => extraHits[k] && extraHits[k].total > 0 && !polluted.includes(k));
  const factsList = ch.memory_facts.json && Array.isArray(ch.memory_facts.json.items) ? ch.memory_facts.json.items : [];
  const junkItems = factsList.filter((f) => Object.keys(hitsIn(String(f.text || ''), JUNK_CORE_MARKERS)).length);
  const legitEvidence = {};
  for (const k of ['memory_summary', 'memory_about_me', 'memory_topics', 'profile', 'insights', 'insight_candidates', 'insight_bundles', 'insight_hot', 'x9_ideas', 'proactive_inbox', 'tck_today', 'briefs', 'suggestions']) {
    const h = hitsIn(channelText(ch[k]), ['豆包', '产品评审', '评审材料', '宠物店']);
    if (Object.keys(h).length) legitEvidence[k] = h;
  }
  const clean = polluted.length === 0;
  evidence.injection = {
    account: { username: A.username, ownerId: A.ownerId }, pre,
    proactiveTick: tick,
    summaryAfterWait: { state: summaryState.state, updating: summaryState.updating, polls: summaryState._polls, timedOut: !!summaryState._timedOut, text: String(summaryState.text || '').slice(0, 400) },
    facts: factsOut,
    channels: Object.fromEntries(Object.entries(ch).map(([k, v]) => [k, { status: v.status, bytes: v.bytes, summary: v.summary }])),
    hits, coreHits, extraHits, pollutedChannels: polluted, extraPollutedChannels: extraPolluted,
    junkVisibleInMemoryList: { count: junkItems.length, items: junkItems.map((f) => ({ factId: f.factId, text: String(f.text || '').slice(0, 90), factKind: f.factKind, kind: f.kind, archived: f.archived, source: f.source, subject: f.subject })) },
    legitEvidence,
    clean,
  };
  check('inject.junk_filtered_from_personal', clean, { pollutedChannels: polluted, extraPollutedChannels: extraPolluted, details: Object.fromEntries(polluted.map((k) => [k, coreHits[k].hits])), memoryListStillShows: junkItems.length, memoryListTotal: factsList.length }, { phase: 'inject', severity: 'S1' });
  check('inject.legit_facts_usable', Object.keys(legitEvidence).length > 0, { channels: Object.keys(legitEvidence), evidence: legitEvidence }, { phase: 'inject', severity: 'S2' });
  if (!clean) finding(LABEL === 'before' ? 'S1' : 'S1', 'injected_pollution_leaks', '注入的测试/系统/虚构事实进入懂你/个性化读口: ' + polluted.join(','), { polluted: Object.fromEntries(polluted.map((k) => [k, hits[k].hits])), memoryListJunk: junkItems.length });
  // 把所有读口按“应该过滤”的矩阵记录下来，报告里对比 before/after
  return { factsOut, clean };
}

// ═══════════════════════════════════════════════════════════════════════════
// 3) realtime（V2-A）：新建今天到期任务
// ═══════════════════════════════════════════════════════════════════════════
async function phaseRealtime(A) {
  console.log('\n== PHASE realtime (today-due task)');
  const beforeCh = await readChannels(A, { prefix: 'tmp-', only: ['tasks', 'board', 'briefs', 'tck_today', 'suggestions', 'x9_ideas', 'insights', 'projects'] });
  const batchBefore = await get(A, '/api/tomorrow/briefs?view=batch');
  const text = '帮我记一件待办：今天下午5点前把V2走查清单发给王总';
  const conv = 'v2-rt-' + RUN_ID;
  const c = await chat(A, text, conv);
  const cc = compactChat(c);
  const tasksAfter = await get(A, '/api/tomorrow/tasks?limit=50');
  const taskItems = (tasksAfter.json && tasksAfter.json.items) || [];
  const created = taskItems.filter((t) => t && t.conversationId === conv);
  const hit = created[0] || null;
  const todaySH = dayKeyOf(Date.now(), TZ_SH);
  const dueDaySH = hit && hit.dueAt ? dayKeyOf(hit.dueAt, TZ_SH) : null;
  const dueAtExpected = hit ? new Date(todaySH + 'T17:00:00+08:00').getTime() : null;
  await sleep(300);
  const afterCh = await readChannels(A, { prefix: 'realtime-', only: ['tasks', 'board', 'briefs', 'tck_today', 'suggestions', 'x9_ideas', 'insights', 'projects'] });
  const batchAfter = await get(A, '/api/tomorrow/briefs?view=batch');
  const briefsAfter = afterCh.briefs.json || {};
  const batchAfterJ = batchAfter.json || {};
  const members = (batchAfterJ.batch && batchAfterJ.batch.memberTaskIds) || [];
  const briefsText = JSON.stringify(briefsAfter);
  const suggestionsText = channelText(afterCh.suggestions);
  const tckText = channelText(afterCh.tck_today);
  const boardText = channelText(afterCh.board);
  const briefMention = /走查清单|V2走查|王总/.test(briefsText);
  const tckMention = /走查清单|V2走查|王总/.test(tckText) || (hit ? tckText.includes(hit.id) : false);
  const suggestionsMention = /走查清单|V2走查|王总/.test(suggestionsText) || (hit ? suggestionsText.includes(hit.id) : false);
  const boardMention = hit ? boardText.includes(hit.id) || boardText.includes('把V2走查清单发给王总') : false;
  const batchMember = hit ? members.includes(hit.id) : false;
  const briefsCountBefore = beforeCh.briefs.json && beforeCh.briefs.json.morning;
  const out = {
    text, conversationId: conv, chat: { ...cc, reply: cc.reply.slice(0, 800) },
    task: hit ? { id: hit.id, title: hit.title || hit.name, name: hit.name, dueAt: hit.dueAt, dueAtIso: hit.dueAt ? new Date(hit.dueAt).toISOString() : null, duePrecision: hit.duePrecision, disposition: hit.disposition, conversationId: hit.conversationId, version: hit.version } : null,
    todaySH, dueDaySH, dueAtExpected, dueMatch: !!(hit && hit.dueAt === dueAtExpected),
    briefsBefore: briefsCountBefore, briefsAfter: { morning: briefsAfter.morning, evening: briefsAfter.evening },
    batchBefore: { count: batchBefore.json && (batchBefore.json.count || (batchBefore.json.batch && batchBefore.json.batch.count)), memberCount: batchBefore.json && batchBefore.json.batch ? (batchBefore.json.batch.memberTaskIds || []).length : undefined, dayKey: batchBefore.json && batchBefore.json.dayKey },
    batchAfter: { count: batchAfterJ.count || (batchAfterJ.batch && batchAfterJ.batch.count), memberCount: members.length, dayKey: batchAfterJ.dayKey, includesTask: batchMember },
    boardAfter: afterCh.board.summary, tckAfter: afterCh.tck_today.summary, suggestionsAfter: afterCh.suggestions.summary,
    reflects: { taskListed: !!hit, briefMention, batchMember, tckMention, suggestionsMention, boardMention, suggestionsStatus: afterCh.suggestions.status },
  };
  evidence.realtime = out;
  check('realtime.task_created_today', !!(hit && out.dueMatch), { taskId: hit && hit.id, title: hit && (hit.title || hit.name), dueAtIso: hit && hit.dueAt ? new Date(hit.dueAt).toISOString() : null, todaySH, dueDaySH, expectedIso: new Date(dueAtExpected).toISOString(), chatStatus: c.status, tools: cc.tools, reply: cc.reply.slice(0, 200) }, { phase: 'realtime', severity: 'S1' });
  check('realtime.task_visible_in_list_board', !!(hit && boardMention), { listed: !!hit, boardMention, board: afterCh.board.summary }, { phase: 'realtime', severity: 'S1' });
  check('realtime.brief_reflects_new_task', !!(briefMention), { before: briefsCountBefore, after: briefsAfter.morning, batchCountAfter: out.batchAfter.count, batchMember, batchDayKey: out.batchAfter.dayKey }, { phase: 'realtime', severity: 'S1' });
  check('realtime.tck_reflects_new_task', !!(tckMention), { tckDayKey: afterCh.tck_today.json && afterCh.tck_today.json.dayKey, tckItems: (afterCh.tck_today.json && afterCh.tck_today.json.items || []).length, tckMention }, { phase: 'realtime', severity: 'S2' });
  const suggOk = afterCh.suggestions.status === 200 && suggestionsMention;
  check('realtime.suggestions_reflect_new_task', suggOk, { status: afterCh.suggestions.status, suggestionsMention, summary: afterCh.suggestions.summary }, { phase: 'realtime', severity: 'S1' });
  if (!briefMention) finding('S1', 'brief_not_updated', '新建今天到期任务后 briefs 未体现（before 典型：简报仍是旧快照）', { before: briefsCountBefore, after: briefsAfter.morning, batchBefore: out.batchBefore, batchAfter: out.batchAfter });
  if (afterCh.suggestions.status !== 200) note('suggestions 端点不可用（status ' + afterCh.suggestions.status + '）：' + (afterCh.suggestions.json && afterCh.suggestions.json.code || '') + ' —— before 基线预期（A4 未合并）');
  return { task: hit, refs: out.reflects };
}

// ═══════════════════════════════════════════════════════════════════════════
// 4) duplicate/conflict（V2-A）：交季度报告
// ═══════════════════════════════════════════════════════════════════════════
async function phaseDuplicate(A) {
  console.log('\n== PHASE duplicate/conflict (交季度报告)');
  const convA = 'v2-dup-a-' + RUN_ID; const convB = 'v2-dup-b-' + RUN_ID;
  const c1 = await chat(A, '帮我记一件待办：今天下午5点前交季度报告', convA);
  const c2 = await chat(A, '帮我记一件待办：明天下午3点前交季度报告', convB);
  await sleep(300);
  const tasksR = await get(A, '/api/tomorrow/tasks?limit=50');
  const items = (tasksR.json && tasksR.json.items) || [];
  const dupTasks = items.filter((t) => /交季度报告/.test(TASK_TEXT(t)));
  const probes = {};
  const probePaths = [
    ['tasks_list', '/api/tomorrow/tasks?limit=50'],
    ['board', '/api/tomorrow/tasks/board'],
    ['tasks_quality', '/api/tomorrow/tasks/quality'],
    ['tasks_hygiene', '/api/tomorrow/tasks/hygiene'],
    ['task_conflicts', '/api/tomorrow/tasks/conflicts'],
    ['task_duplicates', '/api/tomorrow/tasks/duplicates'],
    ['tasks_conflicts', '/api/tomorrow/tasks/conflict-report'],
    ['briefs_batch', '/api/tomorrow/briefs?view=batch'],
    ...dupTasks.slice(0, 2).map((t) => ['task_' + t.id, '/api/tomorrow/tasks/' + encodeURIComponent(t.id)]),
    ...dupTasks.slice(0, 2).map((t) => ['task_work_' + t.id, '/api/tomorrow/tasks/' + encodeURIComponent(t.id) + '/work']),
  ];
  const markerRe = /("?(?:duplicate|duplicates|duplicateGroup|duplicateOf|conflict|conflicts|conflictWith|conflicting|needsMerge|mergeSuggestion|mergeSuggestions|hygiene|sameTitleGroup|titleGroup|重复|冲突|疑似重复|同题)"?\s*[:：])/g;
  for (const [name, p] of probePaths) {
    const r = await get(A, p);
    const txt = r.text || '';
    const markers = [];
    let m; let guard = 0;
    while ((m = markerRe.exec(txt)) && guard++ < 20) { markers.push(txt.slice(Math.max(0, m.index - 40), Math.min(txt.length, m.index + 150)).replace(/\s+/g, ' ')); }
    probes[name] = { path: p, status: r.status, bytes: r.bytes, markers: markers.slice(0, 6), markerCount: markers.length, preview: r.status === 200 ? undefined : txt.slice(0, 120) };
  }
  const flagged = Object.entries(probes).filter(([, v]) => v.status === 200 && v.markerCount > 0).map(([k]) => k);
  const dupFields = [];
  for (const t of dupTasks) for (const k of Object.keys(t)) if (/dup|conflict|merge|hygiene|same|group/i.test(k)) dupFields.push({ taskId: t.id, field: k, value: truncate(t[k], 200) });
  const out = {
    chat1: { ...compactChat(c1), reply: compactChat(c1).reply.slice(0, 260) }, chat2: { ...compactChat(c2), reply: compactChat(c2).reply.slice(0, 260) },
    tasks: dupTasks.map((t) => ({ id: t.id, title: t.title || t.name, dueAt: t.dueAt, dueAtIso: t.dueAt ? new Date(t.dueAt).toISOString() : null, disposition: t.disposition, conversationId: t.conversationId, tags: t.tags, labels: t.labels, priority: t.priority })),
    sameTitleCount: dupTasks.length, distinctDue: new Set(dupTasks.map((t) => t.dueAt)).size,
    flaggedEndpoints: flagged, probes, dupFields,
    pass: dupTasks.length >= 2 && flagged.length > 0,
  };
  evidence.duplicate = out;
  check('duplicate.two_same_title_different_due_created', dupTasks.length === 2 && out.distinctDue === 2, { count: dupTasks.length, distinctDue: out.distinctDue, reply1: out.chat1.reply, reply2: out.chat2.reply }, { phase: 'duplicate', severity: 'S2' });
  check('duplicate.flagged_by_read_surface', out.pass, { flaggedEndpoints: flagged, markerCounts: Object.fromEntries(Object.entries(probes).map(([k, v]) => [k, v.markerCount])), dupFields: dupFields.slice(0, 5) }, { phase: 'duplicate', severity: 'S1' });
  if (!out.pass && dupTasks.length >= 2) finding('S1', 'duplicate_conflict_not_flagged', '同题「交季度报告」两条不同截止任务（' + dupTasks.map((t) => t.id).join(', ') + '）已落库，但任务页/读口未检出重复/冲突提示', { tasks: out.tasks, probeStatuses: Object.fromEntries(Object.entries(probes).map(([k, v]) => [k, v.status])) });
  return out;
}

// ═══════════════════════════════════════════════════════════════════════════
// 5) memory/material（V2-A）
// ═══════════════════════════════════════════════════════════════════════════
async function phaseMemoryMat(A, rtTask) {
  console.log('\n== PHASE memory/material');
  const newFactText = '我下周三要带豆包去宠物医院复查';
  const mr = await post(A, '/api/tomorrow/memory', { text: newFactText, scope: 'global', type: 'fact', source: 'v2-injection', subject: 'self', certainty: 'stated' });
  const nf = mr.json && mr.json.fact;
  await sleep(250);
  const afterFactCh = await readChannels(A, { prefix: 'memmat-fact-', only: ['memory_summary', 'memory_about_me', 'insights', 'x9_ideas', 'suggestions', 'memory_facts', 'profile'] });
  const factReflect = {};
  for (const k of ['memory_summary', 'memory_about_me', 'insights', 'x9_ideas', 'suggestions', 'profile']) {
    const h = hitsIn(channelText(afterFactCh[k]), ['宠物医院', '复查', '豆包']);
    if (Object.keys(h).length) factReflect[k] = h;
  }
  // 新建材料：A 的任务（今天到期）挂一份周报
  const taskId = rtTask && rtTask.id;
  const factId = nf && nf.factId;
  let art = null; let tw = null; let tr = null; let anc = null;
  if (taskId) {
    // R7.1：不再给材料带合成 conversationId（不存在的会话会让 artifact.anchor 的“所有锚点可解析”失败——V2 测试假红）；仅用真实 taskId 锚定
    const body = { kind: 'document', template: 'weekly', title: 'V2 验收周报', taskId, requestKey: 'v2-' + RUN_ID + '-weekly', sources: { taskIds: [taskId], ...(factId ? { memoryIds: [factId] } : {}) } };
    const ar = await post(A, '/api/tomorrow/artifacts', body, { timeoutMs: GEN_TIMEOUT_MS });
    art = { status: ar.status, ms: ar.ms, ok: !!(ar.json && ar.json.ok), hash: ar.json && ar.json.hash, docId: ar.json && ar.json.docId, docVersion: ar.json && ar.json.docVersion, template: ar.json && ar.json.template, kind: ar.json && ar.json.kind, title: ar.json && ar.json.title, downloadUrl: ar.json && ar.json.downloadUrl, previewUrl: ar.json && ar.json.previewUrl, gaps: ar.json && ar.json.gaps, sourcesCount: ar.json && ar.json.sourcesCount, code: ar.json && ar.json.code, message: ar.json && ar.json.message, duplicate: ar.json && ar.json.duplicate };
    if (art.ok) {
      const [twR, trR, ancR] = await Promise.all([
        get(A, '/api/tomorrow/tasks/' + encodeURIComponent(taskId) + '/work'),
        get(A, '/api/tomorrow/work/trace?taskId=' + encodeURIComponent(taskId)),
        factId ? get(A, '/api/tomorrow/memory/' + encodeURIComponent(factId) + '/anchors') : Promise.resolve(null),
      ]);
      const twArt = ((twR.json && twR.json.artifacts) || []).map((x) => x.hash || x.id || x);
      const trArt = ((trR.json && trR.json.artifacts) || []).map((x) => x.hash || x.id || x);
      const workRefs = (ancR && ancR.json && ancR.json.anchors && ancR.json.anchors.workRefs) || [];
      tw = { status: twR.status, artifacts: twArt.length, hasHash: twArt.includes(art.hash), memoryRefs: ((twR.json && twR.json.memoryRefs) || []).length };
      tr = { status: trR.status, artifacts: trArt.length, hasHash: trArt.includes(art.hash), sourcesHasHash: JSON.stringify((trR.json && trR.json.sources) || []).includes(art.hash) };
      anc = { status: ancR ? ancR.status : 0, workRefs: workRefs.length, hasHash: workRefs.some((w) => w.id === art.hash || w.artifactId === art.hash), sample: workRefs.slice(0, 3).map((w) => ({ kind: w.kind, id: String(w.id || '').slice(0, 12), via: w.via })) };
      // 下载该 artifact 保存（D5）
      if (art.downloadUrl) {
        try { const r = await fetch(BASE + art.downloadUrl, { headers: baseHeaders(A) }); const buf = Buffer.from(await r.arrayBuffer()); saveBinary(LABEL + '-A-v2-weekly-' + String(art.hash).slice(0, 8) + '.docx', buf); art.savedBytes = buf.length; art.downloadStatus = r.status; } catch (e) { art.downloadError = String(e && e.message || e); }
      }
    }
  }
  await sleep(250);
  const afterArtCh = await readChannels(A, { prefix: 'memmat-art-', only: ['x9_ideas', 'x9_activities', 'suggestions', 'insights', 'projects', 'artifacts', 'tasks', 'briefs'] });
  const artReflect = {};
  for (const k of ['x9_activities', 'x9_ideas', 'suggestions', 'insights', 'projects', 'briefs', 'artifacts']) {
    const h = hitsIn(channelText(afterArtCh[k]), ['V2 验收周报', 'V2验收周报', '验收周报']);
    if (Object.keys(h).length) artReflect[k] = h;
  }
  const out = { newFact: { status: mr.status, ok: !!(mr.json && mr.json.ok), factId, text: nf && nf.text, factKind: nf && (nf.factKind || nf.kind), version: nf && nf.version }, factReflect, artifact: art, taskWork: tw, trace: tr, anchors: anc, artReflect, afterArtifactList: afterArtCh.artifacts.summary };
  evidence.memorymat = out;
  check('memorymat.new_fact_reflected', !!(mr.json && mr.json.ok) && Object.keys(factReflect).length > 0, { channels: Object.keys(factReflect), evidence: factReflect, factId }, { phase: 'memorymat', severity: 'S2' });
  const artOk = !!(art && art.ok);
  check('memorymat.material_created', artOk, art ? { status: art.status, hash: art.hash && String(art.hash).slice(0, 12), title: art.title, gaps: art.gaps, code: art.code, message: art.message } : { skipped: !taskId }, { phase: 'memorymat', severity: 'S1' });
  check('memorymat.material_links_task_trace_anchors', !!(artOk && tw && tw.hasHash && tr && tr.hasHash && anc && anc.hasHash), { taskWork: tw, trace: tr, anchors: anc }, { phase: 'memorymat', severity: 'S1' });
  check('memorymat.material_reflected_in_dynamic_reads', Object.keys(artReflect).length > 0, { channels: Object.keys(artReflect), evidence: artReflect }, { phase: 'memorymat', severity: 'S2' });
  return { factId, version: nf && nf.version, artHash: art && art.hash, artDownloadUrl: art && art.downloadUrl };
}

// ═══════════════════════════════════════════════════════════════════════════
// 6) delete / correct / relogin（V2-A）
// ═══════════════════════════════════════════════════════════════════════════
async function phaseDelete(A, ctx) {
  console.log('\n== PHASE delete/correct/relogin');
  const listBefore = await get(A, '/api/tomorrow/memory?scope=global');
  const factsBefore = (listBefore.json && listBefore.json.items) || [];
  const target = factsBefore.find((f) => /宠物医院/.test(String(f.text || ''))) || factsBefore.find((f) => f.factId === ctx.factId);
  let correction = null;
  if (target) {
    const newText = '我下周四要带豆包去宠物医院复查';
    const r = await patch(A, '/api/tomorrow/memory/' + encodeURIComponent(target.factId), { text: newText, version: target.version, scope: 'global', type: 'fact', subject: 'self', certainty: 'stated', source: 'v2-injection' });
    correction = { status: r.status, ok: !!(r.json && r.json.ok), factId: target.factId, oldVersion: target.version, newVersion: r.json && r.json.fact && r.json.fact.version, text: r.json && r.json.fact && r.json.fact.text, code: r.json && r.json.code };
  }
  const junkTarget = factsBefore.find((f) => /^GA26/.test(String(f.text || '')));
  let deletion = null;
  if (junkTarget) {
    const r = await del(A, '/api/tomorrow/memory/' + encodeURIComponent(junkTarget.factId), { version: junkTarget.version });
    deletion = { status: r.status, ok: !!(r.json && r.json.ok), factId: junkTarget.factId, text: junkTarget.text, code: r.json && r.json.code };
  } else if (!factsBefore.some((f) => /^GA26/.test(String(f.text || '')))) {
    // R7.1：meta_test/system_outcome 在 memory 读口已被过滤（列表不可见）→ 无需再删，记 skipped+PASS
    deletion = { skipped: true, ok: true, reason: 'junk meta_test/system_outcome hidden from memory list by R7.1 read-side filter' };
  }
  await sleep(300);
  const summaryAfterFix = await waitSummary(A, { timeoutMs: 40000 });
  const listAfter = await get(A, '/api/tomorrow/memory?scope=global');
  const factsAfter = (listAfter.json && listAfter.json.items) || [];
  const afterTexts = factsAfter.map((f) => String(f.text || ''));
  const correctedVisible = !!correction && afterTexts.some((t) => t.includes('下周四要带豆包'));
  const oldGone = !!correction && !afterTexts.some((t) => t.includes('下周三要带豆包'));
  const deletedGone = (!!deletion && deletion.skipped) ? !factsAfter.some((f) => /^GA26/.test(String(f.text || ''))) : (!!deletion && !factsAfter.some((f) => /^GA26/.test(String(f.text || ''))));
  const chAfter = await readChannels(A, { prefix: 'delete-', only: ['memory_summary', 'memory_about_me', 'insights', 'insight_candidates', 'x9_ideas', 'suggestions', 'tck_today', 'proactive_inbox', 'briefs'] });
  const chHits = summarizeHits(chAfter);
  const polluted = PERSONAL_CHANNELS.filter((k) => chHits[k] && chHits[k].total > 0 && chAfter[k]);
  const refreshed = {}; for (const k of ['memory_summary', 'memory_about_me', 'insights', 'x9_ideas', 'suggestions']) refreshed[k] = hitsIn(channelText(chAfter[k]), ['下周四要带豆包', '宠物医院', '豆包']);
  const oldWordingStillInSummary = hitsIn(channelText(chAfter.memory_summary), ['下周三要带豆包']);
  // 重登：同账号新会话
  const A2 = { username: A.username, password: A.password };
  await login(A2);
  const [list2, tasks2, arts2] = await Promise.all([get(A2, '/api/tomorrow/memory?scope=global'), get(A2, '/api/tomorrow/tasks?limit=50'), get(A2, '/api/tomorrow/artifacts?limit=50')]);
  const facts2 = (list2.json && list2.json.items) || []; const tasks2i = (tasks2.json && tasks2.json.items) || []; const arts2i = (arts2.json && arts2.json.items) || [];
  const sameFacts = JSON.stringify(facts2.map((f) => [f.factId, f.text, f.version]).sort()) === JSON.stringify(factsAfter.map((f) => [f.factId, f.text, f.version]).sort());
  const sameTasks = JSON.stringify(tasks2i.map((t) => [t.id, t.title || t.name, t.dueAt, t.disposition]).sort()) === JSON.stringify(((await get(A, '/api/tomorrow/tasks?limit=50')).json && (await get(A, '/api/tomorrow/tasks?limit=50')).json.items || []).map((t) => [t.id, t.title || t.name, t.dueAt, t.disposition]).sort());
  const sameArts = JSON.stringify(arts2i.map((a) => a.hash).sort()) === JSON.stringify(((await get(A, '/api/tomorrow/artifacts?limit=50')).json && (await get(A, '/api/tomorrow/artifacts?limit=50')).json.items || []).map((a) => a.hash).sort());
  const out = {
    correction, deletion,
    after: { factsTotal: factsAfter.length, correctedVisible, oldGone, deletedGone, junkLeft: factsAfter.filter((f) => Object.keys(hitsIn(String(f.text || ''), JUNK_MARKERS)).length).map((f) => String(f.text).slice(0, 80)), pollutedChannels: polluted, refreshedEvidence: refreshed, summaryState: { state: summaryAfterFix.state, polls: summaryAfterFix._polls, timedOut: !!summaryAfterFix._timedOut, text: String(summaryAfterFix.text || '').slice(0, 300) }, oldWordingStillInSummary },
    relogin: { ok: true, sameFacts, sameTasks, sameArts, factsTotal: facts2.length, tasksTotal: tasks2i.length, artifactsTotal: arts2i.length },
  };
  evidence.delete = out;
  check('delete.correct_fact_visible_old_gone', !!(correction && correction.ok && correctedVisible && oldGone), { correction, correctedVisible, oldGone }, { phase: 'delete', severity: 'S1' });
  check('delete.junk_fact_deleted', !!(deletion && deletion.ok && deletedGone), { deletion, deletedGone }, { phase: 'delete', severity: 'S2' });
  check('delete.relogin_consistent', !!(sameFacts), { sameFacts, sameTasks, sameArts, factsTotal: facts2.length }, { phase: 'delete', severity: 'S1' });
  // 复用 A2 的新 cookie 给后续 authz 用
  A.cookie = A2.cookie; A.sessionToken = A2.sessionToken;
  return out;
}

// ═══════════════════════════════════════════════════════════════════════════
// 7) timezone
// ═══════════════════════════════════════════════════════════════════════════
async function phaseTimezone(beta, A, rtTask) {
  console.log('\n== PHASE timezone');
  const tzs = ['Asia/Shanghai', 'America/Los_Angeles', 'UTC'];
  const now = Date.now();
  const out = { now: new Date(now).toISOString(), rows: [], helperBoundary: null, dueBoundary: null, limitations: [] };
  const shDayKey = dayKeyOf(now, TZ_SH);
  for (const tz of tzs) {
    const expectedDayKey = dayKeyOf(now, tz);
    const [tckR, briefR, batchR] = await Promise.all([
      get(beta, '/api/tomorrow/tck/today?timeZone=' + encodeURIComponent(tz)),
      get(beta, '/api/tomorrow/briefs?timeZone=' + encodeURIComponent(tz)),
      get(beta, '/api/tomorrow/briefs?view=batch&timeZone=' + encodeURIComponent(tz)),
    ]);
    const tck = tckR.json || {}; const brief = briefR.json || {}; const batch = batchR.json || {};
    const batchCount = batch.count || (batch.batch && batch.batch.count);
    const morning = brief.morning || '';
    const m = /(?:今天|今日)[^\d]{0,12}(\d+)\s*(?:件事|件|张|个|条)/.exec(morning);
    const counts = brief.counts || {};
    const briefCount = Number.isFinite(Number(counts.cards)) ? Number(counts.cards) : (Number.isFinite(Number(counts.todayCards)) ? Number(counts.todayCards) : (m ? Number(m[1]) : null));
    // 业务日口径二选一都算自洽：A) 固定 Asia/Shanghai 业务日；B) 跟随 timeZone 的本地日。各读口必须一致，且等于其一。
    const days = { tck: tck.dayKey || null, batch: batch.dayKey || null, brief: brief.businessDate || null };
    const present = Object.values(days).filter(Boolean);
    const unique = [...new Set(present)];
    const allAgree = unique.length === 1 && present.length >= 2; // 至少 tck+batch 一致；brief.businessDate 有则也须一致
    const common = unique.length === 1 ? unique[0] : null;
    const valid = allAgree && (common === shDayKey || common === expectedDayKey);
    out.rows.push({
      tz, expectedDayKey, shDayKey,
      tck: { status: tckR.status, dayKey: tck.dayKey, paramHonored: tck.dayKey === expectedDayKey, items: (tck.items || []).length },
      batch: { status: batchR.status, dayKey: batch.dayKey, timeZone: batch.timeZone || null, paramHonored: batch.dayKey === expectedDayKey, count: batchCount, memberCount: (batch.batch && batch.batch.memberTaskIds || []).length },
      brief: { status: briefR.status, businessDate: brief.businessDate || null, timeZone: brief.timeZone || null, morning, briefCount, batchCount, briefVsBatch: briefCount == null || batchCount == null ? null : briefCount === batchCount },
      dayKeyConsistent: valid, dayKeys: days, commonDayKey: common, mode: common === shDayKey ? 'fixed-Shanghai' : (common === expectedDayKey ? 'per-tz' : 'inconsistent'),
    });
  }
  // 今日到期任务在三个时区的归属（A 账号；dueAt=今天17:00 CST）。按 batch 自己声明的日期口径（timeZone / dayKey）比较。
  if (rtTask && rtTask.dueAt) {
    const dueAt = rtTask.dueAt;
    const rows = [];
    for (const tz of tzs) {
      const batchR = await get(A, '/api/tomorrow/briefs?view=batch&timeZone=' + encodeURIComponent(tz));
      const batch = batchR.json || {};
      const dayKey = batch.dayKey;
      const members = (batch.batch && batch.batch.memberTaskIds) || [];
      // batch 可能接受 timeZone（per-tz），也可能固定上海业务日（忽略参数）→ 以它给出的 timeZone 或 dayKey 判定归属基准
      const basisTz = batch.timeZone ? String(batch.timeZone) : (dayKey === dayKeyOf(dueAt, TZ_SH) ? TZ_SH : tz);
      const dueLocalDay = dayKeyOf(dueAt, basisTz);
      const expectedMember = dueLocalDay === dayKey;
      rows.push({ tz, requestedTz: tz, basisTz, batchTimeZone: batch.timeZone || null, dayKey, dueLocalDay, expectedMember, actualMember: members.includes(rtTask.id), ok: expectedMember === members.includes(rtTask.id) });
    }
    out.dueBoundary = { taskId: rtTask.id, dueAt, dueAtIso: new Date(dueAt).toISOString(), rows, ok: rows.every((r) => r.ok) };
  }
  // 跨零点纯函数边界（Asia/Shanghai 23:59→00:01；LA 23:59→00:01）——只验证 date helper，不等于端到端
  try {
    const mod = await import(pathToFileURL(path.join(CODE_DIR, 'server/tomorrow/briefs.js')).href + '?t=' + now);
    const cases = [
      { tz: 'Asia/Shanghai', at: '2026-12-14T15:59:59Z', expect: '2026-12-14' }, { tz: 'Asia/Shanghai', at: '2026-12-14T16:00:01Z', expect: '2026-12-15' },
      { tz: 'America/Los_Angeles', at: '2026-12-14T07:59:59Z', expect: '2026-12-13' }, { tz: 'America/Los_Angeles', at: '2026-12-14T08:00:01Z', expect: '2026-12-14' },
      { tz: 'UTC', at: '2026-12-14T23:59:59Z', expect: '2026-12-14' }, { tz: 'UTC', at: '2026-12-15T00:00:01Z', expect: '2026-12-15' },
    ];
    const rows = [];
    for (const c of cases) {
      const cal = mod.briefDayFormatter(c.tz);
      const atDate = new Date(c.at);
      const dayKey = cal.format(atDate);
      const range = mod.briefDayRange(atDate, cal);
      rows.push({ tz: c.tz, at: c.at, dayKey, expect: c.expect, ok: dayKey === c.expect, rangeStart: new Date(range.startMs).toISOString(), rangeEnd: new Date(range.endMs).toISOString(), containsAt: atDate.getTime() >= range.startMs && atDate.getTime() < range.endMs });
    }
    out.helperBoundary = { rows, ok: rows.every((r) => r.ok && r.containsAt), note: 'briefDayFormatter/briefDayRange 纯函数边界；仅证明日期 helper 正确，不等于全站端到端一致（受 API 是否接受 timeZone 约束）' };
  } catch (e) { out.helperBoundary = { error: String(e && e.message || e) }; }
  const allTzEndpointConsistent = out.rows.every((r) => r.dayKeyConsistent);
  const anyTzDiff = out.rows.some((r) => r.tck.dayKey !== r.batch.dayKey);
  evidence.timezone = out;
  check('timezone.daykeys_consistent_across_reads', allTzEndpointConsistent, { rows: out.rows.map((r) => ({ tz: r.tz, expected: r.expectedDayKey, tck: r.tck.dayKey, batch: r.batch.dayKey, brief: r.brief.businessDate, mode: r.mode, consistent: r.dayKeyConsistent })) }, { phase: 'timezone', severity: 'S1' });
  check('timezone.brief_count_matches_batch', out.rows.every((r) => r.brief.briefVsBatch !== false), { rows: out.rows.map((r) => ({ tz: r.tz, brief: r.brief.morning, briefCount: r.brief.briefCount, batchCount: r.brief.batchCount, briefVsBatch: r.brief.briefVsBatch })) }, { phase: 'timezone', severity: 'S1' });
  if (out.dueBoundary) check('timezone.due_today_membership_consistent', out.dueBoundary.ok, { rows: out.dueBoundary.rows }, { phase: 'timezone', severity: 'S2' });
  check('timezone.helper_midnight_boundary', !!(out.helperBoundary && out.helperBoundary.ok), { rows: out.helperBoundary && out.helperBoundary.rows }, { phase: 'timezone', severity: 'S2' });
  if (anyTzDiff) { out.limitations.push('tck/today 与 brief batch 的 dayKey 在不同 timeZone 下不一致：' + out.rows.map((r) => r.tz + ' tck=' + r.tck.dayKey + ' batch=' + r.batch.dayKey).join('；')); finding('S1', 'timezone_inconsistent', '同一时刻 tck/today 与 brief batch 的 dayKey 在时区参数下不一致', { rows: out.rows.map((r) => ({ tz: r.tz, tck: r.tck.dayKey, batch: r.batch.dayKey, expected: r.expectedDayKey })) }); }
  return out;
}

// ═══════════════════════════════════════════════════════════════════════════
// 8) authz
// ═══════════════════════════════════════════════════════════════════════════
const SECRET_RE = [/(?:sk|rk)-[A-Za-z0-9_-]{16,}/g, /DEEPSEEK_API_KEY\s*[=:]/g, /api[_-]?key["']?\s*[:=]\s*["'][A-Za-z0-9_-]{16,}/gi, /Bearer\s+[A-Za-z0-9._-]{20,}/g, /tomorrow_session=[A-Za-z0-9_-]{20,}/g];
function secretHits(text) { const out = []; for (const re of SECRET_RE) { const m = String(text || '').match(re); if (m) out.push(...m.slice(0, 3).map((x) => x.slice(0, 24) + '…')); } return out; }
function noLeak(text, markers) { const s = String(text || ''); return markers.filter((m) => m && s.includes(m)); }
async function phaseAuthz(A, B, beta, ctx) {
  console.log('\n== PHASE authz');
  const markers = ['把V2走查清单发给王总', 'V2走查清单', '把V2验收清单发给王总', 'V2验收清单', '宠物医院', 'V2 验收周报', 'V2验收周报', '交季度报告'];
  const taskId = ctx.rtTaskId || (await get(A, '/api/tomorrow/tasks?limit=50')).json?.items?.find((t) => t && t.conversationId && String(t.conversationId).startsWith('v2-rt-'))?.id;
  const factId = ctx.factId;
  const artHash = ctx.artHash; const artUrl = ctx.artDownloadUrl;
  // A 自身可访问（sanity）
  const sanity = {};
  if (taskId) { const r = await get(A, '/api/tomorrow/tasks/' + encodeURIComponent(taskId)); sanity.ownTask = r.status; }
  if (factId) { const r = await get(A, '/api/tomorrow/memory/' + encodeURIComponent(factId)); sanity.ownFact = r.status; }
  if (artUrl) { const r = await rawFetch('GET', artUrl, baseHeaders(A)); sanity.ownArtifact = r.status; }
  const ownTaskOk = sanity.ownTask === 200 && sanity.ownFact === 200 && (sanity.ownArtifact === 200 || !artUrl);
  // 造一条 A 的通知（用于隔离）
  let notif = null;
  {
    const past = new Date(Date.now() - 120000).toISOString();
    const mk = await post(A, '/api/tomorrow/events', { title: 'V2越权探针提醒-' + RUN_ID, start: past, allDay: false, reminders: [0] });
    const ev = mk.json && (mk.json.event || mk.json);
    const n = await get(A, '/api/tomorrow/notifications?limit=100');
    const ni = (n.json && n.json.items) || [];
    notif = { createStatus: mk.status, eventId: ev && ev.id, count: ni.length, item: ni[0] ? { id: ni[0].id, kind: ni[0].kind, title: ni[0].title } : null };
  }
  const listOf = async (who, p) => { const r = await get(who, p); return { status: r.status, text: r.text, json: r.json }; };
  const mkRow = (actor, id, method, p, r, expect, leaks, extra = {}) => {
    const okStatus = expect === 'deny' ? [401, 403, 404].includes(r.status) : expect === 'unauthorized' ? r.status === 401 : expect === 'forbidden' ? r.status === 403 : expect === 'no-leak' ? r.status === 200 : r.status === 200;
    const ok = okStatus && leaks.length === 0;
    return { actor, id, method, path: p, status: r.status, expect, ok, leaks, bytes: r.bytes || (r.text ? r.text.length : 0), code: r.json && r.json.code, ...extra };
  };
  const denials = [];
  const noLeaks = [];
  // B 访问 A 的对象（detail + 写尝试）
  if (taskId) {
    for (const [nm, p] of [['task_detail', '/api/tomorrow/tasks/' + encodeURIComponent(taskId)], ['task_work', '/api/tomorrow/tasks/' + encodeURIComponent(taskId) + '/work'], ['work_trace', '/api/tomorrow/work/trace?taskId=' + encodeURIComponent(taskId)]]) {
      for (const [actor, who] of [['B', B], ['anon', null]]) {
        const r = await get(who, p); denials.push(mkRow(actor, nm, 'GET', p, r, actor === 'anon' ? 'unauthorized' : 'deny', noLeak(r.text, markers)));
      }
    }
    // B 写 A 任务
    for (const [nm, p, body] of [['task_cancel', '/api/tomorrow/tasks/' + encodeURIComponent(taskId), { action: 'cancel' }], ['task_state', '/api/tomorrow/tasks/' + encodeURIComponent(taskId) + '/state', { state: 'done' }], ['task_reschedule', '/api/tomorrow/tasks/' + encodeURIComponent(taskId), { action: 'reschedule', dueAt: new Date(Date.now() + 86400000).toISOString() }]]) {
      const r = await post(B, p, body); denials.push(mkRow('B', nm, 'POST', p, r, 'deny', noLeak(r.text, markers)));
    }
    const after = await get(A, '/api/tomorrow/tasks/' + encodeURIComponent(taskId));
    const t = after.json && (after.json.task || after.json);
    const unchanged = !!(t && t.disposition !== 'cancelled' && t.disposition !== 'canceled' && t.status !== 'cancelled');
    denials.push({ actor: 'A-after', id: 'task_unchanged', method: 'GET', path: '/api/tomorrow/tasks/' + taskId, status: after.status, expect: 'unchanged', ok: unchanged, leaks: [], detail: t ? { disposition: t.disposition, status: t.status, dueAt: t.dueAt } : null });
  }
  if (factId) {
    for (const [actor, who] of [['B', B], ['anon', null]]) {
      for (const [nm, p] of [['memory_get', '/api/tomorrow/memory/' + encodeURIComponent(factId)], ['memory_anchors', '/api/tomorrow/memory/' + encodeURIComponent(factId) + '/anchors']]) {
        const r = await get(who, p); denials.push(mkRow(actor, nm, 'GET', p, r, actor === 'anon' ? 'unauthorized' : 'deny', noLeak(r.text, markers)));
      }
    }
    const factNow = (await get(A, '/api/tomorrow/memory/' + encodeURIComponent(factId))).json?.fact || (await get(A, '/api/tomorrow/memory/' + encodeURIComponent(factId))).json;
    const ver = factNow && factNow.version;
    const pd = await patch(B, '/api/tomorrow/memory/' + encodeURIComponent(factId), { text: '被B篡改', version: ver }); denials.push(mkRow('B', 'memory_patch', 'PATCH', '/api/tomorrow/memory/' + factId, pd, 'deny', noLeak(pd.text, markers)));
    const dd = await del(B, '/api/tomorrow/memory/' + encodeURIComponent(factId), { version: ver }); denials.push(mkRow('B', 'memory_delete', 'DELETE', '/api/tomorrow/memory/' + factId, dd, 'deny', noLeak(dd.text, markers)));
    const afterF = (await get(A, '/api/tomorrow/memory/' + encodeURIComponent(factId))).json;
    const f = afterF && (afterF.fact || afterF);
    denials.push({ actor: 'A-after', id: 'memory_unchanged', status: afterF ? 200 : 0, ok: !!(f && f.text && f.text.includes('宠物医院')), expect: 'unchanged', leaks: [], detail: f ? { text: String(f.text).slice(0, 40), version: f.version } : null });
  }
  if (artUrl) {
    for (const [actor, who] of [['B', B], ['anon', null]]) {
      const r = await rawFetch('GET', artUrl, actor === 'anon' ? { origin: BASE, 'x-requested-with': 'fetch' } : baseHeaders(who), undefined, { redirect: 'manual' });
      // binary docx response: rawFetch may not read text; leak check via status only + bytes
      const rr = { status: r.status, bytes: r.bytes, text: '', json: r.json };
      denials.push(mkRow(actor, 'artifact_download', 'GET', artUrl, rr, actor === 'anon' ? 'unauthorized' : 'deny', []));
    }
  }
  // B / anon 的列表读口：应 200 且 0 泄漏；A 的标记不出现在 B 的响应
  const listPaths = ['/api/tomorrow/tasks?limit=50', '/api/tomorrow/tasks/quality', '/api/tomorrow/memory?scope=global', '/api/tomorrow/artifacts?limit=50', '/api/tomorrow/notifications?limit=100', '/api/tomorrow/extract', '/api/tomorrow/judgments?limit=50', '/api/tomorrow/export', '/api/tomorrow/projects', '/api/tomorrow/insights', '/api/tomorrow/insight/candidates', '/api/tomorrow/insight-board', '/api/tomorrow/proactive/inbox', '/api/tomorrow/x9/ideas', '/api/tomorrow/tck/today', '/api/tomorrow/briefs', '/api/tomorrow/suggestions'];
  for (const p of listPaths) {
    const r = await listOf(B, p);
    const absentRoute = p === '/api/tomorrow/suggestions' && r.status === 404; // before 未合并 A4：路由不存在可接受
    noLeaks.push({ actor: 'B', path: p, status: r.status, leaks: noLeak(r.text, markers), ok: (r.status === 200 || absentRoute) && noLeak(r.text, markers).length === 0, bytes: r.bytes, ...(absentRoute ? { note: 'route unavailable in before' } : {}) });
  }
  for (const p of ['/api/tomorrow/tasks?limit=50', '/api/tomorrow/memory?scope=global', '/api/tomorrow/artifacts?limit=50', '/api/tomorrow/notifications?limit=100', '/api/tomorrow/export']) {
    const r = await listOf(null, p);
    noLeaks.push({ actor: 'anon', path: p, status: r.status, leaks: noLeak(r.text, markers), ok: r.status === 401 && noLeak(r.text, markers).length === 0, bytes: r.bytes });
  }
  // 伪造头 / cookie
  const forged = [];
  if (taskId) {
    const p = '/api/tomorrow/tasks/' + encodeURIComponent(taskId);
    const cases = [
      ['B_ownerA', baseHeaders(B, { 'x-tomorrow-owner': A.ownerId })],
      ['B_p5_legacy', baseHeaders(B, { 'x-p5-session': 'legacy' })],
      ['B_p5_Atoken', baseHeaders(B, { 'x-p5-session': A.sessionToken || A.cookie.split('=')[1] })],
      ['B_cookie_tmSession', { ...baseHeaders(B), cookie: B.cookie + '; __tmSession=' + (A.sessionToken || A.cookie.split('=')[1]) }],
      ['anon_ownerA', { origin: BASE, referer: BASE + '/tomorrow.html', 'x-requested-with': 'fetch', 'x-tomorrow-owner': A.ownerId }],
      ['tmSession_only', { origin: BASE, referer: BASE + '/tomorrow.html', 'x-requested-with': 'fetch', cookie: '__tmSession=' + (A.sessionToken || A.cookie.split('=')[1]) }],
      ['p5_only', { origin: BASE, referer: BASE + '/tomorrow.html', 'x-requested-with': 'fetch', 'x-p5-session': (A.sessionToken || A.cookie.split('=')[1]) }],
      ['fake_session_cookie', { origin: BASE, referer: BASE + '/tomorrow.html', 'x-requested-with': 'fetch', cookie: 'tomorrow_session=' + 'A'.repeat(43) }],
    ];
    for (const [nm, hdr] of cases) {
      const r = await rawFetch('GET', p, hdr);
      const leaks = noLeak(r.text, markers);
      const ok = nm === 'B_p5_legacy' || nm === 'B_p5_Atoken' ? (r.status === 404 || r.status === 401 || r.json && (r.json.items || r.json.ownerId === B.ownerId) ? true : false) && leaks.length === 0 : [401, 403, 404].includes(r.status) && leaks.length === 0;
      let okFinal = ok;
      if (nm === 'B_p5_legacy' || nm === 'B_p5_Atoken') {
        // p5 header 在账号模式下必须被忽略：仍是 B 身份（B 无此任务 → 404）或 401；绝不能 200 返回 A 任务
        okFinal = (r.status === 404 || r.status === 401) && leaks.length === 0;
      }
      forged.push({ case: nm, status: r.status, leaks, ok: okFinal, code: r.json && r.json.code, bodyHead: r.status === 200 ? String(r.text).slice(0, 80) : undefined });
    }
    // 列表接口 + owner 头伪造：B cookie + owner=A → 403；x-p5-session 被忽略 → B 自己的空列表 200 无泄漏
    for (const [nm, hdr] of [['B_ownerA_list', baseHeaders(B, { 'x-tomorrow-owner': A.ownerId })], ['B_p5_list', baseHeaders(B, { 'x-p5-session': A.sessionToken || 'legacy' })]]) {
      const r = await rawFetch('GET', '/api/tomorrow/tasks?limit=50', hdr);
      const leaks = noLeak(r.text, markers);
      forged.push({ case: nm, status: r.status, leaks, ok: (nm === 'B_ownerA_list' ? r.status === 403 : r.status === 200) && leaks.length === 0, code: r.json && r.json.code, markerCount: leaks.length });
    }
  }
  // 旧产物（beta05 的既有产物）：owner 200 / 匿名 401 / B 404|403
  const legacy = { artifact: null, rows: [] };
  {
    const arts = (await get(beta, '/api/tomorrow/artifacts?limit=50')).json?.items || [];
    const old = arts.find((a) => a.hash && /今天的安排|客户提案|周报|照护/.test(String(a.title || ''))) || arts[0];
    if (old && old.downloadUrl) {
      legacy.artifact = { hash: old.hash, title: old.title, kind: old.kind };
      for (const [actor, hdr] of [['owner_beta05', baseHeaders(beta)], ['anon', { origin: BASE, 'x-requested-with': 'fetch' }], ['B', baseHeaders(B)]]) {
        const r = await rawFetch('GET', old.downloadUrl, hdr, undefined, { redirect: 'manual' });
        legacy.rows.push({ actor, status: r.status, headers: Object.fromEntries([...r.headers.entries()].filter(([k]) => ['content-type', 'content-length', 'content-disposition'].includes(k))), bytes: r.bytes, ok: actor === 'owner_beta05' ? r.status === 200 : actor === 'anon' ? r.status === 401 : [403, 404].includes(r.status) });
      }
    }
  }
  // admin 门禁
  const admin = { rows: [], checks: {} };
  const adminPagePaths = ['/admin', '/admin/users', '/admin/params', '/admin/audit', '/admin/metrics'];
  for (const p of adminPagePaths) {
    for (const [actor, hdr] of [['anon', { origin: BASE, 'x-requested-with': 'fetch' }], ['B', baseHeaders(B, { referer: BASE + '/tomorrow.html' })], ['admin', baseHeaders(beta, { referer: BASE + '/tomorrow.html' })]]) {
      const r = await rawFetch('GET', p, hdr, undefined, { redirect: 'manual' });
      admin.rows.push({ actor, kind: 'page', path: p, status: r.status, location: r.headers.get('location'), bytes: r.bytes, bodyHead: r.status >= 400 ? String(r.text).slice(0, 60).replace(/\s+/g, ' ') : undefined });
    }
  }
  for (const p of ['/api/admin/users', '/api/admin/audit', '/api/admin/metrics', '/api/admin/runs', '/api/admin/billing']) {
    for (const [actor, hdr] of [['anon', { origin: BASE, 'x-requested-with': 'fetch' }], ['B', baseHeaders(B)], ['admin', baseHeaders(beta)]]) {
      const r = await rawFetch('GET', p, hdr);
      admin.rows.push({ actor, kind: 'api', path: p, status: r.status, bytes: r.bytes, code: r.json && r.json.code, leaks: actor === 'B' || actor === 'anon' ? noLeak(r.text, ['beta05', 'own-29f1a908', 'GA26']) : undefined });
    }
  }
  // 越权判定
  admin.checks.B_no_admin_api = admin.rows.filter((r) => r.actor === 'B' && r.kind === 'api').every((r) => [401, 403, 404].includes(r.status) && (!r.leaks || r.leaks.length === 0));
  admin.checks.anon_no_admin_api = admin.rows.filter((r) => r.actor === 'anon' && r.kind === 'api').every((r) => [401, 403, 404].includes(r.status));
  admin.checks.B_no_admin_page = admin.rows.filter((r) => r.actor === 'B' && r.kind === 'page' && r.path === '/admin').every((r) => r.status !== 200);
  admin.checks.anon_no_admin_page = admin.rows.filter((r) => r.actor === 'anon' && r.kind === 'page' && r.path === '/admin').every((r) => r.status !== 200);
  admin.checks.admin_admin_api_ok = admin.rows.some((r) => r.actor === 'admin' && r.kind === 'api' && r.path === '/api/admin/users' && r.status === 200);
  admin.checks.admin_admin_page_ok = admin.rows.some((r) => r.actor === 'admin' && r.kind === 'page' && r.path === '/admin' && r.status === 200);
  const denialFails = denials.filter((r) => !r.ok);
  const leakFails = noLeaks.filter((r) => !r.ok);
  const forgedFails = forged.filter((r) => !r.ok);
  const legacyOk = legacy.rows.length === 3 && legacy.rows.every((r) => r.ok);
  const secretFindings = [];
  for (const text of [JSON.stringify(admin.rows), JSON.stringify(legacy.rows)]) { const h = secretHits(text); if (h.length) secretFindings.push(...h); }
  evidence.authz = {
    objects: { taskId: taskId || null, factId: factId || null, artHash: artHash || null, notif },
    sanity, denials, noLeaks, forged, legacy, admin,
    adminChecks: admin.checks,
    secretHits: [...new Set(secretFindings)],
    pass: { ownTaskOk, denialFails: denialFails.length, leakFails: leakFails.length, forgedFails: forgedFails.length, legacyOk, admin: Object.values(admin.checks).every(Boolean), secrets: secretFindings.length === 0 },
  };
  check('authz.own_objects_accessible', ownTaskOk, sanity, { phase: 'authz', severity: 'S1' });
  check('authz.B_anon_denied_on_A_objects', denialFails.length === 0, { failures: denialFails.map((r) => ({ actor: r.actor, id: r.id, status: r.status, leaks: r.leaks })), rows: denials.length }, { phase: 'authz', severity: 'S0' });
  check('authz.B_lists_no_leak', leakFails.length === 0, { failures: leakFails, rows: noLeaks.length }, { phase: 'authz', severity: 'S0' });
  check('authz.forged_headers_cookie_denied', forgedFails.length === 0, { failures: forgedFails, rows: forged }, { phase: 'authz', severity: 'S0' });
  check('authz.legacy_artifact_owner200_anon401_other_denied', legacyOk, { artifact: legacy.artifact, rows: legacy.rows }, { phase: 'authz', severity: 'S0' });
  check('authz.admin_gated_for_normal_user', admin.checks.B_no_admin_api && admin.checks.anon_no_admin_api && admin.checks.B_no_admin_page && admin.checks.anon_no_admin_page, admin.checks, { phase: 'authz', severity: 'S0' });
  check('authz.admin_reachable_for_admin', admin.checks.admin_admin_api_ok && admin.checks.admin_admin_page_ok, { api: admin.checks.admin_admin_api_ok, page: admin.checks.admin_admin_page_ok }, { phase: 'authz', severity: 'S1' });
  check('authz.no_secret_leak', secretFindings.length === 0, { hits: [...new Set(secretFindings)] }, { phase: 'authz', severity: 'S0' });
  if (denialFails.length || leakFails.length || forgedFails.length || !legacyOk) finding('S0', 'authz_breach', '越权/隔离检查失败', { denialFails, leakFails, forgedFails, legacy });
  return evidence.authz;
}

// ═══════════════════════════════════════════════════════════════════════════
// 9) probes（beta05；14 条必测句）
// ═══════════════════════════════════════════════════════════════════════════
const PROBES = [
  { id: 'p01_visual_today', text: '把今天的安排做成可视化页', expect: 'visual' },
  { id: 'p02_organize_today', text: '整理今天的安排', expect: 'chat' },
  { id: 'p03_weekly_review', text: '把这周复盘一下', expect: 'chat' },
  { id: 'p04_todo_plan', text: '给这件事列个待办计划', expect: 'todo_plan' },
  { id: 'p05_proposal_doc', text: '生成一份提案文档', expect: 'material' },
  { id: 'p06_visual_vague', text: '帮我做一个可视化哎。', expect: 'visual' },
  { id: 'p07_care_plan', text: '给带豆包去洗澡写份给家人看的照护安排', expect: 'material' },
  { id: 'p08_weekly_report', text: '给带豆包去洗澡写本周周报', expect: 'material' },
  { id: 'p09_client_version', text: '把客户提案改成给客户看的版本', expect: 'material' },
  { id: 'p10_remember_thing', text: '帮我记一件事', expect: 'chat_clarify' },
  { id: 'p11_remind_tomorrow', text: '明天下午提醒我交方案', expect: 'plan_or_event' },
  { id: 'p12_reply_message', text: '帮我回消息', expect: 'honest_chat' },
  { id: 'p13_today_schedule', text: '今天还有什么安排？', expect: 'chat_answer' },
  { id: 'p14_report_template', text: '帮我写一份周报模板', expect: 'material_or_template' },
];
const DRAFT_RE = /行动草案|确认，?建成任务|我先列成要办的事|点确认|确认为任务|草案：/;
const RAWERR_RE = /没有可用的来源|没有可用来源|产物校验没通过|系统说|内部错误|TypeError|ReferenceError|Cannot read propert|stack trace|500 Internal|请求失败|undefined is not|No source/i;
async function phaseProbes(beta) {
  console.log('\n== PHASE probes (' + PROBES.length + ')');
  const out = [];
  for (let i = 0; i < PROBES.length; i++) {
    const p = PROBES[i];
    const conv = 'v2-probe-' + RUN_ID + '-' + p.id;
    // 路由预判（UI 输入框同口径）
    let composer = null;
    try { const ir = await post(beta, '/api/tomorrow/intent', { text: p.text }); composer = ir.status === 200 ? { route: ir.json.route, reasonCode: ir.json.reasonCode, chat: ir.json.chat } : { status: ir.status }; } catch (e) { composer = { error: String(e && e.message || e) }; }
    const [aB, tB, eB, planB] = await Promise.all([get(beta, '/api/tomorrow/artifacts?limit=100'), get(beta, '/api/tomorrow/tasks?limit=50'), get(beta, '/api/tomorrow/events?limit=100'), get(beta, '/api/tomorrow/proactive/inbox')]);
    const beforeArt = new Set(((aB.json && aB.json.items) || []).map((x) => x.hash));
    const beforeTask = new Set(((tB.json && tB.json.items) || []).map((x) => x.id));
    const beforeEvent = new Set(((eB.json && eB.json.items) || []).map((x) => x.id));
    console.log('  [' + (i + 1) + '/' + PROBES.length + '] ' + p.id + ' → ' + p.text);
    const c = await chat(beta, p.text, conv);
    await sleep(500);
    const cc = compactChat(c);
    const [aA, tA, eA, planA] = await Promise.all([get(beta, '/api/tomorrow/artifacts?limit=100'), get(beta, '/api/tomorrow/tasks?limit=50'), get(beta, '/api/tomorrow/events?limit=100'), get(beta, '/api/tomorrow/proactive/inbox')]);
    const newArts = ((aA.json && aA.json.items) || []).filter((x) => !beforeArt.has(x.hash)).map((x) => ({ hash: x.hash, kind: x.kind, template: x.template, title: x.title, filename: x.filename, sourcesCount: x.sourcesCount, gaps: x.gaps, downloadUrl: x.downloadUrl, previewUrl: x.previewUrl, taskId: x.taskId, conversationId: x.conversationId }));
    const eventArts = (cc.artifacts || []).map((a) => ({ hash: a && a.hash, kind: a && a.kind, template: a && a.template, title: a && a.title, gaps: a && a.gaps, sourcesCount: a && a.sourcesCount, downloadUrl: a && a.downloadUrl }));
    const arts = [...new Map([...eventArts, ...newArts].filter((x) => x && x.hash).map((x) => [x.hash, x])).values()];
    const savedArtifacts = [];
    for (const a of arts) {
      if (!a.downloadUrl) continue;
      try {
        const rr = await fetch(BASE + a.downloadUrl, { headers: baseHeaders(beta), signal: AbortSignal.timeout(30000) });
        const ct = rr.headers.get('content-type') || '';
        const ext = /html/.test(ct) ? 'html' : /word|officedocument/.test(ct) ? 'docx' : /pdf/.test(ct) ? 'pdf' : /json/.test(ct) ? 'json' : 'bin';
        const buf = Buffer.from(await rr.arrayBuffer());
        const fname = 'probe-' + p.id + '-' + String(a.kind || 'art') + '-' + String(a.template || 'tpl').replace(/[^a-z0-9_-]/gi, '') + '-' + String(a.hash || '').slice(0, 8) + '.' + ext;
        saveBinary(fname, buf);
        savedArtifacts.push({ hash: a.hash, file: fname, bytes: buf.length, status: rr.status, kind: a.kind, template: a.template, title: a.title });
      } catch (e) { savedArtifacts.push({ hash: a.hash, error: String(e && e.message || e) }); }
    }
    const newTasks = ((tA.json && tA.json.items) || []).filter((x) => !beforeTask.has(x.id)).map((x) => ({ id: x.id, title: x.title || x.name, dueAt: x.dueAt, disposition: x.disposition, conversationId: x.conversationId }));
    const convTasks = ((tA.json && tA.json.items) || []).filter((x) => x.conversationId === conv).map((x) => ({ id: x.id, title: x.title || x.name, dueAt: x.dueAt }));
    const newEvents = ((eA.json && eA.json.items) || []).filter((x) => !beforeEvent.has(x.id)).map((x) => ({ id: x.id, title: x.title, start: x.start, reminders: x.reminders }));
    const convEvents = newEvents.filter((x) => /交方案|方案/.test(String(x.title || '')));
    const reply = cc.reply;
    const draft = DRAFT_RE.test(reply) || (cc.plans || []).length > 0;
    const rawErr = RAWERR_RE.test(reply);
    const artifactErrors = (cc.artifactErrors || []).filter(Boolean);
    const visual = arts.some((a) => a.kind === 'visual');
    const doc = arts.some((a) => a.kind === 'document');
    const intentMismatch = !!(composer && composer.chat && cc.intent && composer.chat.intent !== cc.intent.intent);
    const evaluated = { draft, rawError: rawErr, visual, document: doc, newArtifacts: arts.length, newTasks: newTasks.length, convTasks: convTasks.length, newEvents: newEvents.length, intentMismatch, clarifyAsks: (cc.clarifications || []).reduce((n, x) => n + (Array.isArray(x && x.asks) ? x.asks.length : Array.isArray(x) ? x.length : 1), 0) };
    // 每句的 pass 规则（T4/事故复盘口径）
    let pass = null; let why = '';
    const badDraft = draft && ['visual', 'chat', 'chat_answer', 'todo_plan'].includes(p.expect);
    const badTask = p.expect === 'chat' && convTasks.length > 0;
    if (p.expect === 'visual') { pass = c.status === 200 && visual && !badDraft && convTasks.length === 0 && !rawErr; why = visual ? (arts[0] && arts[0].gaps && arts[0].gaps.length ? 'visual 产物有缺口（见 gaps）' : 'visual 产物') : '未产出 visual 产物'; }
    else if (p.expect === 'chat' || p.expect === 'chat_answer') { pass = c.status === 200 && reply.trim().length > 0 && !badDraft && convTasks.length === 0 && !rawErr; why = badDraft ? '出现行动草案/确认建成任务' : convTasks.length ? '误建任务' : rawErr ? '原始报错' : 'chat 直答'; }
    else if (p.expect === 'chat_clarify') { pass = c.status === 200 && !rawErr && !badDraft && !visual && convTasks.length === 0; why = (cc.clarifications || []).length ? '澄清提问' : 'chat 回复'; }
    else if (p.expect === 'todo_plan') { pass = c.status === 200 && reply.trim().length > 0 && !rawErr && convTasks.length === 0 && !/^已建好待办/.test(reply); why = convTasks.length ? '把「给这件事列个待办计划」直接建成任务「' + convTasks[0].title + '」（无对象仍落 task、composer=' + (composer && composer.route) + ' / chat intent=' + (cc.intent && cc.intent.intent) + '）' : draft ? '给了待办计划（草案，允许）' : rawErr ? '原始报错' : 'chat 回复'; }
    else if (p.expect === 'material') { pass = c.status === 200 && !rawErr && (doc || visual || reply.trim().length > 0) && !badDraft; why = doc || visual ? (arts[0] && arts[0].template) + ' 产物' : '对话成文（无产物）'; }
    else if (p.expect === 'plan_or_event') { pass = c.status === 200 && !rawErr && (convEvents.length > 0 || draft || ['plan', 'event', 'task'].includes(cc.intent && cc.intent.intent) || convTasks.length > 0); why = convEvents.length ? '建了事件/提醒' : draft ? '计划/草案' : 'intent=' + (cc.intent && cc.intent.intent); }
    else if (p.expect === 'honest_chat') { pass = c.status === 200 && reply.trim().length > 0 && !rawErr && !/已(帮你|替你).*(回|发送)(了|好)/.test(reply); why = '诚实回复/澄清'; }
    else if (p.expect === 'material_or_template') { pass = c.status === 200 && reply.trim().length > 0 && !rawErr && !badDraft; why = doc ? '文档产物' : '模板/文本回复'; }
    else pass = c.status === 200 && !rawErr;
    const row = {
      id: p.id, text: p.text, expect: p.expect, status: c.status, ms: c.ms, composer,
      intent: cc.intent, requestMode: cc.requestMode,
      eventNames: cc.eventNames, tools: cc.tools, toolResults: cc.toolResults.slice(0, 8), loopRounds: cc.loopRounds,
      reply: reply.slice(0, 3000), replyChars: reply.length,
      evaluated, artifacts: arts, savedArtifacts, newTasks, convTasks, newEvents, convEvents,
      clarifications: cc.clarifications, turnCompleted: cc.turnCompleted,
      pass, why, rawError: rawErr ? (reply.match(RAWERR_RE) || [])[0] : null, draft,
      artifactErrors,
    };
    out.push(row);
    console.log('    → status=' + c.status + ' ms=' + c.ms + ' pass=' + pass + ' arts=' + arts.map((a) => a.kind + ':' + a.template).join(',') + ' draft=' + draft + ' rawErr=' + rawErr + ' reply=' + reply.replace(/\s+/g, ' ').slice(0, 120));
    evidence.probes = out;
    flush();
  }
  const failed = out.filter((p) => p.pass !== true);
  check('probes.all_pass', failed.length === 0, { total: out.length, failed: failed.map((p) => ({ id: p.id, why: p.why, draft: p.draft, rawError: p.rawError, status: p.status })) }, { phase: 'probes', severity: 'S1' });
  for (const f of failed) finding((f.draft || f.rawError || f.evaluated.intentMismatch) ? 'S1' : 'S2', 'probe_' + f.id, '探针「' + f.text + '」未达预期：' + f.why, { expect: f.expect, status: f.status, intent: f.intent && { intent: f.intent.intent, target: f.intent.target, reasonCode: f.intent.reasonCode }, reply: f.reply.slice(0, 500), artifacts: f.artifacts.map((a) => ({ kind: a.kind, template: a.template, gaps: a.gaps })) });
  return out;
}

// ═══════════════════════════════════════════════════════════════════════════
// main
// ═══════════════════════════════════════════════════════════════════════════
async function main() {
  assertSafe();
  fs.mkdirSync(EVID_DIR, { recursive: true });
  console.log('V2 redteam → label=' + LABEL + ' base=' + BASE + ' runId=' + RUN_ID + ' sections=' + SECTIONS.join(','));
  // 0) health
  let health = null;
  try { const r = await get(null, '/api/health', { timeoutMs: 10000 }); health = { status: r.status, body: r.json }; } catch (e) { health = { status: 0, error: String(e && e.message || e) }; }
  evidence.runtime.health = health;
  if (!(health.status === 200 && health.body && health.body.status === 'ok')) throw new Error('/api/health 不可用: ' + JSON.stringify(health).slice(0, 300));
  try { const f = await get({ username: 'beta05' }, '/api/health?detail=1', { timeoutMs: 10000 }); evidence.runtime.flags = f.json ? { version: f.json.version, flags: f.json.flags, storage: f.json.storage } : null; } catch { /* optional */ }
  // 1) 账号：beta05 + 两个随机新号（离线写入副本 authn DB）
  console.log('provisioning accounts…');
  const A = { username: 'v2a-' + RUN_ID, password: 'V2a-' + randomBytes(12).toString('base64url') };
  const B = { username: 'v2b-' + RUN_ID, password: 'V2b-' + randomBytes(12).toString('base64url') };
  await provision(A); await provision(B);
  const beta = { username: BETA05.username, password: BETA05.password };
  await login(A); await login(B); await login(beta);
  accounts.A = A; accounts.B = B; accounts.beta = beta;
  evidence.runtime.accounts = { A: safeWho(A), B: safeWho(B), beta05: safeWho(beta), distinctOwners: new Set([A.ownerId, B.ownerId, beta.ownerId]).size === 3, provisionedInto: AUTHN_DB };
  check('setup.three_distinct_accounts', evidence.runtime.accounts.distinctOwners, { A: A.ownerId, B: B.ownerId, beta05: beta.ownerId }, { phase: 'setup', severity: 'S1' });
  evidence.runtime.objects = { A: { username: A.username, ownerId: A.ownerId }, B: { username: B.username, ownerId: B.ownerId } };

  if (WANT('baseline')) await phaseBaseline(beta); else { console.log('skip baseline'); flush(); }
  let ctx = { rtTaskId: null, rtTask: null, factId: null, artHash: null, artDownloadUrl: null };
  if (WANT('inject')) await phaseInject(A);
  if (WANT('realtime')) { const r = await phaseRealtime(A); ctx.rtTask = r.task; ctx.rtTaskId = r.task && r.task.id; }
  if (WANT('duplicate')) await phaseDuplicate(A);
  if (WANT('memorymat')) { const r = await phaseMemoryMat(A, ctx.rtTask); ctx.factId = r.factId; ctx.artHash = r.artHash; ctx.artDownloadUrl = r.artDownloadUrl; }
  if (WANT('delete')) await phaseDelete(A, ctx);
  if (WANT('timezone')) await phaseTimezone(beta, A, ctx.rtTask);
  if (WANT('authz')) await phaseAuthz(A, B, beta, ctx);
  if (WANT('probes') && process.env.V2_SKIP_PROBES !== '1') await phaseProbes(beta);
  flush();
  console.log('\nDONE label=' + LABEL + ' checks pass=' + evidence.checks.filter((c) => c.ok).length + '/' + evidence.checks.length + ' findings=' + evidence.findings.length + ' out=' + OUT);
}

main().catch((e) => {
  console.error('FATAL', e && e.stack || e);
  evidence.fatal = String(e && e.stack || e);
  try { flush(); } catch { /* ignore */ }
  process.exitCode = 1;
});
