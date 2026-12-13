// 内测看数（最小管理平台·B 线，2026-12-10）【L4 应用服务】：管理员只读，按「账号 × 业务日」聚合内测第一周要看的数。
// 数据全部只读既有域，不新增存储、不写盘：tck 运行留痕（批次数/模型写成率/打回原因）、messages（对话轮数）、
// feedback + timing-feedback（反馈、原话）、memory + extract-pending（记忆直写/待确认/敏感）、usage（花费）、
// runtime/capUsage（能力调用：次数/失败/费用）、application/runTrace（最近运行；逐步明细另走 GET /api/admin/runs）。
// 读不到的列返回 null，并在 notes 写明原因（不编数）；任何写操作都不在这里做。
import fs from 'node:fs';
import path from 'node:path';
import { createCapUsage } from '../runtime/capUsage.js';
import { userMessageStamps, messageStoreMode } from '../messageStore.js';
import { readUsageState } from '../usageLedger.js';
// E0 第 2 批（2026-12-11）：按记忆存储模式读（TOMORROW_STORE_MEMORY=sqlite 时读 tomorrow.sqlite），不再直读 memory.json。
import { readMemoryState, memoryStoreMode } from '../memory/backend.js';
import { adminRuns } from './runTrace.js';
import { createTckBundleStore, defaultTckDir, TCK_STORE_VERSION } from '../../tck/store/index.mjs';
import { createFeedbackStore, resolveStatePath } from '../feedback.js';
import { createTimingFeedbackStore } from '../timingFeedbackStore.js';
import { listAccounts, withAuthDatabase } from '../authn/store.js';
import { businessDayKey, businessTimeZone } from '../businessDay.js';
import { AUTO_COMMIT_SOURCE, SENSITIVE } from '../memory/autoCommit.js';
import { deliveryOutcomeDistribution } from '../../store/deliveryJournal.js';
import { ACT_OUTCOMES, IMPORTANCE_SELECTIONS } from '../contracts/pipelineStates.js';
import { deliveryOutcomeJournalEnabled } from '../pipelineFlags.js';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_METRICS_DAYS = 31; // 覆盖 tck 30 天保留期，再多也没有数据
const DEFAULT_RANGE_DAYS = 7;
const RUNS_PER_ROW = 10;
const QUOTES_PER_ROW = 10;

const fail = (status, code, error) => ({ ok: false, status, code, error });
const invalidInput = (error) => fail(400, 'adminMetrics.invalid_input', error);
const unavailable = () => fail(503, 'adminMetrics.unavailable', '看数服务暂时不可用（账号库读不到）');

const dataDirOf = (env) => env.STORE_DATA_DIR || path.join(process.cwd(), 'data');
// 路径推导与各域所属存储一致（env 覆盖 → STORE_DATA_DIR → cwd/data）；只读，不创建目录/文件。
const messagesPath = (env) => env.TOMORROW_MESSAGES_PATH || path.join(dataDirOf(env), 'messages.json');
const memoryPath = (env) => env.TOMORROW_MEMORY_PATH || path.join(dataDirOf(env), 'memory.json');
const extractPath = (env) => env.TOMORROW_EXTRACT_PATH || path.join(dataDirOf(env), 'extract-pending.json');
const usagePath = (env) => env.TOMORROW_USAGE_PATH || path.join(dataDirOf(env), 'usage.json');

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}
// 区分「文件不存在（新账号/没有数据，按 0 算）」和「文件存在但读不了（按 null 算，不编数）」。
function readJsonState(file) {
  try {
    return { ok: true, value: JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch (error) {
    if (error && error.code === 'ENOENT') return { ok: true, value: null };
    return { ok: false, value: null };
  }
}
export function validMetricsDay(day) {
  if (typeof day !== 'string' || !DAY_RE.test(day)) return false;
  const ms = Date.parse(day + 'T00:00:00Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === day;
}
function addDays(day, delta) {
  return new Date(Date.parse(day + 'T00:00:00Z') + delta * 86400e3).toISOString().slice(0, 10);
}
function diffDays(from, to) {
  return Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400e3);
}
const msOf = (value) => {
  const ms = typeof value === 'number' ? value : Date.parse(String(value ?? ''));
  return Number.isFinite(ms) ? ms : null;
};

// 卡片打回原因：留痕里只存人话（precheck 的 tell），按关键词归类成清单里的六类 + other。
// 顺序有意义：更具体的先判，避免「素材里」把 guess/assist 全吃成 factcheck。
const CARD_ERROR_RULES = [
  ['daytitle', /第\s*\d+\s*天|眉题|卡片标题/],
  ['color', /彩色|黑白灰|色阶|颜色/],
  ['quote', /原话|引号|一字不差/],
  ['assist', /助手|建议/],
  ['guess', /没记到|没提|空着|没准备|没着落|尚未/],
  ['factcheck', /数字|编造|找不到|素材里|事实/],
];
export function classifyCardError(text) {
  const s = String(text ?? '');
  for (const [name, re] of CARD_ERROR_RULES) if (re.test(s)) return name;
  return 'other';
}

function blankRow(owner, day) {
  return {
    ownerId: owner.ownerId,
    username: owner.username,
    displayName: owner.displayName ?? null,
    day,
    cards: { batches: 0, cards: 0, model: 0, modelRate: null, modelRateLow: false, errorsTop: [] },
    turns: 0,
    claims: null,
    tools: null,
    cost: { yuan: 0, byKind: {} },
    memory: { direct: 0, pending: 0, sensitivePending: 0 },
    feedback: { card: {}, rating: { up: 0, down: 0 }, timing: { well: 0, poor: 0 }, other: 0, total: 0 },
    quotes: [],
    capabilities: [],
    runs: [],
    // 有效互动（2026-12-11 F2）：用户当天实际用到的产出；来源读不到时对应项为 null，总数/¥每次也置 null（不编数）。
    effective: {
      total: 0,
      byKind: { turns: 0, cards: 0, tasks: 0, files: 0, memory: 0 },
      costPer: null,
    },
  };
}

// ---------- 当日聚合读取（读失败 → 返回 false，列置 null 并写 note，不编数） ----------
// E0（2026-12-11）：按消息存储当前模式读（TOMORROW_STORE_MESSAGES=sqlite 时读 tomorrow.sqlite），不再直读 messages.json
function collectTurns(file, rows, zone, env = process.env) {
  const stamps = userMessageStamps({ filePath: file, mode: messageStoreMode(env), dbPath: env.TOMORROW_SQLITE_PATH || null });
  if (!stamps) return false;
  for (const { actor, ts } of stamps) {
    const ms = msOf(ts);
    const row = ms === null || typeof actor !== 'string' ? null : rows.get(actor + '|' + businessDayKey(ms, zone));
    if (row) {
      row.turns += 1;
      row.effective.byKind.turns += 1; // 对话轮 = 用户发出的消息（assistant 不算），每轮 1 次
    }
  }
  return true;
}

// E0 第 3 批：按用量账存储模式读（不再直读 usage.json）；没有账本 = 读不到（显示「—」）
function collectCost(file, rows, zone, env = { ...process.env, TOMORROW_USAGE_PATH: file }) {
  const read = readUsageState({ ...env, TOMORROW_USAGE_PATH: file });
  if (!read.ok || read.missing) return false;
  const state = read.state;
  if (!state || state.version !== 1 || !state.actors || typeof state.actors !== 'object') return false;
  for (const [actor, part] of Object.entries(state.actors)) {
    if (!part || !Array.isArray(part.events)) continue;
    for (const ev of part.events) {
      const ms = msOf(ev && ev.at);
      const row = ms === null ? null : rows.get(actor + '|' + businessDayKey(ms, zone));
      if (!row) continue;
      const cost = Number(ev.cost) || 0;
      const kind = typeof ev.kind === 'string' && ev.kind ? ev.kind : 'other';
      const bucket = row.cost.byKind[kind] || (row.cost.byKind[kind] = { n: 0, cost: 0 });
      bucket.n += 1;
      bucket.cost = Math.round((bucket.cost + cost) * 1e6) / 1e6;
      row.cost.yuan = Math.round((row.cost.yuan + cost) * 1e6) / 1e6;
    }
  }
  return true;
}

function collectMemory(file, rows, zone, env = process.env) {
  // JSON 模式仍按旧口径：文件不存在 = 这一列读不到（null），不当成「0 条记忆」。
  if (memoryStoreMode(env) === 'json' && !fs.existsSync(file)) return false;
  let state;
  try { state = readMemoryState({ filePath: file, env }); } catch { return false; }
  if (!state || state.version !== 1 || !Array.isArray(state.facts)) return false;
  const seen = new Set(); // 一条事实同一天只算一次（新建/改过同一天不重复）
  for (const fact of state.facts) {
    if (!fact || typeof fact.actor !== 'string') continue;
    if (fact.source === AUTO_COMMIT_SOURCE) {
      // 直写口径：他亲口说的（memory/autoCommit）——既有「记忆（直写/待确认/敏感）」列
      const directMs = msOf(fact.createdAt ?? fact.updatedAt);
      const directRow = directMs === null ? null : rows.get(fact.actor + '|' + businessDayKey(directMs, zone));
      if (directRow) directRow.memory.direct += 1;
    }
    // 有效互动里的「记忆更新」：当天新增或改写过的事实，按 factId 去重；
    // 还不算记忆的待确认候选、夜间推断都不算（用户没在记忆里用到）。
    const source = typeof fact.source === 'string' ? fact.source : '';
    if (source.startsWith('nightly:') || fact.provenance === 'nightly_inference') continue;
    if (/待确认/.test(source)) continue;
    const ms = msOf(fact.updatedAt ?? fact.createdAt);
    const row = ms === null ? null : rows.get(fact.actor + '|' + businessDayKey(ms, zone));
    if (!row) continue;
    const key = fact.actor + '|' + row.day + '|' + String(fact.factId || fact.text || '');
    if (seen.has(key)) continue;
    seen.add(key);
    row.effective.byKind.memory += 1;
  }
  return true;
}

function collectPending(file, rows, zone) {
  const state = readJson(file);
  if (!state || state.version !== 1 || !Array.isArray(state.pending)) return false;
  for (const item of state.pending) {
    if (!item || typeof item.actor !== 'string') continue;
    const ms = msOf(item.at);
    const row = ms === null ? null : rows.get(item.actor + '|' + businessDayKey(ms, zone));
    if (!row) continue;
    row.memory.pending += 1;
    if (SENSITIVE.test(String(item.text ?? ''))) row.memory.sensitivePending += 1;
  }
  return true;
}

// ---------- 有效互动：卡片 / 任务 / 文件 ----------
// 卡片「用到」= 点开（opened，进聊天）或显式反馈「有用/已处理」；「不想看」不算，只曝光没动作也不算。
// 直接读 tck index.json 的只读状态（不新增存储）：index 里的 opened/feedback 是当前事实，改反馈后历史会随之变化（见 notes）。
const CARD_USED_ACTIONS = new Set(['useful', 'done']);
function collectCardUse(file, rows, zone) {
  const parsed = readJsonState(file);
  if (!parsed.ok) return false;
  if (parsed.value === null) return true; // 没有卡片索引 = 新账号/没生成过卡，按 0 算
  const state = parsed.value;
  if (!state || state.version !== TCK_STORE_VERSION || !Array.isArray(state.records)) return false;
  const seen = new Set();
  for (const record of state.records) {
    if (!record || typeof record.ownerId !== 'string' || typeof record.hash !== 'string') continue;
    const times = [];
    if (record.opened && record.opened.at) times.push(record.opened.at);
    const fb = record.feedback;
    if (fb && CARD_USED_ACTIONS.has(fb.action) && fb.at) times.push(fb.at);
    for (const at of times) {
      const ms = msOf(at);
      if (ms === null) continue;
      const day = businessDayKey(ms, zone);
      const row = rows.get(record.ownerId + '|' + day);
      if (!row) continue;
      const key = record.ownerId + '|' + day + '|' + record.hash; // 同一张卡同一天只算 1 次
      if (seen.has(key)) continue;
      seen.add(key);
      row.effective.byKind.cards += 1;
    }
  }
  return true;
}

// 任务：当天「新建」（非例程自动建；source_kind=routine 不算用户主动）或「标完成」的任务；
// 同一任务同一天只算 1 次（同天新建又完成不重复）。文件只跟「当天新建的任务」走：交付文件按 url/文件名去重。
function addTaskUse(rows, ownerId, day, { countTask = true, outputFilesJson = null } = {}) {
  const row = rows.get(ownerId + '|' + day);
  if (!row) return null;
  if (countTask) row.effective.byKind.tasks += 1;
  if (outputFilesJson === null) return row;
  let files = [];
  try { files = JSON.parse(outputFilesJson || '[]'); } catch { files = []; }
  if (!Array.isArray(files)) return row;
  for (const file of files) {
    const key = typeof file === 'string'
      ? file
      : (file && (file.url || file.href || file.filename || file.name)) || null;
    if (!key) continue;
    const set = row.effective._fileKeys || (row.effective._fileKeys = new Set());
    set.add(String(key));
  }
  return row;
}

function collectTaskUse(file, rows, days, zone) {
  const mod = typeof process.getBuiltinModule === 'function' ? process.getBuiltinModule('node:sqlite') : null;
  const DatabaseSync = mod && mod.DatabaseSync;
  if (!DatabaseSync) return false;
  if (!fs.existsSync(file)) return true; // 还没有任务库 = 0（新部署）
  let db = null;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const table = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='tasks'").get();
    if (!table) return true;
    const owners = [...new Set([...rows.keys()].map((key) => key.slice(0, -11)))];
    const startISO = new Date(Date.parse(days[0] + 'T00:00:00Z') - 2 * 86400e3).toISOString();
    const used = new Set();
    for (let i = 0; i < owners.length; i += 400) {
      const chunk = owners.slice(i, i + 400);
      const placeholders = chunk.map(() => '?').join(',');
      const stmt = db.prepare('SELECT owner_id, id, created_at, completed_at, source_kind, output_files_json FROM tasks '
        + 'WHERE owner_id IN (' + placeholders + ') AND (created_at >= ? OR completed_at >= ?)');
      const tasks = stmt.all(...chunk, startISO, startISO);
      for (const task of tasks) {
        const ownerId = task.owner_id;
        if (typeof ownerId !== 'string' || typeof task.id !== 'string') continue;
        const createdMs = msOf(task.created_at);
        const completedMs = msOf(task.completed_at);
        const createdDay = createdMs === null ? null : businessDayKey(createdMs, zone);
        const completedDay = completedMs === null ? null : businessDayKey(completedMs, zone);
        if (createdDay && task.source_kind !== 'routine') {
          const key = ownerId + '|' + createdDay + '|' + task.id;
          if (!used.has(key)) { used.add(key); addTaskUse(rows, ownerId, createdDay, { outputFilesJson: task.output_files_json }); }
        }
        if (completedDay) {
          const key = ownerId + '|' + completedDay + '|' + task.id;
          if (!used.has(key)) { used.add(key); addTaskUse(rows, ownerId, completedDay); }
        }
      }
    }
    for (const row of rows.values()) {
      if (row.effective._fileKeys) {
        row.effective.byKind.files += row.effective._fileKeys.size;
        delete row.effective._fileKeys; // 内部去重集合不进 JSON
      }
    }
    return true;
  } catch {
    return false;
  } finally {
    if (db) { try { db.close(); } catch { /* 只读连接关闭失败不影响结果 */ } }
  }
}

const TIMING_REASON_LABEL = Object.freeze({ too_early: '太早', too_late: '太晚', bad_moment: '时机不对' });

function collectOwnerFeedback(ownerId, rows, zone, { env, now, days }) {
  const store = createFeedbackStore({ filePath: resolveStatePath(env) });
  const feedbacks = store.listFeedback({ actor: ownerId });
  let ok = true;
  for (const fb of feedbacks) {
    const ms = msOf(fb && fb.createdAt);
    const row = ms === null ? null : rows.get(ownerId + '|' + businessDayKey(ms, zone));
    if (!row) continue;
    row.feedback.total += 1;
    if (fb.kind === 'rating') {
      if (fb.rating === 'up') row.feedback.rating.up += 1;
      else if (fb.rating === 'down') row.feedback.rating.down += 1;
      if (typeof fb.comment === 'string' && fb.comment.trim()) {
        row.quotes.push({ kind: 'rating_comment', text: fb.comment.trim().slice(0, 300), at: fb.createdAt });
      }
    } else {
      row.feedback.other += 1;
    }
  }
  // B3（2026-12-13 DSH）：用 listResult 显式区分「存储损坏」与「从未反馈」，损坏时 ok=false（管理端如实标注不可读），
  // 不再用 list() 静默当空（list 内部吞掉 storage_error）。
  let timing = [];
  try {
    const cur = createTimingFeedbackStore({ env }).listResult(ownerId);
    if (cur.ok) timing = cur.items; else ok = false;
  } catch { ok = false; }
  for (const item of Array.isArray(timing) ? timing : []) {
    const ms = msOf(item && item.at);
    const row = ms === null ? null : rows.get(ownerId + '|' + businessDayKey(ms, zone));
    if (!row) continue;
    row.feedback.total += 1;
    if (item.verdict === 'well') row.feedback.timing.well += 1;
    else if (item.verdict === 'poor') {
      row.feedback.timing.poor += 1;
      const label = TIMING_REASON_LABEL[item.reason] || null;
      if (label) row.quotes.push({ kind: 'timing_poor', text: '时机不合适：' + label, at: item.at });
    }
  }
  // 统计口径必须与调用方注入的 now 一致：tck store 支持 now 注入（默认 Date.now），
  // 不传会按真实时钟算「近 N 天」窗口 → 固定日期基准的统计在跨天后失效（tests 已复现）。
  const tck = createTckBundleStore({ dir: defaultTckDir(env), now: () => now });
  const cards = tck.recentFeedback({ ownerId, days });
  if (!cards || cards.ok !== true) ok = false;
  for (const item of cards && Array.isArray(cards.items) ? cards.items : []) {
    const ms = msOf(item && item.at);
    const row = ms === null ? null : rows.get(ownerId + '|' + businessDayKey(ms, zone));
    if (!row) continue;
    const action = ['dismiss', 'useful', 'done'].includes(item.action) ? item.action : null;
    if (!action) continue;
    row.feedback.card[action] = (row.feedback.card[action] || 0) + 1;
    row.feedback.total += 1;
  }
  return ok;
}

// ---------- 底座两列 ----------
function collectCapabilities(ownerId, rows, env) {
  const items = createCapUsage({ env }).rows({ actor: ownerId });
  for (const item of Array.isArray(items) ? items : []) {
    const row = rows.get(ownerId + '|' + item.day);
    if (!row) continue;
    let entry = row.capabilities.find((x) => x.name === item.name);
    if (!entry) { entry = { name: item.name, n: 0, fail: 0, units: 0, costYuan: 0 }; row.capabilities.push(entry); }
    entry.n += Number(item.n) || 0;
    entry.fail += Number(item.fail) || 0;
    entry.units += Number(item.units) || 0;
    entry.costYuan = Math.round((entry.costYuan + (Number(item.costYuan) || 0)) * 1e6) / 1e6;
  }
  for (const row of rows.values()) if (row.ownerId === ownerId) row.capabilities.sort((a, b) => b.n - a.n);
  return true;
}

function collectRuns(ownerId, rows, env) {
  const listed = adminRuns({ ownerId, limit: 200, env });
  if (!listed || listed.ok !== true) return false;
  for (const run of listed.items || []) {
    const ms = msOf(run.updatedAt || run.startedAt);
    const row = ms === null ? null : rows.get(ownerId + '|' + businessDayKey(ms, businessTimeZone(env)));
    if (!row) continue;
    if (row.runs.length >= RUNS_PER_ROW) continue;
    row.runs.push({
      runId: run.runId,
      surface: run.surface ?? null,
      startedAt: run.startedAt ?? null,
      updatedAt: run.updatedAt ?? null,
      ok: Number(run.ok) || 0,
      fail: Number(run.fail) || 0,
      costYuan: Number(run.costYuan) || 0,
      ms: Number(run.ms) || 0,
      stepCount: Number(run.stepCount) || 0,
    });
  }
  return true;
}

function activeOwners(env, limit = 1000) {
  try {
    const { rows } = withAuthDatabase(env, (db) => listAccounts(db, { limit }), { readOnly: true });
    return rows
      .filter((row) => row && row.status !== 'deleted' && typeof row.owner_id === 'string' && row.owner_id)
      .map((row) => ({ ownerId: row.owner_id, username: row.username, displayName: row.display_name ?? null }));
  } catch {
    return null;
  }
}

/**
 * GET /api/admin/metrics 的数据层（只读）。
 * @param {{from?:string|null,to?:string|null,ownerId?:string|null,env?:object,now?:number,owners?:Array<{ownerId:string,username:string,displayName?:string|null}>|null}} input
 * @returns {{ok:true, from:string, to:string, days:string[], generatedAt:string, owners:Array, rows:Array, notes:object}
 *   | {ok:false, status:number, code:string, error:string}}
 */
export function adminMetrics({ from = null, to = null, ownerId = null, env = process.env, now = Date.now(), owners = null } = {}) {
  const zone = businessTimeZone(env);
  const today = businessDayKey(now, zone);
  const end = to ?? today;
  const start = from ?? addDays(end, -(DEFAULT_RANGE_DAYS - 1));
  if (!validMetricsDay(start) || !validMetricsDay(end)) return invalidInput('from/to 须为 YYYY-MM-DD');
  const span = diffDays(start, end);
  if (span < 0) return invalidInput('from 不能晚于 to');
  if (span + 1 > MAX_METRICS_DAYS) return invalidInput('日期范围最多 ' + MAX_METRICS_DAYS + ' 天');

  const list = Array.isArray(owners) ? owners : activeOwners(env);
  if (!list) return unavailable();
  const picked = ownerId ? list.filter((owner) => owner.ownerId === ownerId) : list;
  const days = [];
  for (let i = 0; i <= span; i += 1) days.push(addDays(start, i));

  const rows = new Map();
  for (const owner of picked) for (const day of days) rows.set(owner.ownerId + '|' + day, blankRow(owner, day));

  const turnsOk = collectTurns(messagesPath(env), rows, zone, env);
  const costOk = collectCost(usagePath(env), rows, zone, env);
  const memoryOk = collectMemory(memoryPath(env), rows, zone, env);
  const pendingOk = collectPending(extractPath(env), rows, zone);
  const cardsOk = collectCardUse(path.join(defaultTckDir(env), 'index.json'), rows, zone);
  const tasksOk = collectTaskUse(path.join(dataDirOf(env), 'app.sqlite'), rows, days, zone);

  const feedbackDays = Math.max(1, Math.min(30, diffDays(start, today) + 2));
  let feedbackOk = true;
  for (const owner of picked) {
    try {
      if (!collectOwnerFeedback(owner.ownerId, rows, zone, { env, now, days: feedbackDays })) feedbackOk = false;
    } catch { feedbackOk = false; }
    try { collectCapabilities(owner.ownerId, rows, env); } catch { /* 能力账读不到按空（底座开关默认关，本来就可能没有） */ }
    try { collectRuns(owner.ownerId, rows, env); } catch { /* 运行账读不到按空 */ }
  }

  // 卡片：tck 运行留痕（?view=runs 同源 store.runs）；批次=一日内生成运行数，写成率=model 卡 / 卡总数
  for (const owner of picked) {
    let tck = null;
    try { tck = createTckBundleStore({ dir: defaultTckDir(env) }); } catch { tck = null; }
    const runs = tck ? tck.runs({ ownerId: owner.ownerId }) : null;
    for (const run of runs && Array.isArray(runs.items) ? runs.items : []) {
      const ms = msOf(run.at);
      const row = ms === null ? null : rows.get(owner.ownerId + '|' + businessDayKey(ms, zone));
      if (!row) continue;
      row.cards.batches += 1;
      const cards = Array.isArray(run.cards) ? run.cards : [];
      for (const card of cards) {
        row.cards.cards += 1;
        if (card && card.basis === 'model') row.cards.model += 1;
        for (const err of Array.isArray(card && card.errors) ? card.errors : []) {
          const reason = classifyCardError(err);
          const hit = row.cards.errorsTop.find((x) => x.reason === reason);
          if (hit) hit.count += 1;
          else row.cards.errorsTop.push({ reason, count: 1 });
        }
      }
      if (!cards.length && run.code) {
        const hit = row.cards.errorsTop.find((x) => x.reason === run.code);
        if (hit) hit.count += 1;
        else row.cards.errorsTop.push({ reason: String(run.code), count: 1 });
      }
    }
  }

  // G3 ③：九态投递分布（按账号 × 业务日；开关关闭时不查库、行形状不变）。
  const deliveryOn = deliveryOutcomeJournalEnabled(env);
  let deliveryOk = true;
  const deliveryByKey = new Map();
  if (deliveryOn) {
    try {
      const dist = deliveryOutcomeDistribution({ fromDay: start, toDay: end, owners: picked.map((owner) => owner.ownerId) });
      if (dist.ok) for (const entry of dist.rows) deliveryByKey.set(String(entry.actor) + '|' + String(entry.dayKey), entry);
      else deliveryOk = false;
    } catch { deliveryOk = false; }
  }
  const emptyDelivery = () => ({
    total: 0,
    byState: Object.fromEntries(ACT_OUTCOMES.map((state) => [state, 0])),
    bySelection: Object.fromEntries(IMPORTANCE_SELECTIONS.map((selection) => [selection, 0])),
  });

  const out = [];
  for (const day of days) {
    for (const owner of picked) {
      const row = rows.get(owner.ownerId + '|' + day);
      if (!row) continue;
      if (!turnsOk) row.turns = null;
      if (!costOk) row.cost = null;
      if (!memoryOk) row.memory = null;
      else if (!pendingOk) row.memory = { ...row.memory, pending: null, sensitivePending: null };
      if (!feedbackOk) row.feedback = null;
      if (row.cards.cards > 0) {
        row.cards.modelRate = Math.round((row.cards.model / row.cards.cards) * 1000) / 10;
        row.cards.modelRateLow = row.cards.modelRate < 80;
      }
      row.cards.errorsTop = row.cards.errorsTop.sort((a, b) => b.count - a.count).slice(0, 3);
      row.quotes = row.quotes.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, QUOTES_PER_ROW);
      // 有效互动：任一部分读不到 → 总数与 ¥/次 都为 null（不拿残缺分母算钱）；N=0 时 ¥/次 也为 null（0 不能做分母）。
      const eff = row.effective;
      if (eff._fileKeys) delete eff._fileKeys;
      if (!turnsOk) eff.byKind.turns = null;
      if (!cardsOk) eff.byKind.cards = null;
      if (!tasksOk) { eff.byKind.tasks = null; eff.byKind.files = null; }
      if (!memoryOk) eff.byKind.memory = null;
      const parts = Object.values(eff.byKind);
      eff.total = parts.every((n) => typeof n === 'number' && Number.isFinite(n))
        ? parts.reduce((sum, n) => sum + n, 0) : null;
      eff.costPer = eff.total !== null && eff.total > 0 && row.cost
        ? Math.round((row.cost.yuan / eff.total) * 1e6) / 1e6 : null;
      // G3 ③：九态分布（开关关闭时该字段不出现，保持既有行形状）。
      if (deliveryOn) {
        if (!deliveryOk) row.delivery = null;
        else {
          const entry = deliveryByKey.get(owner.ownerId + '|' + day);
          row.delivery = entry ? { total: entry.total, byState: entry.byState, bySelection: entry.bySelection } : emptyDelivery();
        }
      }
      out.push(row);
    }
  }

  return {
    ok: true,
    from: start,
    to: end,
    days,
    generatedAt: new Date(now).toISOString(),
    owners: picked.map((owner) => ({ ownerId: owner.ownerId, username: owner.username, displayName: owner.displayName ?? null })),
    rows: out,
    notes: {
      claims: 'chat.claim 只在对话流里实时下发（SSE），服务端没有历史存储——按「不新增存储」口径显示 —（不编数）。',
      tools: 'tool.result 同样只在实时流里；逐工具次数/失败请看「能力调用」列（底座能力账）。',
      cost: '花费来自 usage.json（模型 token / 搜索 / ASR / TTS / Fetch）；当前没有配置每日花费上限，因此不标黄。',
      capabilities: '能力调用来自 capability-usage.json（底座第一期，TOMORROW_RUNTIME_V1=1 才记）；日键按账本写入时的日（UTC）。',
      runs: '最近运行来自运行账（底座第二期，TOMORROW_RUNTIME_V1=1 才记）；点开逐步走 GET /api/admin/runs?owner=&run=。',
      memory: '直写=记忆直写（source「对话 · 你说的」）；待确认/敏感=extract-pending.json 当日的待确认条目。',
      effective: '有效互动=用户当天实际用到的产出，1 个对象算 1 次，同一对象同一天只算 1 次：对话轮=用户发出的消息；卡片=点开或标「有用/已处理」（「不想看」不算、只曝光没动作不算）；任务=非例程新建或标完成（同天新建又完成只算 1 次）；文件=当天新建任务上挂的输出文件（按 url/文件名去重）；记忆更新=当天新增/改写的事实（待确认候选、夜间推断不算）。¥/次=当日总花费÷有效互动。',
      effectiveMissing: '有效互动的任一部分读不到时，总数和 ¥/次都显示 —（不拿残缺分母算钱）：卡片读 tck index.json、任务/文件读 app.sqlite 的 tasks（只读）、记忆读 memory.json、对话读 messages.json。',
      delivery: deliveryOn
        ? (deliveryOk
          ? '投递结果=Today 九态 actOutcome（push/no_delivery/deferred_dnd/suppressed/pending/quarantined/canceled/not_run/unknown），按账号×业务日统计；来源为 push tick / 手动 push 的写路径（feed GET 不写）。'
          : '投递结果账本读取失败：本页 delivery 列显示 —（不编数）。')
        : '投递结果账本开关未启用（TOMORROW_DELIVERY_OUTCOME_JOURNAL=0）：本页不显示 delivery 列。',
    },
  };
}
