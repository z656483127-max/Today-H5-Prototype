// Today-Align v1 · read-only store loader.
// 统一读取 owner 隔离的 store 数据：文件/只读 SQLite 快照（--data）+ 可选的只读 live API（--base）。
// 不写任何 store、不调用写接口、不触发模型；所有 HTTP 仅 GET（另一次 authn/login 是只读会话建立）。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_ROOT, P0, P1, readJson, exists, ensureDir, resolveOwner, nowMs, toIso,
  businessDateOf, dayRangeOf, weekRangeOf, taskTitle, sha256, stableStringify, clip, normText,
} from './common.mjs';
import { DatabaseSync } from 'node:sqlite';

export function defaultAuthnFor(dataDir) {
  if (!dataDir) return null;
  const abs = path.resolve(dataDir);
  const base = path.basename(abs);
  const parent = path.dirname(abs);
  const stem = base.replace(/-data$/i, '');
  const candidates = [
    path.join(parent, `${stem}-authn.sqlite`),
    path.join(parent, 'authn.sqlite'),
    path.join(parent, 'authn.db'),
  ];
  return candidates.find((p) => exists(p)) || null;
}

function numOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  if (Number.isFinite(n)) return n;
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? t : null;
}

function isoOrNull(v) {
  const n = numOrNull(v);
  return n == null ? null : new Date(n).toISOString();
}

export function normalizeTaskRow(r) {
  let result = null;
  try { result = r.result_json ? JSON.parse(r.result_json) : (r.result || null); } catch { result = null; }
  let tags = [];
  try { tags = Array.isArray(r.tags) ? r.tags : (r.tags_json ? JSON.parse(r.tags_json) : []); } catch { tags = []; }
  const name = r.name != null ? String(r.name) : (r.title != null ? String(r.title) : '');
  const title = normText((result && result.title) || r.title || name);
  return {
    id: String(r.id || r.taskId || r.task_id || ''),
    title,
    name,
    description: r.description != null ? String(r.description) : '',
    status: r.status != null ? String(r.status) : '',
    taskType: r.taskType != null ? r.taskType : (r.task_type != null ? r.task_type : 'plan'),
    disposition: r.disposition != null && r.disposition !== '' ? String(r.disposition) : null,
    dueAt: numOrNull(r.dueAt != null ? r.dueAt : r.due_at),
    createdAt: r.createdAt != null ? r.createdAt : (r.created_at || null),
    updatedAt: r.updatedAt != null ? r.updatedAt : (r.updated_at || null),
    completedAt: r.completedAt != null ? r.completedAt : (r.completed_at || null),
    projectId: r.projectId != null ? r.projectId : (r.project_id || null),
    sourceKind: r.sourceKind != null ? r.sourceKind : (r.source_kind || null),
    boardStatus: r.boardStatus != null ? r.boardStatus : (r.board_status || null),
    priority: r.priority != null ? r.priority : null,
    tags,
    result,
    ownerId: r.owner_id != null ? r.owner_id : (r.ownerId != null ? r.ownerId : null),
  };
}

export function normalizeArtifact(a) {
  const sections = Array.isArray(a.sections) ? a.sections.map((s) => ({
    id: s.id != null ? String(s.id) : (s.sectionId != null ? String(s.sectionId) : ''),
    kind: s.kind != null ? String(s.kind) : '',
    title: s.title != null ? String(s.title) : (s.heading || ''),
    sourceRefs: Array.isArray(s.sourceRefs) ? s.sourceRefs.map(String) : [],
  })) : null;
  const sources = Array.isArray(a.sources) ? a.sources.map((s) => ({
    type: s.type || 'unknown',
    id: String(s.id || s.factId || s.memoryId || ''),
    factId: s.factId || null,
    memoryId: s.memoryId || null,
    label: s.label != null ? String(s.label) : (s.excerpt != null ? String(s.excerpt) : ''),
    excerpt: s.excerpt != null ? String(s.excerpt) : '',
    source: s.source || null,
  })) : [];
  return {
    owner: a.owner || a.ownerId || null,
    hash: String(a.hash || a.artifactId || ''),
    kind: a.kind || '',
    template: a.template || null,
    title: a.title != null ? String(a.title) : '',
    projectId: a.projectId || null,
    taskId: a.taskId || null,
    conversationId: a.conversationId || null,
    origin: a.origin || null,
    turnId: a.turnId || null,
    taskLinkBasis: a.taskLinkBasis || null,
    filename: a.filename || null,
    downloadUrl: a.downloadUrl || null,
    previewUrl: a.previewUrl || null,
    sourcesCount: Number.isFinite(Number(a.sourcesCount)) ? Number(a.sourcesCount) : sources.length,
    sources,
    gaps: Array.isArray(a.gaps) ? a.gaps.map((g) => ({ sectionId: g.sectionId != null ? String(g.sectionId) : '', need: String(g.need || g.text || '') })) : [],
    sections,
    hasSectionsField: Array.isArray(a.sections),
    createdAt: a.createdAt || a.created_at || null,
    docId: a.docId || null,
    docVersion: a.docVersion != null ? a.docVersion : null,
  };
}

function normalizeFact(f) {
  const text = String((f && (f.text || f.topicText)) || '');
  return {
    factId: String(f.factId || f.id || ''),
    actor: f.actor || f.owner || null,
    text,
    type: f.type || 'fact',
    scope: f.scope || 'global',
    topic: f.topic || null,
    key: f.key || null,
    tags: Array.isArray(f.tags) ? f.tags : [],
    source: f.source || null,
    provenance: f.provenance || null,
    createdAt: f.createdAt || null,
    updatedAt: f.updatedAt || null,
    version: f.version != null ? f.version : null,
    theme: f.theme || null,
    taskId: f.taskId || null,
    expiresAt: f.expiresAt != null ? f.expiresAt : null,
    supersededBy: f.supersededBy || null,
    importance: f.importance != null ? f.importance : null,
    raw: f,
  };
}

function normalizeProfile(p) {
  return {
    actor: p.actor || null,
    profileId: p.profileId || '',
    kind: p.kind || '',
    state: p.state || null,
    text: String(p.text || ''),
    sections: Array.isArray(p.sections) ? p.sections.map((s) => ({ title: s.title || '', text: String(s.text || ''), basis: Array.isArray(s.basis) ? s.basis.map(String) : [] })) : [],
    basis: Array.isArray(p.generatedFrom) ? p.generatedFrom.map(String) : [],
    updatedAt: p.updatedAt || null,
    version: p.version != null ? p.version : null,
  };
}

function normalizeEvent(e) {
  const start = numOrNull(e.startAt != null ? e.startAt : (e.start_at != null ? e.start_at : e.start));
  const end = numOrNull(e.endAt != null ? e.endAt : (e.end_at != null ? e.end_at : e.end));
  return {
    id: String(e.id || e.eventId || e.event_id || ''),
    title: String(e.title || e.name || ''),
    startAt: start,
    endAt: end,
    allDay: !!(e.allDay != null ? e.allDay : e.all_day),
    location: e.location || '',
    ownerId: e.ownerId || e.owner_id || e.actor || null,
    deletedAt: e.deletedAt != null ? e.deletedAt : (e.deleted_at != null ? e.deleted_at : null),
  };
}

function normalizeSource(s) {
  const itemCount = Number(s.itemCount != null ? s.itemCount : (s.count != null ? s.count : 0)) || 0;
  const lastCollectedAt = numOrNull(s.lastCollectedAt != null ? s.lastCollectedAt : s.last_collected_at);
  return {
    id: String(s.id || ''),
    name: String(s.name || s.id || ''),
    kind: String(s.kind || 'h5'),
    status: String(s.status || 'reserved'),
    capabilities: Array.isArray(s.capabilities) ? s.capabilities : [],
    note: String(s.note || ''),
    itemCount,
    lastCollectedAt,
  };
}

function normalizeSourceLike(s) { return s; }

// ---- read-only HTTP (base) ----
function baseHeaders(base, cookie) {
  return {
    cookie: cookie || '',
    origin: base,
    referer: base + '/tomorrow.html',
    'x-requested-with': 'fetch',
    accept: 'application/json',
  };
}

export async function loginBase(base, env = {}) {
  const username = env.TODAY_ALIGN_USERNAME || env.username || 'beta05';
  const password = env.TODAY_ALIGN_PASSWORD || env.password || (process.env.BETA05_PASSWORD || '');
  try {
    const r = await fetch(base + '/api/tomorrow/authn/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base, referer: base + '/login', 'x-requested-with': 'fetch' },
      body: JSON.stringify({ username, password }),
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) return { ok: false, cookie: '', error: `login HTTP ${r.status}` };
    const sc = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [r.headers.get('set-cookie') || ''];
    const m = /tomorrow_session=([^;]+)/.exec(sc.join(';'));
    if (!m) return { ok: false, cookie: '', error: 'login: no tomorrow_session cookie (auth may be disabled)' };
    const cookie = 'tomorrow_session=' + m[1];
    // 不带 cookie 的只读公共接口仍可访问；带 cookie 更完整。
    return { ok: true, cookie, username };
  } catch (e) {
    return { ok: false, cookie: '', error: 'login failed: ' + String((e && e.message) || e).slice(0, 120) };
  }
}

export async function apiGet(base, cookie, pathname, timeoutMs = 15000) {
  try {
    const r = await fetch(base + pathname, { headers: baseHeaders(base, cookie), cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) });
    const text = await r.text();
    let body = null;
    try { body = JSON.parse(text); } catch { body = null; }
    return { ok: r.ok, status: r.status, body, text: text.slice(0, 4000) };
  } catch (e) {
    return { ok: false, status: 0, body: null, error: String((e && e.message) || e).slice(0, 200) };
  }
}

function parseMaybeJson(v, fallback) {
  if (v == null) return fallback;
  if (typeof v === 'object') return v;
  try { return JSON.parse(v); } catch { return fallback; }
}

function readSqlite(dataDir) {
  const out = { tasks: [], events: [], projects: [], candidates: [], sqlitePath: null, error: null };
  const p = path.join(dataDir, 'app.sqlite');
  if (!exists(p)) { out.error = 'app.sqlite missing'; return out; }
  out.sqlitePath = p;
  let db = null;
  try {
    db = new DatabaseSync(p, { readOnly: true });
    const has = (name) => !!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name);
    if (has('tasks')) out.tasks = db.prepare('SELECT * FROM tasks').all();
    if (has('tomorrow_schedule_events')) out.events = db.prepare('SELECT * FROM tomorrow_schedule_events').all();
    if (has('tomorrow_projects')) out.projects = db.prepare('SELECT * FROM tomorrow_projects').all();
    if (has('insight_candidates')) out.candidates = db.prepare('SELECT * FROM insight_candidates').all();
  } catch (e) {
    out.error = String((e && e.message) || e).slice(0, 300);
  } finally {
    try { if (db) db.close(); } catch { /* ignore */ }
  }
  return out;
}

export function computeVersion(state) {
  // 来源指纹：只包含 owner 作用域内的数据身份/更新时间，不包含绝对路径或时间 now。
  const fp = {
    owner: state.owner,
    tasks: (state.tasks || []).map((t) => [t.id, t.title, t.status, t.disposition, t.dueAt, t.updatedAt, t.completedAt]).sort(),
    facts: (state.facts || []).map((f) => [f.factId, f.version, f.updatedAt, sha256(f.text).slice(0, 12)]).sort(),
    profiles: (state.profiles || []).map((p) => [p.profileId, p.updatedAt, p.version, sha256(p.text).slice(0, 12)]).sort(),
    events: (state.events || []).map((e) => [e.id, e.title, e.startAt, e.endAt]).sort(),
    artifacts: (state.artifacts || []).map((a) => [a.hash, a.createdAt, a.title, a.sourcesCount, (a.sources || []).length, (a.gaps || []).length]).sort(),
    pending: (state.pending || []).map((p) => [p.id, p.at || p.createdAt || '', sha256(p.text || '').slice(0, 8)]).sort(),
    projects: (state.projects || []).map((p) => [p.id, p.name, p.status]).sort(),
    x9feed: state.x9feed ? [state.x9feed.updatedAt || 0, state.x9feed.prompt || '', (state.x9feed.posts || []).length] : null,
    proactive: (state.proactive || []).map((q) => [q.id, q.read ? 1 : 0, sha256(q.text || '').slice(0, 8)]).sort(),
    sources: (state.sources || []).map((s) => [s.id, s.status, s.itemCount, s.lastCollectedAt || 0]).sort(),
    briefs: state.briefs ? [state.briefs.asOf || state.briefs.generatedAt || '', state.briefs.dataVersion || state.briefs.version || '', state.briefs.counts || null] : null,
  };
  return 'v1-' + sha256(stableStringify(fp)).slice(0, 32);
}

export async function loadStore(opts = {}) {
  const root = path.resolve(opts.root || DEFAULT_ROOT);
  const ownerInput = opts.owner || 'beta05';
  const now = nowMs(opts.now || Date.now());
  const base = opts.base ? String(opts.base).replace(/\/+$/, '') : null;
  const dataDir = opts.dataDir ? path.resolve(opts.dataDir) : null;
  const authnPath = opts.authnPath ? path.resolve(opts.authnPath) : defaultAuthnFor(dataDir);
  const ownerInfo = resolveOwner(ownerInput, { authnPath });
  const owner = ownerInfo.owner;
  const fixture = opts.fixture || (opts.fixturePath ? readJson(opts.fixturePath, null) : null);

  const state = {
    root, owner, ownerAlias: ownerInfo.alias, ownerSource: ownerInfo.source, ownerRole: ownerInfo.role || null,
    now, nowIso: toIso(now), businessDate: businessDateOf(now), dataDir, base, authnPath,
    fixture, fixturePath: opts.fixturePath || null,
    fixtureMode: !!fixture,
    tasks: [], rawTasks: [], facts: [], profiles: [], histories: [], events: [],
    artifacts: [], rawArtifacts: [], projects: [], candidates: [], rawCandidates: [],
    pending: [], pendingRaw: [], held: [], asks: [], proactive: [], conversations: [], x9: null, x9feed: null,
    briefs: null, briefsBatch: null, insights: null,
    sources: null, collectStatus: null, skills: null, suggestions: null, suggestionProbe: null,
    traces: {}, traceError: null,
    coverage: {}, baseErrors: [], loadWarnings: [],
  };

  let sqlite = { tasks: [], events: [], projects: [], candidates: [] };
  if (dataDir && !fixture && exists(path.join(dataDir, 'app.sqlite'))) {
    sqlite = readSqlite(dataDir);
    if (sqlite.error) state.loadWarnings.push('sqlite: ' + sqlite.error);
  }

  // ---- owner tasks ----
  if (fixture && Array.isArray(fixture.tasks)) {
    state.tasks = fixture.tasks
      .filter((r) => { const o = r.ownerId != null ? r.ownerId : (r.owner_id != null ? r.owner_id : (r.owner != null ? r.owner : null)); return o == null || o === owner; })
      .map(normalizeTaskRow).map((t) => ({ ...t, ownerId: t.ownerId || owner }));
    state.rawTasks = state.tasks;
    state.coverage.tasks = { mode: 'fixture', complete: true };
  } else if (sqlite.tasks.length) {
    const mine = sqlite.tasks.filter((r) => r.owner_id === owner);
    state.tasks = mine.map(normalizeTaskRow);
    state.rawTasks = state.tasks;
    state.coverage.tasks = { mode: 'data', complete: true };
  } else if (base) {
    const r = await apiGet(base, opts.cookie || '', '/api/tomorrow/tasks/board');
    if (r.ok && r.body && Array.isArray(r.body.columns)) {
      const items = r.body.columns.flatMap((c) => (Array.isArray(c.items) ? c.items : []));
      state.tasks = items.map(normalizeTaskRow);
      state.rawTasks = state.tasks;
      state.coverage.tasks = { mode: 'api', complete: true, note: 'tasks/board' };
    } else {
      state.baseErrors.push('tasks/board: HTTP ' + r.status);
      state.coverage.tasks = { mode: 'none', complete: false };
    }
  } else {
    state.coverage.tasks = { mode: 'none', complete: false };
  }

  // ---- memory facts / profiles / histories ----
  if (fixture) {
    state.facts = (Array.isArray(fixture.facts) ? fixture.facts : []).filter((f) => f.actor == null || f.actor === owner).map(normalizeFact).map((f) => ({ ...f, actor: f.actor || owner }));
    state.profiles = (Array.isArray(fixture.profiles) ? fixture.profiles : []).filter((p) => p.actor == null || p.actor === owner).map(normalizeProfile).map((p) => ({ ...p, actor: p.actor || owner }));
    state.histories = Array.isArray(fixture.histories) ? fixture.histories : [];
    state.coverage.facts = { mode: 'fixture', complete: true };
  } else if (dataDir) {
    const mem = readJson(path.join(dataDir, 'memory.json'), null);
    if (mem && Array.isArray(mem.facts)) {
      state.facts = mem.facts.filter((f) => f.actor === owner).map(normalizeFact);
      state.profiles = (mem.profiles || []).filter((p) => p.actor === owner).map(normalizeProfile);
      state.histories = (mem.histories || []).filter((h) => h.actor === owner);
      state.coverage.facts = { mode: 'data', complete: true };
    } else {
      state.coverage.facts = { mode: 'none', complete: false };
      state.loadWarnings.push('memory.json missing/not readable');
    }
  } else if (base) {
    const r = await apiGet(base, opts.cookie || '', '/api/tomorrow/memory?limit=500');
    const items = r.ok && r.body ? (r.body.items || r.body.facts || []) : [];
    if (r.ok && Array.isArray(items)) {
      state.facts = items.filter((f) => !f.actor || f.actor === owner).map(normalizeFact);
      state.coverage.facts = { mode: 'api', complete: false, missing: ['memorySummary/profile pollution check (API does not expose raw profiles)'], note: 'memory list' };
    } else {
      state.coverage.facts = { mode: 'none', complete: false };
    }
  } else {
    state.coverage.facts = { mode: 'none', complete: false };
  }

  // ---- artifacts ----
  let apiArtifacts = null;
  if (fixture && Array.isArray(fixture.artifacts)) {
    state.rawArtifacts = fixture.artifacts.filter((a) => (a.owner == null && a.ownerId == null) || (a.owner || a.ownerId) === owner);
    state.artifacts = state.rawArtifacts.map(normalizeArtifact).map((a) => ({ ...a, owner: a.owner || owner }));
    state.coverage.artifacts = { mode: 'fixture', complete: true };
  } else if (dataDir) {
    const j = readJson(path.join(dataDir, 'work-artifacts.json'), null);
    if (j && Array.isArray(j.items)) {
      state.rawArtifacts = j.items.filter((a) => a.owner === owner);
      state.artifacts = state.rawArtifacts.map(normalizeArtifact);
      state.coverage.artifacts = { mode: 'data', complete: true };
    } else {
      state.artifacts = [];
      state.coverage.artifacts = { mode: 'none', complete: false };
      state.loadWarnings.push('work-artifacts.json missing/not readable');
    }
  }
  if (base) {
    const r = await apiGet(base, opts.cookie || '', '/api/tomorrow/artifacts?limit=50');
    if (r.ok && r.body && Array.isArray(r.body.items)) {
      apiArtifacts = r.body.items.map(normalizeArtifact);
      state.coverage.artifactsApi = { mode: 'api', complete: true, count: apiArtifacts.length };
      if (state.artifacts.length === 0 && state.coverage.artifacts?.mode === 'none') {
        state.artifacts = apiArtifacts;
        state.coverage.artifacts = { mode: 'api', complete: false, missing: ['sections[]/gaps[] raw detail not in list API (use --data)'] };
      }
    } else {
      state.baseErrors.push('artifacts list: HTTP ' + r.status);
    }
  }
  state.apiArtifacts = apiArtifacts;

  // ---- events / projects ----
  if (fixture) {
    state.events = (Array.isArray(fixture.events) ? fixture.events : []).map(normalizeEvent).filter((e) => !e.deletedAt).filter((e) => e.ownerId == null || e.ownerId === owner);
    state.projects = (Array.isArray(fixture.projects) ? fixture.projects : []).filter((p) => { const o = p.ownerId != null ? p.ownerId : (p.owner_id != null ? p.owner_id : p.owner); return o == null || o === owner; }).map((p) => ({ id: String(p.id || ''), name: String(p.name || ''), status: p.status || 'active', createdAt: p.createdAt || p.created_at || null }));
    state.coverage.events = { mode: 'fixture', complete: true };
  } else if (dataDir) {
    const ev = sqlite.events.filter((e) => e.owner_id === owner && !e.deleted_at).map(normalizeEvent);
    const legacy = readJson(path.join(dataDir, 'calendar.json'), null);
    const legacyEv = legacy && Array.isArray(legacy.entries) ? legacy.entries.filter((e) => e.actor === owner).map(normalizeEvent) : [];
    const map = new Map();
    for (const e of legacyEv) if (e.id) map.set(e.id, e);
    for (const e of ev) if (e.id) map.set(e.id, e);
    state.events = [...map.values()].filter((e) => !e.deletedAt);
    state.projects = sqlite.projects.filter((p) => p.owner_id === owner).map((p) => ({ id: String(p.id || ''), name: String(p.name || ''), status: p.status || 'active', createdAt: p.created_at || null }));
    state.coverage.events = { mode: 'data', complete: true };
  } else if (base) {
    state.coverage.events = { mode: 'none', complete: false, missing: ['events API not probed in base-only mode'] };
  } else {
    state.coverage.events = { mode: 'none', complete: false };
  }

  // ---- extract pending / asks / proactive / x9 / x9feed ----
  if (fixture) {
    state.pendingRaw = Array.isArray(fixture.pending) ? fixture.pending.filter((p) => p.actor == null || p.actor === owner) : [];
    state.pending = state.pendingRaw.map((p) => ({ ...p }));
    state.asks = Array.isArray(fixture.asks) ? fixture.asks.filter((a) => a.actor == null || a.actor === owner) : [];
    state.proactive = Array.isArray(fixture.proactive) ? fixture.proactive.filter((q) => q.actor == null || q.actor === owner) : [];
    state.x9 = fixture.x9 || { activities: [], ideas: [], library: [] };
    state.x9feed = fixture.x9feed || null;
    state.conversations = Array.isArray(fixture.conversations) ? fixture.conversations.filter((c) => c.actor == null || c.actor === owner) : [];
  } else if (dataDir) {
    const ex = readJson(path.join(dataDir, 'extract-pending.json'), null);
    state.pendingRaw = ex && Array.isArray(ex.pending) ? ex.pending.filter((p) => p.actor === owner) : [];
    state.pending = state.pendingRaw.map((p) => ({ ...p }));
    const asksJ = readJson(path.join(dataDir, 'asks.json'), null);
    state.asks = asksJ && Array.isArray(asksJ.asks) ? asksJ.asks.filter((a) => a.actor === owner) : [];
    const pqJ = readJson(path.join(dataDir, 'proactive-queue.json'), null);
    state.proactive = pqJ && Array.isArray(pqJ.items) ? pqJ.items.filter((q) => q.actor === owner) : [];
    const x9J = readJson(path.join(dataDir, 'x9.json'), null);
    state.x9 = x9J && x9J.actors && x9J.actors[owner] ? x9J.actors[owner] : { activities: [], ideas: [], library: [] };
    const xf = readJson(path.join(dataDir, 'x9feed.json'), null);
    state.x9feed = xf && xf.actors && xf.actors[owner] ? xf.actors[owner] : null;
    const cv = readJson(path.join(dataDir, 'convos.json'), null);
    state.conversations = cv && Array.isArray(cv.convos) ? cv.convos.filter((c) => c.actor === owner).map((c) => ({ id: String(c.id || ''), title: String(c.title || ''), actor: owner, updatedAt: c.updatedAt || null })) : [];
  }
  // pending hold annotation (best-effort import of real helper; fallback regex)
  try {
    const mod = await import(pathToFileURL(path.join(root, 'server/tomorrow/application/extractAutoApply.js')).href);
    if (mod && typeof mod.annotatePendingHold === 'function') {
      const annot = mod.annotatePendingHold(state.pending, { env: process.env });
      state.held = (Array.isArray(annot) ? annot : []).filter((x) => x && (x.holdReason || x.nonStatement));
      state.pending = Array.isArray(annot) ? annot : state.pending;
    } else state.held = state.pending.filter((p) => /[？?]$|^(?:帮我|请)/.test(String(p.text || '')));
  } catch {
    state.held = state.pending.filter((p) => /[？?]$|^(?:帮我|请)/.test(String(p.text || '')));
  }

  // ---- insights / candidates / briefs / sources / skills / suggestions (live read models) ----
  if (fixture) {
    state.insights = Array.isArray(fixture.insights) ? fixture.insights : null;
    state.candidates = Array.isArray(fixture.candidates) ? fixture.candidates.filter((c) => c.actor == null || c.actor === owner) : (sqlite.candidates.filter((c) => c.actor === owner).map((c) => ({ candidateId: c.candidate_id, kind: c.kind, category: c.category, text: c.text, basis: parseMaybeJson(c.basis_json, []), status: c.status, createdAt: c.created_at })));
    state.briefs = fixture.briefs || null;
    state.briefsBatch = fixture.briefsBatch || null;
    state.sources = Array.isArray(fixture.sources) ? fixture.sources.map(normalizeSource) : null;
    state.collectStatus = fixture.collectStatus || null;
    state.skills = fixture.skills || null;
    state.suggestions = fixture.suggestions || null;
  } else {
    if (dataDir && state.candidates.length === 0) {
      state.candidates = sqlite.candidates.filter((c) => c.actor === owner).map((c) => ({ candidateId: c.candidate_id, kind: c.kind, category: c.category, text: c.text, basis: parseMaybeJson(c.basis_json, []), status: c.status, createdAt: c.created_at }));
    }
    if (base) {
      const cookie = opts.cookie || '';
      const [aIns, aCand, aBrief, aBatch, aSrc, aStat, aSkills, aSug] = await Promise.all([
        apiGet(base, cookie, '/api/tomorrow/insights'),
        apiGet(base, cookie, '/api/tomorrow/insight/candidates'),
        apiGet(base, cookie, '/api/tomorrow/briefs?timeZone=Asia/Shanghai'),
        apiGet(base, cookie, '/api/tomorrow/briefs?view=batch&timeZone=Asia/Shanghai'),
        apiGet(base, cookie, '/api/tomorrow/collect/sources'),
        apiGet(base, cookie, '/api/tomorrow/collect/status'),
        apiGet(base, cookie, '/api/tomorrow/skills'),
        apiGet(base, cookie, '/api/tomorrow/suggestions'),
      ]);
      if (aIns.ok && aIns.body && Array.isArray(aIns.body.items)) state.insights = aIns.body.items; else state.baseErrors.push('insights: HTTP ' + aIns.status);
      if (aCand.ok && aCand.body && Array.isArray(aCand.body.items)) state.candidates = aCand.body.items; else state.baseErrors.push('insight/candidates: HTTP ' + aCand.status);
      if (aBrief.ok && aBrief.body) state.briefs = aBrief.body; else state.baseErrors.push('briefs: HTTP ' + aBrief.status);
      if (aBatch.ok && aBatch.body) state.briefsBatch = aBatch.body; else state.baseErrors.push('briefs?view=batch: HTTP ' + aBatch.status);
      if (aSrc.ok && aSrc.body && Array.isArray(aSrc.body.sources)) state.sources = aSrc.body.sources.map(normalizeSource); else state.baseErrors.push('collect/sources: HTTP ' + aSrc.status);
      if (aStat.ok && aStat.body) state.collectStatus = aStat.body; else state.baseErrors.push('collect/status: HTTP ' + aStat.status);
      if (aSkills.ok && aSkills.body && Array.isArray(aSkills.body.items)) state.skills = aSkills.body.items;
      if (aSug.ok && aSug.body && Array.isArray(aSug.body.items)) state.suggestions = aSug.body.items;
      else if (aSug.status !== 404) state.baseErrors.push('suggestions: HTTP ' + aSug.status);
      if (aSug.status === 404) state.suggestionProbe = { available: false, status: 404, note: 'before: /api/tomorrow/suggestions 未实现 → routes 仅校验静态/预置候选句' };
      else if (state.suggestions) state.suggestionProbe = { available: true, status: aSug.status, count: state.suggestions.length };
    }
    if (!state.sources && dataDir) {
      // 与 /api/tomorrow/collect/status 同源：collector registry + H5 probe（只读）
      try {
        const col = await import(pathToFileURL(path.join(root, 'server/tomorrow/collect/collector.js')).href);
        let probe = null;
        try {
          const h5 = await import(pathToFileURL(path.join(root, 'server/tomorrow/collect/h5Sources.js')).href);
          if (typeof h5.probeH5Sources === 'function') {
            const env = { ...process.env, STORE_DATA_DIR: dataDir, TOMORROW_SOURCE_RUNS: process.env.TOMORROW_SOURCE_RUNS || '' };
            probe = await h5.probeH5Sources(owner, { env });
          }
        } catch { probe = null; }
        const stats = {};
        for (const [id, p] of Object.entries((probe && probe.sources) || {})) stats[id] = { itemCount: p.itemCountToday != null ? p.itemCountToday : (p.itemCount || 0), lastCollectedAt: p.lastCollectedAt || null };
        state.sources = col.snapshotSources(stats).map(normalizeSource);
        state.collectStatus = { object: 'collect-status', dayKey: state.businessDate, todayTotal: probe && probe.todayTotal != null ? probe.todayTotal : 0, activeSources: state.sources.filter((s) => s.status === 'active').length, reservedSources: state.sources.filter((s) => s.status === 'reserved').length, distribution: [], mode: 'collector-registry-data' };
        state.coverage.sources = { mode: 'data', complete: true, note: 'collector registry snapshot + h5 probe (probe enabled=' + !!(probe && probe.enabled) + ')' };
      } catch (e) {
        state.loadWarnings.push('collector import failed: ' + String((e && e.message) || e).slice(0, 160));
        state.coverage.sources = { mode: 'none', complete: false };
      }
    }
  }

  // ---- work trace (cross_reads) ----
  try {
    if (fixture && fixture.traces && typeof fixture.traces === 'object') {
      state.traces = fixture.traces;
    } else if (fixture) {
      // fixture 一致性读模型：默认由 artifact.sources 派生（可被 fixture.traces 覆盖以注入跨读口不一致）
      for (const a of state.artifacts) {
        state.traces[a.hash] = {
          status: 200,
          body: {
            object: 'workTrace',
            artifacts: [{ hash: a.hash, title: a.title, sourcesCount: a.sourcesCount, gaps: a.gaps }],
            sources: (a.sources || []).map((s) => ({ ref: s.id, type: s.type, id: s.id, label: s.label, available: true })),
          },
        };
      }
    } else if (base) {
      // hybrid/base：优先用 live 只读 trace 读口（与页面同源）；直接 import 仅作无 base 的 data-only 回退。
      const cookie = opts.cookie || '';
      for (const a of state.artifacts.slice(0, 12)) {
        const r = await apiGet(base, cookie, '/api/tomorrow/work/trace?artifactId=' + encodeURIComponent(a.hash));
        state.traces[a.hash] = { status: r.status, body: r.body };
      }
      state.coverage.trace = { mode: 'api', complete: true, note: '/api/tomorrow/work/trace' };
    } else if (dataDir && state.artifacts.length) {
      // 注意：data-only 直接调 getWorkTrace 必须让 ownerStore 走 authn 的 owner-scoped 投影；
      // 否则 authnEnabled()=false 时 store.tasks.list 走全局/遗留投影（只有 8 条 legacy）→ 任务来源被误判 available:false。
      const prevAuthn = process.env.TOMORROW_AUTHN_ENABLED;
      process.env.TOMORROW_AUTHN_ENABLED = '1';
      try {
        const wm = await import(pathToFileURL(path.join(root, 'server/tomorrow/application/workMemory.js')).href);
        const env = { ...process.env, STORE_DATA_DIR: dataDir, STORE_BACKEND: process.env.STORE_BACKEND || 'sqlite', TOMORROW_AUTHN_ENABLED: '1' };
        for (const a of state.artifacts.slice(0, 12)) {
          try {
            const r = wm.getWorkTrace(owner, { artifactId: a.hash }, { env });
            state.traces[a.hash] = { status: r.status, body: r.body };
          } catch (e) { state.traces[a.hash] = { status: 500, error: String((e && e.message) || e).slice(0, 200), body: null }; }
        }
        state.coverage.trace = { mode: 'data', complete: true, note: 'getWorkTrace direct (read-only; owner-scoped authn projection enabled)' };
      } catch (e) {
        state.traceError = String((e && e.message) || e).slice(0, 200);
        state.coverage.trace = { mode: 'none', complete: false, missing: ['workMemory import failed'] };
      } finally {
        if (prevAuthn === undefined) delete process.env.TOMORROW_AUTHN_ENABLED; else process.env.TOMORROW_AUTHN_ENABLED = prevAuthn;
      }
    } else {
      state.coverage.trace = { mode: 'none', complete: false };
    }
  } catch (e) {
    state.traceError = String((e && e.message) || e).slice(0, 200);
  }

  state.version = computeVersion(state);
  state.versionFull = sha256(stableStringify({
    owner: state.owner,
    tasks: state.tasks.map((t) => [t.id, t.title, t.status, t.disposition, t.dueAt]),
    facts: state.facts.map((f) => [f.factId, f.version, f.updatedAt]),
    profiles: state.profiles.map((p) => [p.profileId, p.updatedAt, p.version]),
    artifacts: state.artifacts.map((a) => [a.hash, a.sourcesCount, (a.gaps || []).length, a.origin || '']),
    briefs: state.briefs ? [state.briefs.generatedAt || '', state.briefs.dataVersion || ''] : null,
    sources: state.sources ? state.sources.map((s) => [s.id, s.status, s.itemCount]) : null,
  }));
  return state;
}
