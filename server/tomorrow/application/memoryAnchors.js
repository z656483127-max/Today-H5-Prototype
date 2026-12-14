// 记忆锚点读口（W3 · 2026-12-14）：GET /api/tomorrow/memory/:id/anchors 的聚合层（L4，只读）。
// 目标：每条记忆「有依据可查」——来源原话/时间/版本链/失效原因/关联工作；只读现有持久化，不另建一套真相。
// 数据来源（全部按 actor 隔离）：
//   · fact / 版本史 / 失效注记：memory store state（profileSnapshot 只含本人；含已失效条目）
//   · 原话锚点：tomorrow_events 里本人 channel=chat|voice 的原文事件（tags_json.anchor 带 conversationId/messageId/turnId）
//     ——记忆事实本身没有存 messageId；按「同人 + 创建前 7 天内/后 5 分钟内 + 消息文本包含事实原文（精确）/ 同时段二元组相似（启发式）」匹配，
//       并在 coverage.notes 明说是证据匹配、不是持久化外键；匹配不到就只给来源标签（partial）或 unknown，不编。
//   · 文件来源：memory-files.json 的 factIds 反查 fileId
//   · 事件投影：tomorrow_projections target='memory' → tomorrow_events channel='memory'（系统写下的记忆事件）
//   · 关联工作：tasks（supersededNote.taskId / result.memoryRefs）、runs.memoryRefs、work-artifacts.sections[].sourceRefs
//   · 事件/例程当前没有 factId 外键 → 不纳入 workRefs（在 coverage.notes 写明）
// 契约见 docs/plan/2026-12-14-记忆锚点与判断留痕-契约.md
import fs from 'node:fs';
import path from 'node:path';
import { createMemoryStore, memoryEvidenceAt } from '../memory.js';
import { storeForOwner } from '../authn/ownerStore.js';
import { ensureSqlite } from '../../store/sqlite.js';
import { openTomorrowDb, tomorrowDbPath } from '../storage/tomorrowDb.js';
import { listWorkArtifacts } from '../workArtifactStore.js';
import { listProjects } from '../projects/projectStore.js';

const DAY_MS = 86400e3;
export const ANCHOR_MAX_SOURCES = 8;
export const ANCHOR_MAX_CHAT_LOOKBACK_MS = 7 * DAY_MS;
export const ANCHOR_CHAT_AFTER_MS = 5 * 60e3;
export const ANCHOR_FUZZY_WINDOW_MS = 10 * 60e3;
export const ANCHOR_FUZZY_MIN_OVERLAP = 0.62;

const clip = (v, n) => { const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const iso = (v) => { const t = typeof v === 'number' ? v : Date.parse(v); return Number.isFinite(t) ? new Date(t).toISOString() : null; };
const normText = (s) => String(s || '').toLowerCase().replace(/[\s，。、；：！？,.;:!?（）()「」"'“”·\-—~～…]/gu, '');
function bigramsOf(s) { const x = normText(s); const g = new Set(); for (let i = 0; i + 1 < x.length; i++) g.add(x.slice(i, i + 2)); return g; }
function overlapOf(a, b) { if (!a.size || !b.size) return 0; let n = 0; for (const x of a) if (b.has(x)) n++; return n / Math.min(a.size, b.size); }
const hasOwner = (row, actor) => {
  if (!row || typeof row !== 'object') return false;
  const keys = ['ownerId', 'owner_id', 'owner', 'actor'].filter((k) => row[k] !== undefined && row[k] !== null);
  return keys.length === 0 || keys.some((k) => row[k] === actor);
};
const taskTitleOf = (t) => (t && (t.name || t.title)) ? String(t.name || t.title) : null;

// ── 默认读取器（测试可整组注入 deps，不触碰真实库/文件）────────────────────────────────────
function readChatEvents(actor, env = process.env) {
  // 两路合并（都是本人、只读）：
  //   ① tm_messages（对话历史，最全；body 含 id/role/text/ts/redacted/private）→ 用户原话
  //   ② tomorrow_events channel=chat|voice（带 tags_json.anchor：conversationId/messageId/turnId；含语音转写/事件层原文）
  const out = []; const seen = new Set(); let ok = 0; let lastErr = null;
  try {
    const mdb = openTomorrowDb(tomorrowDbPath(env));
    const rows = mdb.prepare(`SELECT conversation_id, id, role, ts, body FROM tm_messages WHERE actor = ? AND role = 'user' ORDER BY ts DESC LIMIT 5000`).all(actor);
    for (const r of rows) {
      let body; try { body = JSON.parse(r.body || '{}'); } catch { continue; }
      if (!body || body.redacted === true || body.private === true) continue;
      const text = String(body.text || ''); if (!text) continue;
      const messageId = r.id || body.id || null;
      const key = messageId ? 'm:' + messageId : 't:' + r.conversation_id + '|' + r.ts + '|' + text;
      if (seen.has(key)) continue; seen.add(key);
      out.push({ eventId: null, channel: 'chat', text, at: r.ts || body.ts || null, conversationId: r.conversation_id || null, messageId, turnId: null });
    }
    ok++;
  } catch (e) { lastErr = e; }
  try {
    const db = ensureSqlite();
    const rows = db.prepare(`SELECT event_id, channel, text, occurred_at, recorded_at, tags_json FROM tomorrow_events
      WHERE actor = ? AND channel IN ('chat','voice') AND deleted_at IS NULL ORDER BY occurred_at DESC LIMIT 4000`).all(actor);
    for (const r of rows) {
      let tags = {}; try { tags = JSON.parse(r.tags_json || '{}') || {}; } catch { tags = {}; }
      const a = tags.anchor && typeof tags.anchor === 'object' ? tags.anchor : {};
      const messageId = a.messageId || null;
      const text = String(r.text || ''); if (!text) continue;
      const key = messageId ? 'm:' + messageId : 't:' + (a.conversationId || '') + '|' + (r.occurred_at || '') + '|' + text;
      if (seen.has(key)) continue; seen.add(key);
      out.push({ eventId: r.event_id || null, channel: r.channel, text, at: r.occurred_at || r.recorded_at || null,
        conversationId: a.conversationId || null, messageId, turnId: a.turnId || null });
    }
    ok++;
  } catch (e) { lastErr = e; }
  if (!ok && lastErr) throw lastErr;
  return out.sort((a, b) => (Date.parse(b.at || '') || 0) - (Date.parse(a.at || '') || 0));
}
function readMemoryEvents(actor, factId) {
  const db = ensureSqlite();
  const rows = db.prepare(`SELECT e.event_id, e.text, e.occurred_at FROM tomorrow_projections p
    JOIN tomorrow_events e ON e.event_id = p.event_id
    WHERE p.target = 'memory' AND p.target_id = ? AND p.removed_at IS NULL AND e.actor = ?
    ORDER BY e.occurred_at ASC LIMIT 20`).all(String(factId), actor);
  return rows.map((r) => ({ eventId: r.event_id, text: String(r.text || ''), at: r.occurred_at || null }));
}
function readMemoryFileAnchors(actor, env) {
  const file = env.TOMORROW_MEMORY_FILES_PATH || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'memory-files.json');
  if (!fs.existsSync(file)) return { ok: true, items: [] };
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!state || state.version !== 1 || !Array.isArray(state.files)) throw new Error('invalid memory-files store');
  return { ok: true, items: state.files.filter((f) => f && f.actor === actor).map((f) => ({
    fileId: f.fileId || null, name: f.name || null, factIds: Array.isArray(f.factIds) ? f.factIds : [], createdAt: f.createdAt || null,
  })) };
}

// ── 原话匹配 ────────────────────────────────────────────────────────────────────────────────
/** 在本人对话/语音事件里找这条事实的原话依据。只做「包含原文（exact）」或「同时段高度相似（fuzzy）」两类，取最近。 */
export function matchFactToChat(fact, events, createdAtMs) {
  const factText = String(fact && fact.text || '');
  const factN = normText(factText);
  if (!Array.isArray(events) || !events.length || factN.length < 2 || !Number.isFinite(createdAtMs)) return null;
  const factG = bigramsOf(factText);
  let best = null;
  for (const ev of events) {
    if (!ev || typeof ev.text !== 'string') continue;
    const at = Date.parse(ev.at || ev.occurredAt || ev.ts || '');
    if (!Number.isFinite(at) || at > createdAtMs + ANCHOR_CHAT_AFTER_MS || at < createdAtMs - ANCHOR_MAX_CHAT_LOOKBACK_MS) continue;
    const evN = normText(ev.text);
    if (evN.length < 2) continue;
    let match = null;
    if (evN.includes(factN) || (evN.length >= 5 && factN.includes(evN))) match = 'exact';
    else if (Math.abs(at - createdAtMs) <= ANCHOR_FUZZY_WINDOW_MS && evN.length >= 6) {
      if (overlapOf(factG, bigramsOf(ev.text)) >= ANCHOR_FUZZY_MIN_OVERLAP) match = 'fuzzy';
    }
    if (!match) continue;
    const score = match === 'exact' ? 2 : 1;
    const dist = Math.abs(at - createdAtMs);
    if (!best || score > best.score || (score === best.score && dist < best.dist)) best = { ev, match, score, dist };
  }
  return best ? { ev: best.ev, match: best.match } : null;
}

/** 这条事实为什么失效/为什么是目标（能取到才给，否则 null）。 */
export function anchorWhyOf(state, fact, actor) {
  const note = fact && fact.supersededNote;
  if (note && typeof note === 'object') {
    const main = fact.supersededBy === 'task' ? (note.text || note.reason) : (note.reason || note.text);
    if (main) return clip(main, 300);
  }
  if (fact && fact.restoredNote && fact.restoredNote.from) {
    const from = fact.restoredNote.from;
    const main = from.taskId ? (from.text || from.reason) : (from.reason || from.text);
    if (main) return '曾失效：' + clip(main, 240) + '（已恢复）';
  }
  if (fact && fact.goalReason) return clip(fact.goalReason, 120);
  if (fact && typeof fact.supersededBy === 'string' && fact.supersededBy) {
    const repl = (state.facts || []).find((f) => f.factId === fact.supersededBy && f.actor === actor);
    if (repl) return '被新说法取代：「' + clip(repl.text, 60) + '」';
  }
  return null;
}

/** 版本链：版本史里的 create/update/nightly_* + 失效/恢复注记（同 version 的 supersede/restore 行，带 by/why）。 */
export function anchorVersionsOf(state, fact, actor, nowMs, why = null) {
  const row = (state.histories || []).find((h) => h && h.actor === actor && h.factId === fact.factId);
  const versions = (row && Array.isArray(row.versions) ? row.versions : []).map((v) => ({ version: v.version, at: v.changedAt, text: v.text, op: v.op || 'update' }));
  const extra = [];
  if (fact.supersededNote && Number.isFinite(Number(fact.supersededNote.at))) {
    extra.push({ version: fact.version, at: iso(Number(fact.supersededNote.at)), text: fact.text, op: 'supersede', by: String(fact.supersededBy || 'statement'), ...(why ? { why } : {}) });
  } else if (fact.expiresAt != null && fact.expiresAt <= nowMs && fact.supersededBy) {
    extra.push({ version: fact.version, at: iso(fact.expiresAt), text: fact.text, op: 'supersede', by: String(fact.supersededBy), ...(why ? { why } : {}) });
  }
  if (fact.restoredNote && Number.isFinite(Number(fact.restoredNote.at))) {
    extra.push({ version: fact.version, at: iso(Number(fact.restoredNote.at)), text: fact.text, op: 'restore' });
  }
  const merged = [...versions, ...extra].filter((v) => Number.isFinite(Date.parse(v.at)));
  merged.sort((a, b) => (Date.parse(a.at) - Date.parse(b.at)) || ((a.op === 'restore' || a.op === 'supersede' ? 1 : 0) - (b.op === 'restore' || b.op === 'supersede' ? 1 : 0)));
  return {
    versions: merged,
    coverage: !row ? 'unknown' : (row.complete === true ? 'complete' : 'partial'),
    complete: !!(row && row.complete === true),
    hasHistory: !!row,
  };
}

// ── 主入口 ──────────────────────────────────────────────────────────────────────────────────
/**
 * @param {string} actor 已鉴权 owner（路由层 ownerSession）
 * @param {string} factId
 * @param {object} deps 测试注入：{store, env, now, events, memoryEvents, memoryFiles, tasks, runs, workArtifacts, projects}
 *   显式传数组/函数=不读真实存储；不传=按 env 读真实持久化（只读）。
 * @returns {{ok:true, body:object}|{ok:false, code:string, message:string}}
 */
export function memoryAnchorsFor(actor, factId, deps = {}) {
  const env = deps.env || process.env;
  const now = typeof deps.now === 'function' ? deps.now() : (Number.isFinite(deps.now) ? deps.now : Date.now());
  const id = typeof factId === 'string' ? factId.trim() : '';
  if (!id) return { ok: false, code: 'not_found', message: '记忆不存在' };
  const store = deps.store || createMemoryStore();
  let state;
  try {
    const snap = store.profileSnapshot(actor);
    if (!snap || !snap.ok) return { ok: false, code: 'storage_error', message: '记忆锚点读取失败，请重试' };
    state = snap.state;
  } catch { return { ok: false, code: 'storage_error', message: '记忆锚点读取失败，请重试' }; }
  const fact = (state.facts || []).find((f) => f.factId === id);
  // 不存在 / 他人：同一个 404（不看别人的事实，避免存在性泄漏）。profileSnapshot 本身已按本人过滤。
  if (!fact || fact.actor !== actor) return { ok: false, code: 'not_found', message: '记忆不存在' };

  const notes = [];
  const why = anchorWhyOf(state, fact, actor);
  const superseded = !!(fact.supersededBy || (fact.expiresAt != null && fact.expiresAt <= now));
  const createdAtMs = Date.parse(fact.createdAt || fact.updatedAt || '');

  // 1) 对话原话 / 投影事件（可注入）
  let events = deps.events;
  let eventsErr = null;
  if (events === undefined) { try { events = readChatEvents(actor, env); } catch (e) { events = []; eventsErr = String(e && e.message || e).slice(0, 80); } }
  if (Array.isArray(events)) events = events.filter((e) => e && (e.actor === undefined || e.actor === actor));
  let memEvents = deps.memoryEvents;
  let memEventsErr = null;
  if (memEvents === undefined) { try { memEvents = readMemoryEvents(actor, id); } catch (e) { memEvents = []; memEventsErr = String(e && e.message || e).slice(0, 80); } }
  if (Array.isArray(memEvents)) memEvents = memEvents.filter((e) => e && (e.actor === undefined || e.actor === actor) && (e.factId === undefined || e.factId === id));

  // 2) 文件来源（可注入）
  let files = deps.memoryFiles;
  let filesErr = null;
  if (files === undefined) { try { files = readMemoryFileAnchors(actor, env).items; } catch (e) { files = []; filesErr = String(e && e.message || e).slice(0, 80); } }
  if (Array.isArray(files)) files = files.filter((f) => f && (f.actor === undefined || f.actor === actor));

  const sources = [];
  let exactChat = false, fuzzyChat = false, fileAnchor = false;
  const srcText = fact.source ? String(fact.source) : '';
  const chatLabel = /对话|你说的|你确认|更正|模板「|side:|侧聊/.test(srcText);
  const fileLabel = /^文件\s*·/.test(srcText);
  let labelRepresented = false;

  const matched = matchFactToChat(fact, events, createdAtMs);
  if (matched) {
    const ev = matched.ev;
    sources.push({ kind: 'chat', label: srcText || '对话原话', quote: clip(ev.text, 1000), conversationId: ev.conversationId || null,
      messageId: ev.messageId || null, at: iso(ev.at), match: matched.match, ...(ev.turnId ? { turnId: ev.turnId } : {}) });
    if (matched.match === 'exact') { exactChat = true; if (chatLabel || !srcText) labelRepresented = true; }
    else { fuzzyChat = true; if (chatLabel || !srcText) labelRepresented = true; }
  }
  const fileHit = !fileLabel && !matched && !chatLabel && Array.isArray(files)
    ? files.find((f) => Array.isArray(f.factIds) && f.factIds.includes(id)) || null : null;
  if (fileHit) {
    sources.push({ kind: 'file', label: srcText || ('文件 · ' + (fileHit.name || '')), fileId: fileHit.fileId || null, ...(fileHit.name ? { name: fileHit.name } : {}),
      ...(fileHit.createdAt ? { at: iso(fileHit.createdAt) } : {}) });
    fileAnchor = !!fileHit.fileId;
    labelRepresented = true;
  } else if (fileLabel) {
    const hit = Array.isArray(files) ? files.find((f) => Array.isArray(f.factIds) && f.factIds.includes(id)) || null : null;
    if (hit && hit.fileId) { sources.push({ kind: 'file', label: srcText, fileId: hit.fileId, ...(hit.name ? { name: hit.name } : {}), ...(hit.createdAt ? { at: iso(hit.createdAt) } : {}) }); fileAnchor = true; }
    else sources.push({ kind: 'file', label: srcText });
    labelRepresented = true;
  }
  const seenProjectionTexts = new Set();
  for (const pe of (Array.isArray(memEvents) ? memEvents : [])) {
    if (!pe || typeof pe.text !== 'string') continue;
    if (sources.some((s) => s.kind === 'memory' && s.eventId === pe.eventId)) continue;
    const pkey = String(pe.text).trim();
    if (seenProjectionTexts.has(pkey)) continue; // 同文投影事件去重（编辑/重放会产生多条同文事件）
    seenProjectionTexts.add(pkey);
    sources.push({ kind: 'memory', label: '记忆事件（投影）', quote: clip(pe.text, 500), at: iso(pe.at), eventId: pe.eventId || null, match: 'projection' });
    if (sources.filter((s) => s.kind === 'memory' && s.match === 'projection').length >= 3) break;
  }
  if (srcText && !labelRepresented) {
    const kind = fileLabel ? 'file' : chatLabel ? 'chat' : /^我替你办的事|^记忆页|^夜间|^系统|^我替你|^对话抽取|^内测/.test(srcText) ? 'memory' : 'unknown';
    sources.push({ kind, label: srcText });
  }
  const trimmedSources = sources.slice(0, ANCHOR_MAX_SOURCES);

  // 3) coverage.sources
  let sourcesCoverage = 'unknown';
  if (exactChat || fileAnchor) sourcesCoverage = 'complete';
  else if (trimmedSources.length) sourcesCoverage = 'partial';
  if (exactChat) notes.push('原话锚点由同人对话/语音事件按「消息文本包含事实原文」精确匹配（创建前 7 天内或创建后 5 分钟内，取最近），非持久化外键；已附 conversationId/messageId 供复核。');
  if (fuzzyChat && !exactChat) notes.push('原话按同时段（±10 分钟）消息文本二元组相似度 ≥ ' + ANCHOR_FUZZY_MIN_OVERLAP + ' 启发式匹配，可能误配，请以 quote 复核（coverage 记 partial）。');
  if (fileAnchor) notes.push('文件来源由 memory-files.json 的 factIds 反查 fileId；文件本身未在本响应里回放。');
  if (sourcesCoverage === 'partial') notes.push('未找到可核对的对话消息/文件外键：只有来源标签或事件投影，原话本身不可考（不编造 quote）。');
  if (sourcesCoverage === 'unknown') notes.push('该事实没有来源标签，事件库也没有对应对话/投影记录（旧数据或测试写入）。');
  if (eventsErr) notes.push('对话事件库不可读，原话匹配不可用：' + eventsErr);
  if (memEventsErr) notes.push('记忆投影事件不可读：' + memEventsErr);
  if (filesErr) notes.push('文件记录不可读：' + filesErr);

  // 4) 版本链
  const v = anchorVersionsOf(state, fact, actor, now, why);
  if (v.coverage === 'unknown') notes.push('该事实没有版本史记录（旧数据未记录旧版本正文）。');
  else if (v.coverage === 'partial') notes.push('版本史不完整（旧版本正文未被记录）；只返回有存储依据的版本。');
  notes.push('删除类事件无法在锚点里展示已删条目（真删会同时擦除正文与版本史，接口对已删事实返回 404）；删除只留匿名指纹，变更记录见 /api/tomorrow/memory/changelog。');

  // 5) 关联工作 workRefs（可注入）
  const workErrors = [];
  const refMap = new Map();
  const addRef = (ref) => { if (!ref || !ref.id) return; const k = ref.kind + ':' + String(ref.id); if (!refMap.has(k)) refMap.set(k, ref); };
  let taskList = deps.tasks;
  if (taskList === undefined) {
    try { taskList = storeForOwner(actor).tasks.list({ limit: 500 }) || []; } catch { taskList = null; workErrors.push('任务存储不可读'); }
  } else if (Array.isArray(taskList)) taskList = taskList.filter((t) => hasOwner(t, actor));
  let runList = deps.runs;
  if (runList === undefined) {
    try { runList = storeForOwner(actor).runs.listRecent(500) || []; } catch { runList = null; workErrors.push('计划运行记录不可读'); }
  } else if (Array.isArray(runList)) runList = runList.filter((r) => hasOwner(r, actor));
  let artifactList = deps.workArtifacts;
  if (artifactList === undefined) {
    try { const r = listWorkArtifacts(actor, { limit: 200, env }); artifactList = r && r.ok ? r.items : null; if (!artifactList) workErrors.push('产物登记表不可读'); } catch { artifactList = null; workErrors.push('产物登记表不可读'); }
  } else if (Array.isArray(artifactList)) artifactList = artifactList.filter((a) => hasOwner(a, actor));
  let projectList = deps.projects;
  if (projectList === undefined) { try { projectList = listProjects(actor) || []; } catch { projectList = []; } }
  if (!Array.isArray(projectList)) projectList = [];
  const projectName = (pid) => { const p = projectList.find((x) => x && String(x.id) === String(pid)); return p && p.name ? String(p.name) : null; };
  const addProject = (pid, at, via) => { if (!pid) return; const name = projectName(pid); addRef({ kind: 'project', id: String(pid), ...(name ? { title: name } : {}), ...(at ? { at } : {}), via }); };
  const taskById = new Map((Array.isArray(taskList) ? taskList : []).map((t) => [String(t && t.id), t]));

  // 5a) 任务联动 / 任务结果里显式引用的记忆
  if (fact.supersededBy === 'task' && fact.supersededNote && fact.supersededNote.taskId) {
    const tid = String(fact.supersededNote.taskId);
    const t = taskById.get(tid);
    addRef({ kind: 'task', id: tid, ...(taskTitleOf(t) ? { title: taskTitleOf(t) } : {}), at: iso(Number(fact.supersededNote.at)) || iso(fact.updatedAt), via: 'memory.task_link' });
    if (t && t.projectId) addProject(t.projectId, iso(Number(fact.supersededNote.at)) || iso(fact.updatedAt), 'memory.task_link');
  }
  for (const t of (Array.isArray(taskList) ? taskList : [])) {
    if (!t || !t.id) continue;
    // P1-D：兼容 sqlite 的 result 对象、json 后端的 result_json 字符串、顶层 memoryRefs 以及 memoryLinks 明细。
    let result = t.result && typeof t.result === 'object' ? t.result : null;
    if (!result && typeof t.result_json === 'string' && t.result_json) { try { result = JSON.parse(t.result_json); } catch { result = null; } }
    const memIds = new Set();
    const addMem = (x) => {
      if (typeof x === 'string' && x) memIds.add(x);
      else if (x && typeof x === 'object') {
        const k = x.factId || x.memoryId || x.id;
        if (typeof k === 'string' && k) memIds.add(k);
      }
    };
    if (result && Array.isArray(result.memoryRefs)) for (const x of result.memoryRefs) addMem(x);
    if (Array.isArray(t.memoryRefs)) for (const x of t.memoryRefs) addMem(x);
    if (result && Array.isArray(result.memoryLinks)) for (const x of result.memoryLinks) addMem(x);
    if (Array.isArray(t.memoryLinks)) for (const x of t.memoryLinks) addMem(x);
    if (!memIds.has(id)) continue;
    addRef({ kind: 'task', id: String(t.id), ...(taskTitleOf(t) ? { title: taskTitleOf(t) } : {}), ...(t.createdAt ? { at: iso(t.createdAt) } : {}), via: 'task.result.memoryRefs' });
    if (t.projectId) addProject(t.projectId, iso(t.createdAt), 'task.result.memoryRefs');
  }
  // 5b) 计划运行 runs.memoryRefs
  for (const r of (Array.isArray(runList) ? runList : [])) {
    if (!r || !r.id || !Array.isArray(r.memoryRefs) || !r.memoryRefs.map(String).includes(id)) continue;
    if (r.taskId) {
      const t = taskById.get(String(r.taskId));
      addRef({ kind: 'task', id: String(r.taskId), ...(taskTitleOf(t) ? { title: taskTitleOf(t) } : {}), ...(r.createdAt ? { at: iso(r.createdAt) } : {}), via: 'runs.memoryRefs' });
      if (t && t.projectId) addProject(t.projectId, iso(r.createdAt), 'runs.memoryRefs');
    } else {
      addRef({ kind: 'event', id: String(r.id), title: clip('计划：' + String(r.text || ''), 60), ...(r.createdAt ? { at: iso(r.createdAt) } : {}), via: 'runs.memoryRefs' });
    }
  }
  // 5c) 产物 sections[].sourceRefs + P1-D 落盘的 sources 明细（factId/memoryId/id；旧条目无明细仍只按 sourceRefs）
  for (const a of (Array.isArray(artifactList) ? artifactList : [])) {
    if (!a || !a.hash) continue;
    const refs = new Set();
    for (const s of (Array.isArray(a.sections) ? a.sections : [])) for (const x of (Array.isArray(s && s.sourceRefs) ? s.sourceRefs : [])) refs.add(String(x));
    for (const s of (Array.isArray(a.sources) ? a.sources.slice(0, 50) : [])) {
      if (!s || typeof s !== 'object') continue;
      if (s.type === 'memory' || s.type === 'fact' || s.type === 'goal') {
        for (const key of ['factId', 'memoryId', 'id']) if (s[key] != null && s[key] !== '') refs.add(String(s[key]));
      }
    }
    if (!refs.has(id) && !refs.has('memory:' + id)) continue;
    addRef({ kind: 'artifact', id: String(a.hash), ...(a.title ? { title: String(a.title) } : {}), ...(a.createdAt ? { at: iso(a.createdAt) } : {}), via: 'artifact.sourceRefs' });
    if (a.projectId) addProject(a.projectId, iso(a.createdAt), 'artifact.sourceRefs');
  }
  const workRefs = [...refMap.values()].sort((a, b) => (Date.parse(a.at || '') || 0) - (Date.parse(b.at || '') || 0));
  const attempted = [taskList !== null, runList !== null, artifactList !== null];
  const workRefsCoverage = attempted.every(Boolean) ? 'complete' : (attempted.some(Boolean) ? 'partial' : 'unknown');
  notes.push('workRefs 扫描 tasks（supersededNote.taskId / result.memoryRefs / memoryLinks）、runs.memoryRefs、work-artifacts.sections[].sourceRefs 与 sources 明细（factId/memoryId）；events/routines 当前无 factId 外键，未纳入。');
  if (Array.isArray(artifactList) && artifactList.length === 0) notes.push('产物登记表当前无本人产物条目（或 work-artifacts.json 不存在）；产物来源只按已登记 sections[].sourceRefs 匹配。');
  if (Array.isArray(artifactList) && artifactList.length) {
    const withDetails = artifactList.some((a) => a && Array.isArray(a.sources) && a.sources.some((s) => s && typeof s === 'object' && (s.type === 'memory' || s.factId || s.memoryId)));
    notes.push(withDetails
      ? '产物登记表保存有界 sources 明细（P1-D 起；sources[].factId/memoryId）与 sections[].sourceRefs，均用于命中事实 id；旧条目没有明细时只按 sourceRefs。'
      : '产物登记表只持久化 sections[].sourceRefs 与 sourcesCount，不存 sources 明细；workRefs 只按 sourceRefs 命中事实 id。');
  }
  for (const w of workErrors) notes.push(w + '，workRefs 可能不全。');

  const body = {
    object: 'memoryAnchors',
    fact: {
      factId: fact.factId,
      text: fact.text,
      topic: fact.topic || null,
      goal: !!(fact.goal === true || fact.type === 'goal'),
      type: fact.type || 'fact',
      certainty: fact.certainty || 'stated',
      sensitivity: fact.sensitivity || null,
      createdAt: fact.createdAt || null,
      updatedAt: fact.updatedAt || null,
      evidenceAt: memoryEvidenceAt(state, fact),
      superseded,
      supersededBy: fact.supersededBy || null,
      ...(why ? { why } : {}),
    },
    anchors: {
      sources: trimmedSources,
      timeContext: fact.timeContext && typeof fact.timeContext === 'object' ? fact.timeContext : null,
      versions: v.versions,
      workRefs,
      why: why || null,
    },
    coverage: {
      sources: sourcesCoverage,
      versions: v.coverage,
      workRefs: workRefsCoverage,
      notes,
    },
  };
  return { ok: true, body };
}

export default { memoryAnchorsFor, matchFactToChat, anchorWhyOf, anchorVersionsOf };
