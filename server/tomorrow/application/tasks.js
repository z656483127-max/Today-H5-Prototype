import { storeForOwner } from '../authn/ownerStore.js';
import { createHash } from 'node:crypto';
import { listWorkArtifacts } from '../workArtifactStore.js';
import { defaultFeedbackStore } from '../feedback.js';
import { applyDisposition } from '../taskDisposition.js';
import { recoverPlan } from '../planService.js';
import { projectTask } from '../taskProjection.js';
import { errorBody } from '../errorEnvelope.js';
import { runOne } from '../taskWorker.js';
import { dueOf } from '../dueTime.js';
import { businessDayKey } from '../businessDay.js';
import { resolveRelativeDays } from '../relativeDayNote.js';
import { createMemoryStore } from '../memory.js';
import { createMessageStore } from '../messageStore.js';
import { taskMatchesFact } from '../memory/taskLink.js';
import { taskMemoryLinks, taskMemoryRefIds } from './workMemoryLinks.js';
// G4 治理（2026-12-11）：按账号灰度的统一读法（全关/白名单/全开）
import { flagEnabled } from '../contracts/flagRollout.js';

// P1-D（记忆 ↔ 工作 写入侧链接）：把已落盘的 result.memoryRefs / result.memoryLinks 以只增字段
// memoryRefs（factId 列表，保序去重）回显在任务读口；没有落盘记忆关联的任务形状不变。
function withTaskMemoryRefs(task) {
  if (!task || !task.id) return task;
  const ids = taskMemoryRefIds(task);
  if (!ids.length || (Array.isArray(task.memoryRefs) && task.memoryRefs.length)) return task;
  return { ...task, memoryRefs: ids };
}

export function listTasks(actor, limit) {
  return storeForOwner(actor).tasks.list({ limit }).map(projectTask).map(withTaskMemoryRefs);
}

export function getTask(actor, id) {
  const task = storeForOwner(actor).tasks.get(id);
  return task ? withTaskMemoryRefs(projectTask(task)) : null;
}

export async function changeTaskDisposition(actor, taskId, action, options = {}) {
  const store = storeForOwner(actor);
  if (action === 'recover') {
    const r = await recoverPlan({ taskId, taskStore: store, actor });
    if (!r.ok) {
      const code = r.status === 404 ? 'demo.not_found' : r.conflict ? 'demo.conflict'
        : r.status === 'needs_reconciliation' ? 'demo.reconciliation_required' : 'demo.storage_error';
      return { status: r.status === 404 ? 404 : 409, body: errorBody(code, r.error || '失败') };
    }
    return { status: 200, body: { object: 'task', task: withTaskMemoryRefs(projectTask(r.task)), recovered: r.recovered,
      executed: r.executed, duplicate: r.duplicate, action } };
  }
  // ② cancel 的版本校验（可选）：客户端带 expectedVersion 时先做入参校验；
  // 真正的并发保护在 store 的原子 CAS（见 taskDisposition.applyDisposition），不依赖客户端是否带版本。
  if (options.expectedVersion !== undefined && (!Number.isInteger(options.expectedVersion) || options.expectedVersion < 1)) {
    return { status: 400, body: errorBody('demo.invalid_input', '任务版本无效，请刷新后重试') };
  }
  const r = applyDisposition(store, taskId, action, options);
  if (r.status !== 200) {
    const code = r.error === 'task_state_conflict' || r.error === 'version_conflict' ? 'demo.version_conflict'
      : r.error === 'task_version_unavailable' ? 'demo.task_version_unavailable'
      : { 404: 'demo.not_found', 400: 'demo.invalid_action', 409: 'demo.illegal_transition' }[r.status] || 'demo.storage_error';
    const message = code === 'demo.version_conflict' ? '任务在别处变过，已读回最新版本，请再试一次' : (r.error || '失败');
    return { status: r.status, body: errorBody(code, message) };
  }
  if (!r.unchanged) linkTaskMemory(actor, r.task || store.tasks.get(taskId), action);
  return { status: 200, body: { object: 'task', task: withTaskMemoryRefs(projectTask(r.task)), unchanged: r.unchanged, action } };
}

// 记忆成熟度 #2：任务完成/取消 → 同一件事的计划类记忆失效（可撤回）；恢复任务 → 复原。开关 TOMORROW_MEMORY_TASK_LINK=1（默认关）。
// 记忆写失败不影响任务处置结果。
export function linkTaskMemory(actor, task, action, { env = process.env, memory = null } = {}) {
  if (!flagEnabled('TOMORROW_MEMORY_TASK_LINK', { env, actor }) || !task || !task.id) return null;
  try {
    const mem = memory || createMemoryStore();
    if (action === 'restore') return mem.unsettleByTask(actor, { taskId: task.id });
    if (action !== 'complete' && action !== 'cancel') return null;
    const title = String(task.title || task.name || '');
    return mem.settleByTask(actor, { taskId: task.id, title, outcome: action === 'cancel' ? 'cancelled' : 'done', matches: (text) => taskMatchesFact(title, text) });
  } catch { return null; }
}

// DSH 任务单 ③（2026-12-06）：任务页「改时间」。dueAt 更新走版本 CAS（expectedVersion），陈旧版本 409，绝不盲写。
// D-01 修复（2026-12-07）：原实现把 dueAt 交给通用 update 做 CAS，但 dueAt 不是内容字段、不推进 version，
// 客户端的 expectedVersion 永远等于当前版本 → 两次并发改时间都成功（后写覆盖先写、永不 409，审计 D-01 空转）。
// 现改走 store 的原子原语 tasks.rescheduleDueAt：锁/事务内验 expectedVersion + 终态检查后写 dueAt，
// 并把这次用户改期当作一次显式修订推进内容版本（+1），第二次带旧版本的改时间必然 409 demo.version_conflict。
export function changeTaskDueAt(actor, taskId, { dueAt, expectedVersion } = {}) {
  const store = storeForOwner(actor);
  const task = store.tasks.get(taskId);
  if (!task) return { status: 404, body: errorBody('demo.not_found', '任务不存在') };
  if (dueAt !== null && !Number.isFinite(dueAt)) {
    return { status: 400, body: errorBody('demo.invalid_input', '到期时间无效（毫秒时间戳或 null）') };
  }
  if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
    return { status: 400, body: errorBody('demo.invalid_input', '任务版本无效，请刷新后重试') };
  }
  const disp = String(task.disposition || 'pending');
  if (disp === 'done' || disp === 'cancelled') {
    return { status: 409, body: errorBody('demo.illegal_transition', '已完成或已取消的任务不能再改时间') };
  }
  const r = typeof store.tasks.rescheduleDueAt === 'function'
    ? store.tasks.rescheduleDueAt({ id: taskId, dueAt, expectedVersion })
    : store.tasks.update(taskId, { dueAt, expectedVersion }); // 兼容无原子原语的 store（测试桩/旧后端）
  if (!r || r.ok === false) {
    if (r && r.code === 'version_conflict') return { status: 409, body: errorBody('demo.version_conflict', '任务在别处变过，已读回最新版本，请再试一次') };
    if (r && r.code === 'task_version_unavailable') return { status: 409, body: errorBody('demo.task_version_unavailable', '该任务暂无权威版本，请刷新后重试') };
    if (r && r.code === 'illegal_transition') return { status: 409, body: errorBody('demo.illegal_transition', '已完成或已取消的任务不能再改时间') };
    if (r && (r.code === 'invalid_input' || r.code === 'invalid_expected_version')) return { status: 400, body: errorBody('demo.invalid_input', '到期时间或任务版本无效，请刷新后重试') };
    if (r && r.code === 'not_found') return { status: 404, body: errorBody('demo.not_found', '任务不存在') };
    return { status: 500, body: errorBody('demo.storage_error', (r && r.error) || '存储更新失败') };
  }
  return { status: 200, body: { object: 'task', task: withTaskMemoryRefs(projectTask(store.tasks.get(taskId))), action: 'reschedule', dueAt } };
}

// DSH 任务单 ③（2026-12-06）：任务页「删除」。最小实现：删 tasks 行本身；
// 相关回执/台账/推送额度等派生数据不级联清理（账号级 purge 已有独立流程）。
export function deleteTask(actor, taskId) {
  const store = storeForOwner(actor);
  if (!store.tasks.get(taskId)) return { status: 404, body: errorBody('demo.not_found', '任务不存在') };
  const r = store.tasks.remove(taskId);
  if (!r || !r.removed) return { status: 500, body: errorBody('demo.storage_error', '删除未生效，请重试') };
  return { status: 200, body: { object: 'task', id: taskId, removed: true } };
}

export function changeTaskState(actor, taskId, state) {
  if (!storeForOwner(actor).tasks.get(taskId)) {
    return { status: 404, body: errorBody('demo.not_found', 'task not found') };
  }
  const feedback = defaultFeedbackStore();
  const r = state === 'pending' ? feedback.restoreTaskState({ taskId, actor })
    : feedback.setTaskState({ taskId, actor, state });
  if (!r.ok) return { status: 400, body: errorBody('demo.invalid_input', r.message) };
  return { status: 200, body: { object: 'taskState', taskId, state: r.state } };
}

export function listTaskStates(actor) {
  const fb = defaultFeedbackStore();
  const items = fb.listTaskStates({ actor });
  const project = (x) => ({ taskId: x.taskId, state: x.state, deferredUntil: x.deferredUntil || null });
  const muted = items.filter((x) => x.state === 'muted').map(project);
  const deferred = items.filter((x) => x.state === 'deferred').map(project);
  return { object: 'list', items, muted, deferred, counts: { muted: muted.length, deferred: deferred.length } };
}


export async function getTaskDetail(actor,id,stateHeader){
  const task=getTask(actor,id);
  if(!task)return {status:404,body:errorBody('demo.not_found','任务不存在')};
  const {readTaskCard}=await import('./cardActions.js');
  let current;
  try { current=await readTaskCard(actor,id,stateHeader); }
  catch { return {status:503,body:errorBody('card.storage_error','详情暂时不可用，请重试')}; }
  if(current.status!==200)return current;
  return {status:200,body:{object:'task',task:{...task,card:current.body.card}}};
}

// 聊天里建的提醒（task_create）落库后直接收口为「已记下」（cc 2026-12-06 全链审计·存储刀→呈现刀）：
// 这类任务没有要执行的整理步骤，此前一直停在 queued，任务页永远显示「排队中」，像卡住了。
// 走同一个 Worker 认领 → 成功，成果不另列事项（任务名就是这件事；到期由 dueAt 显示，不编造时间）。
// 时间出处（cc 2026-12-07，S2 反编造；记忆基准 + 编造判官交叉验证发现）：用户说「下周三去杭州出差」，
// 模型调 task_create 时只能传一个 ISO 时刻（12-09T09:00），「他只说了日期」这件事就丢了——
// 之后问「我哪天出差」，真机 3/3 答「早上 9 点」，把系统默认时刻当成用户说过的话。
// 这里不改时间口径（默认时刻规则归 DSH / dueTime.js），只记出处：对照用户这句原话里的时间表达，
// 落到同一天 → 记原话的精度（minute/slot/day/week）；原话里没有时间、模型却给了时刻 → 'guessed'。
export function dueProvenance(userText, dueMs, nowMs = Date.now()) {
  if (!Number.isFinite(dueMs)) return null;
  const said = dueOf(String(userText || ''), nowMs);
  if (said.dueAt === null) return 'guessed';
  if (businessDayKey(said.dueAt) !== businessDayKey(dueMs)) {
    // 第二意见（R1 交叉验证：dueOf 把「大后天」算成后天，日子对不上就误标成有钟点，对话里又说「早上 9 点」）：
    // 原话里的相对日期按说话那天算出来正好是这一天，且原话里没有时段/钟点 → 他只说了日期
    const day = businessDayKey(dueMs);
    const toKey = (label) => { const m = /^(\d+)月(\d+)日/.exec(label); return m && day.slice(5) === String(m[1]).padStart(2, '0') + '-' + String(m[2]).padStart(2, '0'); };
    const noClock = !/[点时:：]|早上|上午|中午|下午|傍晚|晚上|凌晨|夜里/.test(String(userText || ''));
    if (noClock && resolveRelativeDays(userText, nowMs).some((n) => toKey(n.date))) return 'day';
    return 'minute'; // 模型按别的说法算了别的日子：不猜，按它给的时刻算
  }
  return said.precision === 'minute' ? 'minute' : said.precision || 'minute';
}

// duePrecision 绑定它描述的那个 dueAt（dueFor）：之后在任务页或聊天里改了时间，出处自动失效，不会留下过期的「没说几点」。
// P0-1 写侧来源（R7.1，additive）：把入口给出的真实来源上下文（conversation/message/turn/kind/basis）落进
// result_json；只有非空字符串才写，缺省/空串不写、不编造；不传 source 时 result 形状与旧版逐字一致。
export function taskSourceFields(source) {
  const s = source && typeof source === 'object' && !Array.isArray(source) ? source : {};
  const out = {};
  for (const [key, max] of [['sourceConversationId', 100], ['sourceMessageId', 120], ['sourceTurnId', 100], ['sourceKind', 40], ['sourceBasis', 80]]) {
    const v = s[key];
    if (typeof v === 'string' && v.trim()) out[key] = v.trim().slice(0, max);
  }
  if (Array.isArray(s.sourceMessageIds)) {
    const ids = [...new Set(s.sourceMessageIds.filter((v) => typeof v === 'string' && v.trim()).map((v) => v.trim().slice(0, 120)))];
    if (ids.length) out.sourceMessageIds = ids;
  }
  if (!out.sourceMessageIds && out.sourceMessageId) out.sourceMessageIds = [out.sourceMessageId];
  return out;
}

// P0-1 写侧来源（R7.1）：从本轮真实上下文取来源（conversation/turn/最近一条同文本用户消息 id）；
// 查不到就省略、不编造。messageId 必须真实存在于 messages.json（写侧与 coverage 同一可核验口径）。
export function chatSourceContext(actor, { conversationId = null, turnId = null, text = '' } = {}) {
  const cid = typeof conversationId === 'string' && conversationId.trim() ? conversationId.trim().slice(0, 100) : null;
  const tid = typeof turnId === 'string' && turnId.trim() ? turnId.trim().slice(0, 64) : null;
  let mid = null;
  try {
    const r = createMessageStore().list({ actor, conversationId: cid || 'main', limit: 20 });
    const items = r && r.ok && Array.isArray(r.items) ? r.items : [];
    const want = String(text || '').trim();
    const hit = [...items].reverse().find((m) => m && m.role === 'user' && m.id && typeof m.text === 'string' && m.text.trim() === want);
    if (hit) mid = String(hit.id).slice(0, 120);
  } catch { mid = null; }
  return {
    ...(cid ? { sourceConversationId: cid } : {}),
    ...(tid ? { sourceTurnId: tid } : {}),
    ...(mid ? { sourceMessageId: mid, sourceMessageIds: [mid] } : {}),
  };
}

// P0-1 写侧反向锚点投影（R7.1）：只把真实落盘的工作引用（task.result.memoryRefs / artifact.sources）投影到
// fact.workRefs；只投影真实存在且同 owner 的 fact（memory store.addWorkRefs 内校验），找不到 no-op，绝不造引用。
export function projectFactWorkRefs(actor, factIds, ref) {
  try {
    const ids = (Array.isArray(factIds) ? factIds : [])
      .map((x) => (typeof x === 'string' ? x : (x && (x.factId || x.memoryId || x.id))) || null)
      .filter(Boolean);
    if (!actor || !ids.length || !ref || typeof ref !== 'object') return { ok: true, updated: 0 };
    const type = ref.type === 'task' || ref.type === 'artifact' ? ref.type : null;
    const id = typeof ref.id === 'string' && ref.id.trim() ? ref.id.trim() : '';
    if (!type || !id) return { ok: true, updated: 0 };
    const store = createMemoryStore();
    if (typeof store.addWorkRefs !== 'function') return { ok: true, updated: 0 };
    return store.addWorkRefs(actor, ids, ref);
  } catch {
    return { ok: false, updated: 0 };
  }
}

export async function settleChatTask(store, taskId, title, { duePrecision = null, dueFor = null, memoryRefs = [], memoryLinks = [], source = null, actor = null } = {}) {
  const name = String(title || '').trim() || '未命名任务';
  // P1-D：创建任务的收口结果里带上相关记忆 factId 列表 + 有界明细（detail 只保留白名单字段）；
  // 没有命中时保持旧 result 形状不变（不写空数组/空明细）。重跑同任务由 runOne claim 幂等保证不重复堆。
  const merged = [];
  const seen = new Set();
  for (const src of [Array.isArray(memoryLinks) ? memoryLinks : [], Array.isArray(memoryRefs) ? memoryRefs : []]) {
    for (const item of src) {
      const factId = typeof item === 'string' ? item.trim() : (item && typeof item === 'object' ? String(item.factId || item.memoryId || item.id || '').trim() : '');
      if (!factId || seen.has(factId)) continue;
      seen.add(factId);
      merged.push(item);
    }
  }
  const linked = taskMemoryLinks({ result: { memoryLinks: merged } }).slice(0, 10);
  const linkedIds = linked.map((x) => x.factId);
  const sourceFields = taskSourceFields(source);
  const settled = await runOne(store, () => ({ title: name, items: [],
    uncertainties: [], mode: 'chat', modeLabel: '聊天里记下', sourceText: name, progress: 100, ...(duePrecision && Number.isFinite(dueFor) ? { duePrecision, dueFor } : {}),
    ...sourceFields,
    ...(linkedIds.length ? { memoryRefs: linkedIds, memoryLinks: linked } : {}) }),
    { workerId: 'chat-task', taskId, operationId: 'chat-task:' + taskId, now: Date.now });
  // P0-1：任务确实落盘后，把真实 memoryRefs 反向投影到 fact.workRefs（只投影真实引用；失败不影响任务收口）。
  if (linkedIds.length) {
    const owner = actor || (() => { try { return store.tasks.get(taskId)?.ownerId || null; } catch { return null; } })();
    if (owner) projectFactWorkRefs(owner, linkedIds, { type: 'task', id: taskId, basis: 'task_memoryRefs' });
  }
  return settled;
}

// Read only. Start with owner-scoped task IDs before consulting any receipt.
// Do not turn a manually checked task or provider acceptance into a delivery claim.
export function ownerActivity(actor, { limit = 20, tasks = storeForOwner(actor).tasks,
  artifacts = listWorkArtifacts } = {}) {
  const files = artifacts(actor, { limit: 50 });
  if (!files.ok || !Array.isArray(files.items)) throw new Error('Activity unavailable');
  const rows = [];
  function add(kind, id, title, date) {
    const at = typeof date === 'number' ? date : Date.parse(date);
    if (!id || !Number.isFinite(at) || at <= 0 || at > Date.now() || typeof title !== 'string' || !title.trim()) return;
    const label = Array.from(title.trim()).slice(0, 80).join('');
    rows.push({factId: kind + '-' + createHash('sha256').update(String(id)).digest('hex').slice(0,24),
      kind, title: label, text: (kind === 'file_created' ? '已生成文件《' : '已完成任务《') + label + '》', at});
  }
  for (const file of files.items) {
    if (file.owner === actor && file.hash) add('file_created',file.hash,file.title || file.filename,file.createdAt);
  }
  for (const task of tasks.list({limit:200})) {
    if (!task.id || task.status !== 'succeeded' || task.sourceKind === 'deployment' || task.disposition === 'muted') continue;
    const receipts = tasks.receipts.listByTask(task.id);
    const success = receipts.find(r => r.taskId === task.id && r.status === 'succeeded' && r.attempt === task.attempt);
    if (success) add('task_done',task.id,task.name,success.createdAt);
  }
  const seen = new Set();
  return rows.sort((a,b)=>b.at-a.at || a.factId.localeCompare(b.factId)).filter(row=>{
    if(seen.has(row.factId)) return false;
    seen.add(row.factId);
    return true;
  }).slice(0,limit);
}
