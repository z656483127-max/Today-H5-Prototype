// Phase2A/2C-1 Turn Engine 只读工具层（L4，2026-12-17；Phase2C-1 增加第二个只读工具 get_task_state）。
// 本文件是模型唯一能触碰的“工具面”，只读、fail-closed；不接生产聊天/路由，不写任何数据。
//
// 安全边界（确定性代码兜底，不依赖模型自觉）：
//   1. allowlist 仅两个只读工具：get_calendar_state（TURN_READ_TOOL_NAME）与 get_task_state（TURN_TASK_READ_TOOL_NAME）。
//      本模块不存在任何写工具或写函数；未知/写工具名（task_create、task_complete、delete_event、set_reminder…）在任何
//      参数解析与读取之前直接拒绝，返回 {ok:false, code:'TURN_TOOL_NOT_ALLOWED'}，不调用 readScheduleState / readTaskState。
//   2. 参数严格校验（两个工具同一口径）：只接受 JSON 对象；仅允许 query、limit 两个键（additionalProperties:false 同口径）；
//      query 必须是字符串且长度 <=80（按 trim 后非空子串做标题/名称过滤，大小写不敏感；trim 后为空视为不过滤）；
//      limit 必须是 1..50 的整数（默认 20）；未知字段/坏 JSON/类型错误/超限 → {ok:false, code:'TURN_TOOL_ARGS_INVALID'}，
//      不读取。任一非法参数整批不读（由 loop 在整批预校验后派发）。
//   3. 读取只经调用方注入的 readScheduleState(actor, { nowMs, limit: 50 }) 或 readTaskState(actor, { nowMs, limit: 50 })，
//      每次执行都新鲜读取、不缓存；actor 与 nowMs 只来自调用方上下文（loop 入参），绝不从模型 args 读取或覆盖——
//      模型无法换账号或改时间。Phase2B-1 严格口径：actor 必须是非空字符串（trim 后非空；空串/空白/number/object/bool
//      等一律 TypeError，与真实读取器的 string 要求一致），原样透传；nowMs 必须是有限时间戳且移位到 Asia/Shanghai
//      （+08:00）后仍是合法 Date（避免极端值在墙钟/回退 ISO 处产生 NaN），否则 TypeError。
//      模型只能影响 query（标题/名称子串）与 limit（返回条数，最终最多 50）。
//   4. 读取抛错 / 返回 ok!==true / 对应集合（events 或 tasks）非数组 → {ok:false, code:'TURN_READ_FAILED'}（fail-closed，不猜数据）。
//      读取失败详情不回传模型、不外泄（message 固定安全文案，不含原始异常/路径）。
//   5. 成功只返回白名单安全字段：
//      · 日程：{ ok:true, events, returned, hasMore, readAt, timeZone }；事件字段白名单见 TURN_EVENT_FIELDS；
//      · 任务：{ ok:true, tasks, returned, hasMore, readAt, timeZone }；任务字段白名单见 TURN_TASK_FIELDS；
//      owner/deleted_at/位置锚点/description/result/checkpoint 等内部或大字段一律剥离。
//      hasMore 为 true 表示结果可能不完整：命中数超过 limit，或上游读取本身被截断（read.hasMore === true）。
//   6. 本模块无任何模块依赖（不引入文件系统/数据库/网络/模型 SDK/readModels）；唯一读依赖是注入函数。
//
// 失败约定：预期内的拒绝/失败一律“返回” {ok:false, code, message}，不抛异常；只有调用方上下文本身非法
// （缺 readScheduleState/readTaskState、actor 非非空字符串、nowMs 非法/极端）才抛 TypeError（编程错误，不是模型可触发的路径）。
//
// 导出：
//   TURN_READ_TOOL_NAME / TURN_TASK_READ_TOOL_NAME / TURN_READ_TOOLS / TURN_TOOL_ERROR_CODES
//   TURN_EVENT_FIELDS / TURN_TASK_FIELDS
//   TURN_READ_DEFAULT_LIMIT / TURN_READ_MAX_LIMIT / TURN_READ_QUERY_MAX_LENGTH / TURN_READ_ARGS_MAX_LENGTH
//   isTurnReadToolName(name)
//   parseTurnReadToolArgs(rawArgs)  —— 纯校验，不读；成功 {ok:true, query, limit, args}，失败 {ok:false, code, message}
//   executeReadOnlyTurnTool(name, rawArgs, { readScheduleState, readTaskState, actor, nowMs })

export const TURN_READ_TOOL_NAME = 'get_calendar_state';
export const TURN_TASK_READ_TOOL_NAME = 'get_task_state';

export const TURN_READ_DEFAULT_LIMIT = 20;
export const TURN_READ_MAX_LIMIT = 50;
export const TURN_READ_QUERY_MAX_LENGTH = 80;
// 合法参数 JSON 最长约百余字符（query<=80 等）；给原始 arguments 字符串一个宽松上限，防止超长垃圾输入。
export const TURN_READ_ARGS_MAX_LENGTH = 2048;

// nowMs 安全范围：JS Date 最大时间值 ±8.64e15 ms；上海墙钟 = UTC+8 位移，正极值须给位移留出余量。
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const MAX_DATE_MS = 8.64e15;

// 失败码（tools 层负责的三个；loop 层另有模型/必须读取/轮数失败码，见 loop.js 的 TURN_ERROR_CODES）。
export const TURN_TOOL_ERROR_CODES = Object.freeze({
  TURN_TOOL_NOT_ALLOWED: 'TURN_TOOL_NOT_ALLOWED',
  TURN_TOOL_ARGS_INVALID: 'TURN_TOOL_ARGS_INVALID',
  TURN_READ_FAILED: 'TURN_READ_FAILED',
});

// 事件只投影这些安全字段（与 readModels/turnState.js 的只读快照字段一致）；其余字段一律不外传。
export const TURN_EVENT_FIELDS = Object.freeze([
  'id',
  'title',
  'start',
  'end',
  'allDay',
  'timeZone',
  'repeat',
  'reminders',
  'version',
  'updatedAt',
]);

// 任务只投影这些安全字段（与 turnEngine/taskState.js 的只读任务快照字段一致）；其余字段一律不外传。
export const TURN_TASK_FIELDS = Object.freeze([
  'id',
  'title',
  'status',
  'disposition',
  'dueAt',
  'completedAt',
  'updatedAt',
  'createdAt',
  'projectId',
  'version',
]);

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Reflect.ownKeys(value)) deepFreeze(value[key]);
  }
  return value;
}

// OpenAI 风格 function-calling tools 定义（深度冻结，loop 原样传给 callModel）。
// 这是 allowlist 的唯一来源：只有两个只读工具（日程 get_calendar_state、任务 get_task_state），没有写工具。
export const TURN_READ_TOOLS = deepFreeze([
  {
    type: 'function',
    function: {
      name: TURN_READ_TOOL_NAME,
      description:
        '只读获取当前账号的最新日程状态（不做任何创建/修改/删除/设提醒等写操作）。' +
        '对日程/会议/日历安排使用本工具；任务/待办请用 get_task_state。' +
        '可按事件标题子串 query 过滤，并用 limit 限制返回条数；结果包含 events、returned、hasMore、readAt、timeZone。' +
        'hasMore 为 true 表示结果可能不完整。',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: '可选：按事件标题子串过滤（不区分大小写），最长 80 个字符。',
            maxLength: TURN_READ_QUERY_MAX_LENGTH,
          },
          limit: {
            type: 'integer',
            description: '可选：返回事件条数上限，1–50 的整数，默认 20。',
            minimum: 1,
            maximum: TURN_READ_MAX_LIMIT,
            default: TURN_READ_DEFAULT_LIMIT,
          },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: TURN_TASK_READ_TOOL_NAME,
      description:
        '只读获取当前账号的最新任务/待办状态（不做任何创建/修改/删除/完成/取消等写操作）。' +
        '对任务、待办、事项使用本工具；日程/会议请用 get_calendar_state。' +
        '可按任务标题/名称子串 query 过滤，并用 limit 限制返回条数；结果包含 tasks、returned、hasMore、readAt、timeZone。' +
        'hasMore 为 true 表示结果可能不完整。',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: '可选：按任务标题/名称子串过滤（不区分大小写），最长 80 个字符。',
            maxLength: TURN_READ_QUERY_MAX_LENGTH,
          },
          limit: {
            type: 'integer',
            description: '可选：返回任务条数上限，1–50 的整数，默认 20。',
            minimum: 1,
            maximum: TURN_READ_MAX_LIMIT,
            default: TURN_READ_DEFAULT_LIMIT,
          },
        },
        additionalProperties: false,
      },
    },
  },
]);

function toolFailure(code, message) {
  return { ok: false, code, message };
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

// allowlist 判定唯一来源：只有完全等于 TURN_READ_TOOL_NAME 或 TURN_TASK_READ_TOOL_NAME 的字符串才算允许；
// 不做 trim/大小写/别名宽容。
export function isTurnReadToolName(name) {
  return typeof name === 'string' && (name === TURN_READ_TOOL_NAME || name === TURN_TASK_READ_TOOL_NAME);
}

// 纯参数校验（不触碰 readScheduleState/readTaskState）：
//   rawArgs 可以是模型给出的 JSON 字符串，或已解析的普通对象（便于直接单测/调用）；undefined 视为 {}。
//   字符串必须是合法 JSON 对象（空串/空白串/数组/null/标量/超长一律非法）；对象必须是普通对象。
//   仅允许自有键 query/limit（含 Symbol 或原型链外键一律非法）；返回的 args 是模型原参数的浅拷贝（仅白名单键）。
//   成功：{ ok:true, query: string|null（trim 后非空查询或 null）, limit: number（生效值，默认 20）, args: object }
export function parseTurnReadToolArgs(rawArgs) {
  const invalid = (message) => toolFailure(TURN_TOOL_ERROR_CODES.TURN_TOOL_ARGS_INVALID, message);
  let input = rawArgs;
  if (input === undefined) input = {};
  let parsed;
  if (typeof input === 'string') {
    if (input.length > TURN_READ_ARGS_MAX_LENGTH) return invalid('参数过长');
    try {
      parsed = JSON.parse(input);
    } catch {
      return invalid('参数不是合法 JSON');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return invalid('参数必须是 JSON 对象');
  } else if (input && typeof input === 'object' && !Array.isArray(input)) {
    const proto = Object.getPrototypeOf(input);
    if (proto !== Object.prototype && proto !== null) return invalid('参数必须是普通对象');
    parsed = input;
  } else {
    return invalid('参数必须是 JSON 对象');
  }

  for (const key of Reflect.ownKeys(parsed)) {
    if (key !== 'query' && key !== 'limit') return invalid('包含未知参数（仅允许 query、limit）');
  }

  let query = null;
  if (hasOwn(parsed, 'query')) {
    const rawQuery = parsed.query;
    if (typeof rawQuery !== 'string') return invalid('query 必须是字符串');
    if (rawQuery.length > TURN_READ_QUERY_MAX_LENGTH) {
      return invalid('query 最长 ' + TURN_READ_QUERY_MAX_LENGTH + ' 个字符');
    }
    const trimmed = rawQuery.trim();
    query = trimmed.length > 0 ? trimmed : null;
  }

  let limit = TURN_READ_DEFAULT_LIMIT;
  if (hasOwn(parsed, 'limit')) {
    const rawLimit = parsed.limit;
    if (typeof rawLimit !== 'number' || !Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > TURN_READ_MAX_LIMIT) {
      return invalid('limit 必须是 1..' + TURN_READ_MAX_LIMIT + ' 的整数');
    }
    limit = rawLimit;
  }

  const args = {};
  if (hasOwn(parsed, 'query')) args.query = parsed.query;
  if (hasOwn(parsed, 'limit')) args.limit = parsed.limit;
  return { ok: true, query, limit, args };
}

function safeEventView(event) {
  const view = {};
  for (const key of TURN_EVENT_FIELDS) {
    if (event[key] !== undefined) view[key] = event[key];
  }
  return view;
}

// 任务白名单投影：只复制 TURN_TASK_FIELDS 中的标量安全字段；description/result/checkpoint/owner 等大字段/内部字段
// 以及任何非标量值（对象/数组，防嵌套大对象或原对象引用泄漏）一律不进入输出。
function safeTaskView(task) {
  const view = {};
  for (const key of TURN_TASK_FIELDS) {
    const value = task[key];
    if (typeof value === 'string' || typeof value === 'boolean' || value === null) {
      view[key] = value;
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      view[key] = value;
    }
  }
  return view;
}

// 任务 query 匹配：标题键为 title；同时容忍仅带 name 的调用方快照。任一命中即可（大小写不敏感子串）。
function taskMatchesQuery(task, needle) {
  if (needle === null) return true;
  if (typeof task.title === 'string' && task.title.toLowerCase().includes(needle)) return true;
  if (typeof task.name === 'string' && task.name.toLowerCase().includes(needle)) return true;
  return false;
}

// readAt/timeZone 安全回退：快照缺失或为空串时按本次 nowMs/Asia/Shanghai 回退。
function readMeta(snapshot, nowMs) {
  const readAt =
    typeof snapshot.readAt === 'string' && snapshot.readAt.length > 0
      ? snapshot.readAt
      : new Date(nowMs).toISOString();
  const timeZone =
    typeof snapshot.timeZone === 'string' && snapshot.timeZone.length > 0 ? snapshot.timeZone : 'Asia/Shanghai';
  return { readAt, timeZone };
}

// 严格时间戳校验：有限 number、未超出 Date 范围、且 nowMs 与 nowMs+8h（上海墙钟）都可构造合法 Date。
function validTimestamp(nowMs) {
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) return false;
  if (nowMs < -MAX_DATE_MS || nowMs > MAX_DATE_MS - SHANGHAI_OFFSET_MS) return false;
  return !Number.isNaN(new Date(nowMs).getTime()) && !Number.isNaN(new Date(nowMs + SHANGHAI_OFFSET_MS).getTime());
}

// 执行允许的两个只读工具之一（或拒绝任何其他工具名）。
// 成功（日程）：{ ok:true, events:[白名单事件], returned, hasMore, readAt, timeZone }；
// 成功（任务）：{ ok:true, tasks:[白名单任务], returned, hasMore, readAt, timeZone }；
// 预期内失败：{ ok:false, code:'TURN_TOOL_NOT_ALLOWED'|'TURN_TOOL_ARGS_INVALID'|'TURN_READ_FAILED', message }。
// 仅当注入上下文非法时抛 TypeError；不读写任何文件/数据库/网络，不缓存，不修改任一读取依赖的返回值。
export async function executeReadOnlyTurnTool(name, rawArgs, context = {}) {
  const { readScheduleState, readTaskState, actor, nowMs = Date.now() } = context || {};
  if (typeof readScheduleState !== 'function') throw new TypeError('executeReadOnlyTurnTool 需要注入 readScheduleState 函数');
  if (typeof readTaskState !== 'function') throw new TypeError('executeReadOnlyTurnTool 需要注入 readTaskState 函数');
  if (typeof actor !== 'string' || actor.trim() === '') {
    throw new TypeError('executeReadOnlyTurnTool 需要非空字符串 actor');
  }
  if (!validTimestamp(nowMs)) throw new TypeError('executeReadOnlyTurnTool 需要有限且可安全生成上海墙钟的时间戳 nowMs');

  // allowlist 先于一切：未知/写工具不解析参数、不读取、不执行。
  if (!isTurnReadToolName(name)) {
    return toolFailure(
      TURN_TOOL_ERROR_CODES.TURN_TOOL_NOT_ALLOWED,
      '只读验证模式不允许调用该工具；仅允许 ' + TURN_READ_TOOL_NAME + '、' + TURN_TASK_READ_TOOL_NAME + '，未执行任何操作。',
    );
  }

  const parsed = parseTurnReadToolArgs(rawArgs);
  if (!parsed.ok) return parsed;
  const needle = parsed.query === null ? null : parsed.query.toLowerCase();

  // 任务读取分支：固定向 readTaskState 要上限 50 条（query 过滤与最终 limit 截断在本层完成）。
  if (name === TURN_TASK_READ_TOOL_NAME) {
    let snapshot;
    try {
      snapshot = await readTaskState(actor, { nowMs, limit: TURN_READ_MAX_LIMIT });
    } catch {
      return toolFailure(TURN_TOOL_ERROR_CODES.TURN_READ_FAILED, '读取当前任务状态失败。');
    }
    if (!snapshot || typeof snapshot !== 'object' || snapshot.ok !== true || !Array.isArray(snapshot.tasks)) {
      return toolFailure(TURN_TOOL_ERROR_CODES.TURN_READ_FAILED, '读取当前任务状态失败。');
    }

    const matched = [];
    for (const task of snapshot.tasks) {
      if (!task || typeof task !== 'object') continue;
      if (!taskMatchesQuery(task, needle)) continue;
      matched.push(task);
    }

    // 结果是否可能不完整：命中数被 limit 截断，或上游读取本身被截断（前 50 条之外可能还有数据）。
    const hasMore = matched.length > parsed.limit || snapshot.hasMore === true;
    const tasks = matched.slice(0, parsed.limit).map(safeTaskView);
    const { readAt, timeZone } = readMeta(snapshot, nowMs);
    return { ok: true, tasks, returned: tasks.length, hasMore, readAt, timeZone };
  }

  // 每次执行都新鲜读取：固定向读依赖要上限 50 条（query 过滤与最终 limit 截断在本层完成）。
  let snapshot;
  try {
    snapshot = await readScheduleState(actor, { nowMs, limit: TURN_READ_MAX_LIMIT });
  } catch {
    return toolFailure(TURN_TOOL_ERROR_CODES.TURN_READ_FAILED, '读取当前日程状态失败。');
  }
  if (!snapshot || typeof snapshot !== 'object' || snapshot.ok !== true || !Array.isArray(snapshot.events)) {
    return toolFailure(TURN_TOOL_ERROR_CODES.TURN_READ_FAILED, '读取当前日程状态失败。');
  }

  const rawEvents = snapshot.events;
  const matched = [];
  for (const event of rawEvents) {
    if (!event || typeof event !== 'object') continue;
    if (needle !== null) {
      if (typeof event.title !== 'string' || !event.title.toLowerCase().includes(needle)) continue;
    }
    matched.push(event);
  }

  // 结果是否可能不完整：命中数被 limit 截断，或上游读取本身被截断（前 50 条之外可能还有数据）。
  const hasMore = matched.length > parsed.limit || snapshot.hasMore === true;
  const events = matched.slice(0, parsed.limit).map(safeEventView);
  const { readAt, timeZone } = readMeta(snapshot, nowMs);

  return { ok: true, events, returned: events.length, hasMore, readAt, timeZone };
}
