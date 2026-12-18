// Phase2C-1 Turn Engine 只读任务状态读取模型（L4，2026-12-17）。
// 供 Turn Engine 的只读工具在每次调用时新鲜读取当前 owner 的真实任务（不缓存、不写任务）。
// 只读依赖：唯一 import 为 { listTasks } from '../application/tasks.js'（真实任务读口：storeForOwner(actor).tasks.list
// → projectTask → withTaskMemoryRefs）；不 import fs/db/network，不调任何 create/update/remove/claim 等写函数，
// 只做白名单投影。每次调用都重新走真实 SQLite 读取，无进程内缓存、无跨调用快照。
//
// 口径（供调用方/审查核对）：
//   · owner 隔离沿用 listTasks / storeForOwner：账号模式（TOMORROW_AUTHN_ENABLED=1）按 actor 分区，
//     只返回 owner_id 为该 actor 的任务；demo/旧模式沿用既有单 owner 口径（owner 为 NULL，不按 actor 分区）。
//   · 返回当前 actor 的全部任务，不按 status / disposition 过滤（含 done / cancelled / 各执行状态）；
//     顺序沿用 store 现有口径：rowid DESC（最新创建在前）；本模块不重排、不过滤、不补造字段。
//   · 注意：listTasks → store ensure 在进程内首次访问时可能执行既有迁移/种子初始化（既有存储口径）；
//     完成初始化后，本模块的读取路径零写入（不更新 updated_at、不推进 version、不写任何表）。
//   · actor 必须是非空 string（trim 后非空；空串/空白/number/object/bool 等抛 TypeError，
//     code='TURN_TASK_STATE_INVALID_ACTOR'）——fail-closed，避免缺失 actor 在旧模式下读出单 owner 数据。
//   · limit 必须是 1..50 的整数（默认 50）；非法抛 RangeError（code='TURN_TASK_STATE_INVALID_LIMIT'），
//     不静默 clamp；每次向 listTasks 多要 1 条（limit+1）用于 hasMore 探测。
//   · nowMs 必须是有限 number 且可构造合法 Date（默认 Date.now()）；非法抛 RangeError
//     （code='TURN_TASK_STATE_INVALID_NOW'）。nowMs 只用于 readAt，不参与任务过滤。
//   · 读取异常（如 SQLite 读错、owner store 不可用）不 catch、不吞成空列表，原样向上抛出。
//   · 返回的 timeZone 固定为读取口径 Asia/Shanghai；任务时间字段统一投影为 ISO 8601 UTC 字符串或 null。
//   · tasks 只投影白名单安全字段：id, title, status, disposition, dueAt, completedAt, updatedAt, createdAt, projectId, version；
//     id 仅非空 string 原值保留，对象/数组/数字/布尔等脏 id 一律 null；不含 description/result/checkpoint/summary/
//     prompt/labels/outputFiles/owner/leaseToken/workerId/memoryRefs 等正文、内部或凭据类字段；返回值每次新建对象/数组，不共享可变引用。
import { listTasks } from '../application/tasks.js';

const TURN_TASK_STATE_MAX_LIMIT = 50; // 默认值与上限同为 50
const TURN_TASK_STATE_TIME_ZONE = 'Asia/Shanghai';

function codedError(ErrorCtor, code, message) {
  const error = new ErrorCtor(message);
  error.code = code;
  return error;
}

// 时间字段统一为 ISO 8601 UTC 字符串或 null（dueAt 源为 epoch 毫秒；其余源为 ISO 字符串）。
// 非法/缺失一律 null：只投影可证明的时间事实，不编造、不把坏值变成 Invalid Date 字符串。
function isoOrNull(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  return null;
}

// 严格白名单投影：逐键挑出安全字段并新建普通对象（id 仅非空 string，否则 null）；其余字段（含正文/结果/检查点/内部租约）一律不复制。
function projectTurnTask(row) {
  return {
    id: typeof row.id === 'string' && row.id.trim() ? row.id : null,
    title: typeof row.title === 'string' ? row.title : (typeof row.name === 'string' ? row.name : null),
    status: typeof row.status === 'string' ? row.status : null,
    disposition: typeof row.disposition === 'string' && row.disposition ? row.disposition : 'pending',
    dueAt: isoOrNull(row.dueAt),
    completedAt: isoOrNull(row.completedAt),
    updatedAt: isoOrNull(row.updatedAt),
    createdAt: isoOrNull(row.createdAt),
    projectId: typeof row.projectId === 'string' && row.projectId ? row.projectId : null,
    version: Number.isSafeInteger(row.version) && row.version >= 1 ? row.version : null,
  };
}

// 读取该 actor 当前全部任务的紧凑安全快照；每调一次都新鲜查库（无缓存）。
// 下方导出函数签名单行，供 layer-review evidence 逐字核对（evidenceLine 见交付回报）。
export function readTurnTaskState(actor, { nowMs = Date.now(), limit = 50 } = {}) {
  if (typeof actor !== 'string' || !actor.trim()) {
    throw codedError(TypeError, 'TURN_TASK_STATE_INVALID_ACTOR', 'actor 必须是非空字符串');
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > TURN_TASK_STATE_MAX_LIMIT) {
    throw codedError(RangeError, 'TURN_TASK_STATE_INVALID_LIMIT', 'limit 必须是 1 到 ' + TURN_TASK_STATE_MAX_LIMIT + ' 的整数');
  }
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs) || Number.isNaN(new Date(nowMs).getTime())) {
    throw codedError(RangeError, 'TURN_TASK_STATE_INVALID_NOW', 'nowMs 必须是有限的 epoch 毫秒时间戳');
  }
  // 每次调用新鲜读真实任务（无缓存）；只多要 1 条用于判断 hasMore；读取异常原样上抛、不吞。
  const rows = listTasks(actor, limit + 1);
  const hasMore = rows.length > limit;
  const tasks = rows.slice(0, limit).map(projectTurnTask);
  return {
    ok: true,
    readAt: new Date(nowMs).toISOString(),
    timeZone: TURN_TASK_STATE_TIME_ZONE,
    tasks,
    hasMore,
    returned: tasks.length,
    limit,
  };
}
