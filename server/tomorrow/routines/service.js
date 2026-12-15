// 例程应用服务（L4 入口服务）：例程 CRUD + 到点触发（tick）。
// HTTP 入口只依赖本服务与 ownerRead 会话；存储（L3 routines/store.js）与
// 动作落地（任务域 owner store / 消息存储）都在本层编排。
// 触发语义：claimDue 在存储锁内原子认领（lastRunAt/nextRunAt 只推进一次），
// 再执行动作；动作失败也记录 lastRun.error，不倒退时间、不无限重试（错过就跳过）。
import { createHash } from 'node:crypto';
import { storeForOwner } from '../authn/ownerStore.js';
import { createMessageStore, MAIN_CONVERSATION } from '../messageStore.js';
import { errorBody } from '../errorEnvelope.js';
import { describeSchedule, isDue } from './schedule.js';
import { createRoutineStore, MAX_ACTION_TEXT, MAX_TITLE } from './store.js';

const MAX_OWNERS_PER_TICK = 500;
const CREATE_KEYS = ['title', 'schedule', 'action', 'enabled'];
const UPDATE_KEYS = ['title', 'schedule', 'action', 'enabled'];

const FAILURES = {
  'routines.invalid_input': [400, 'demo.invalid_input'],
  'routines.not_found': [404, 'demo.not_found'],
  'routines.limit': [409, 'routine.limit'],
  'routines.busy': [409, 'routine.busy'],
  'routines.storage_error': [503, 'demo.storage_error'],
  'routine.invalid_schedule': [400, 'routine.invalid_schedule'],
};

function failure(result) {
  const [status, code] = FAILURES[result.code] || [500, 'demo.storage_error'];
  return { status, body: errorBody(code, result.message || '例程操作失败') };
}

const iso = (ms) => new Date(ms).toISOString();
const truncate = (text, max) => String(text).slice(0, max);

function unknownKeys(input, allowed) {
  return Object.keys(input).filter((key) => !allowed.includes(key));
}

// P0-2：例程任务 id 确定性化。任务域已有「确定性 id + INSERT OR IGNORE」的幂等约定
// （plan 任务 = planTaskId(operationId)），routine 此前用 randomUUID 绕过了它——同一例程
// 同一次到点被重执行（守护 tick 重放 / 快照恢复回滚 nextRunAt 等）会重复建任务。
// 现在 id 由例程定义（id/title/schedule/action 参数）+ 发生日（本地日期）派生：
// 同一例程同一天同参数 → 同一 id → 重复执行落在同一条任务上（只建一次）。
const taskHash = (seed) => createHash('sha256').update(String(seed)).digest('hex');

function localDayKeyOf(ms) {
  const date = new Date(Number.isFinite(Number(ms)) ? Number(ms) : Date.now());
  const pad = (value) => String(value).padStart(2, '0');
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
}

// 幂等任务 id 派生（导出供测试直接锁定口径）：同一 routine 同一天同参数 → 同一 id。
export function routineTaskIdOf(routine, occurrenceMs) {
  const seed = JSON.stringify([
    routine.id,
    localDayKeyOf(occurrenceMs),
    routine.title,
    routine.action && routine.action.type,
    routine.action && typeof routine.action.text === 'string' ? routine.action.text : null,
    routine.schedule,
  ]);
  return 'task-routine-' + taskHash(seed).slice(0, 16);
}

// 对外投影：不暴露 ownerId；补时间表文案与「是否已到点」，前端不必自己解析 schedule。
export function projectRoutine(routine, nowMs = Date.now()) {
  if (!routine) return null;
  return {
    id: routine.id,
    title: routine.title,
    action: routine.action,
    schedule: routine.schedule,
    scheduleText: describeSchedule(routine.schedule),
    enabled: routine.enabled,
    due: routine.enabled && isDue(routine.nextRunAt, nowMs),
    lastRunAt: routine.lastRunAt,
    nextRunAt: routine.nextRunAt,
    createdAt: routine.createdAt,
    updatedAt: routine.updatedAt,
    lastRun: routine.lastRun,
    // P0-1 写侧来源（R7.1，additive）：新写入对象带来源时回显同名字段；旧对象无这些字段时形状不变。
    ...Object.fromEntries(['origin', 'source', 'sourceKind', 'sourceBasis', 'sourceConversationId', 'sourceMessageId', 'sourceTurnId', 'conversationId', 'messageId', 'turnId', 'taskId', 'projectId']
      .filter((key) => typeof routine[key] === 'string' && routine[key]).map((key) => [key, routine[key]])),
  };
}

export function listRoutines(actor) {
  const result = createRoutineStore().list({ ownerId: actor });
  if (!result.ok) return failure(result);
  const nowMs = Date.now();
  const items = result.routines.map((routine) => projectRoutine(routine, nowMs));
  return { status: 200, body: { object: 'list', items, count: items.length } };
}

export function createRoutine(actor, input, options = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { status: 400, body: errorBody('demo.invalid_input', '请求体必须是 JSON 对象') };
  }
  const unknown = unknownKeys(input, CREATE_KEYS);
  if (unknown.length) return { status: 400, body: errorBody('demo.invalid_input', '包含不支持的字段：' + unknown.join(',')) };
  if (input.title === undefined) return { status: 400, body: errorBody('demo.invalid_input', '缺少 title') };
  if (input.schedule === undefined) return { status: 400, body: errorBody('demo.invalid_input', '缺少 schedule') };
  const result = createRoutineStore().create({
    ownerId: actor,
    title: input.title,
    action: input.action,
    schedule: input.schedule,
    enabled: input.enabled === undefined ? true : input.enabled,
    // P0-1 写侧来源（R7.1，additive）：只接受内部调用方（工具/规则/手动入口）传入的真实来源对象；外部 HTTP body 不接受 source 字段。
    ...(options && options.source && typeof options.source === 'object' ? { source: options.source } : {}),
  });
  return result.ok
    ? { status: 200, body: { object: 'routine', routine: projectRoutine(result.routine) } }
    : failure(result);
}

export function updateRoutine(actor, id, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { status: 400, body: errorBody('demo.invalid_input', '请求体必须是 JSON 对象') };
  }
  const unknown = unknownKeys(input, UPDATE_KEYS);
  if (unknown.length) return { status: 400, body: errorBody('demo.invalid_input', '包含不支持的字段：' + unknown.join(',')) };
  if (!UPDATE_KEYS.some((key) => key in input)) {
    return { status: 400, body: errorBody('demo.invalid_input', 'PATCH 至少需要一个可改字段：' + UPDATE_KEYS.join('/')) };
  }
  const result = createRoutineStore().update({ ownerId: actor, id, patch: input });
  return result.ok
    ? { status: 200, body: { object: 'routine', routine: projectRoutine(result.routine) } }
    : failure(result);
}

export function deleteRoutine(actor, id) {
  const result = createRoutineStore().remove({ ownerId: actor, id });
  return result.ok
    ? { status: 200, body: { object: 'routine', id: result.routine.id, title: result.routine.title, removed: true } }
    : failure(result);
}

// 单条例程的动作执行：message → 主会话一条 assistant 提醒；task → owner 任务域建一条 plan 任务。
// 返回 {ok, targetId?, error?}；异常一律收敛成失败结果，不影响同批其他例程。
function executeAction(owner, routine, nowMs) {
  try {
    if (routine.action.type === 'message') {
      const text = truncate(routine.action.text || ('例程提醒：' + routine.title), MAX_ACTION_TEXT);
      const id = 'routine-msg-' + routine.id.replace(/^routine-/, '') + '-' + nowMs.toString(36);
      const appended = createMessageStore().append({
        actor: owner,
        conversationId: MAIN_CONVERSATION,
        id,
        role: 'assistant',
        text,
        ts: iso(nowMs),
      });
      if (!appended.ok) return { ok: false, error: appended.message || appended.code || '消息写入失败' };
      return { ok: true, targetId: appended.item.id };
    }
    const taskId = routineTaskIdOf(routine, nowMs);
    const description = truncate(
      routine.action.text || ('例程「' + routine.title + '」到点自动创建'),
      MAX_ACTION_TEXT,
    );
    const created = storeForOwner(owner).tasks.create({
      id: taskId,
      name: truncate(routine.title, MAX_TITLE),
      description,
      status: 'queued',
      taskType: 'plan',
      labels: ['routine', routine.id],
      sourceKind: 'routine',
      createdAt: iso(nowMs),
    });
    // 积压上游信封：store 的显式拒绝（如 queue_capacity_exceeded 超限）必须透传真实原因，
    // 落进 lastRun.error 供排障/前端可见——绝不静默吞成笼统的「任务存储不可用」。
    if (!created || created.ok === false) {
      const reason = String((created && (created.error || created.message || created.code)) || '任务存储不可用');
      return { ok: false, error: '任务创建失败：' + reason };
    }
    return { ok: true, targetId: taskId };
  } catch (error) {
    return { ok: false, error: '执行失败：' + truncate((error && error.message) || error, 300) };
  }
}

function tickGroup(store, owner, nowMs) {
  const claimed = store.claimDue({ ownerId: owner, now: nowMs });
  if (!claimed.ok) {
    return {
      actor: owner,
      ok: false,
      code: claimed.code,
      message: claimed.message,
      claimed: 0,
      executed: 0,
      failed: 0,
      results: [],
    };
  }
  const results = claimed.routines.map((routine) => {
    const outcome = executeAction(owner, routine, nowMs);
    const recorded = store.recordRun({
      ownerId: owner,
      id: routine.id,
      run: {
        at: routine.lastRunAt,
        ok: outcome.ok,
        kind: routine.action.type,
        targetId: outcome.targetId,
        error: outcome.error,
      },
      now: nowMs,
    });
    return {
      id: routine.id,
      title: routine.title,
      action: routine.action.type,
      ok: outcome.ok,
      targetId: outcome.targetId || null,
      error: outcome.error || null,
      nextRunAt: routine.nextRunAt,
      enabled: routine.enabled,
      lastRunRecorded: recorded.ok,
    };
  });
  const executed = results.filter((item) => item.ok).length;
  return {
    actor: owner,
    ok: true,
    claimed: results.length,
    executed,
    failed: results.length - executed,
    results,
  };
}

// 到点触发：all=true 时扫所有有例程的 owner（guardian 全量 tick）；否则只处理 actor。
// now 可显式注入（epoch ms），供调度复核/测试确定时间；缺省用服务器当前时间。
export function tickRoutines({ actor = null, now = Date.now(), all = false } = {}) {
  const store = createRoutineStore();
  const nowMs = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  let owners;
  if (all) {
    const listed = store.listOwners();
    if (!listed.ok) return failure(listed);
    owners = listed.owners.slice(0, MAX_OWNERS_PER_TICK);
  } else {
    if (!actor) return { status: 400, body: errorBody('demo.invalid_input', '缺少 actor') };
    owners = [actor];
  }
  const groups = owners.map((owner) => {
    try {
      return tickGroup(store, owner, nowMs);
    } catch (error) {
      return {
        actor: owner,
        ok: false,
        code: 'routines.storage_error',
        message: truncate((error && error.message) || error, 200),
        claimed: 0,
        executed: 0,
        failed: 0,
        results: [],
      };
    }
  });
  const totals = groups.reduce((sum, group) => ({
    owners: sum.owners + 1,
    claimed: sum.claimed + group.claimed,
    executed: sum.executed + group.executed,
    failed: sum.failed + (group.failed || 0) + (group.ok ? 0 : 1),
  }), { owners: 0, claimed: 0, executed: 0, failed: 0 });
  return {
    status: 200,
    body: {
      object: 'routines-tick',
      now: nowMs,
      nowIso: iso(nowMs),
      scope: all ? 'all' : 'owner',
      groups,
      totals,
    },
  };
}
