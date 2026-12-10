// 本地日历样例连接器（G2 · 能力层 · 2026-12-11）【L3 适配层】
//
// 「先只接 0 家外部」：这家连接器不联网，读写的是 Today 自己的日历（server/tomorrow/calendarStore.js），
// 用来把 登记 → 连接 → 调用 → 撤销 → 调用被拒 的全链路跑通。
// 动作契约（risk / idempotent / schema）在 ../connector/contract.js 声明，这里只放执行器。
import { createCalendarStore, calendarStorePath } from '../../calendarStore.js';

const LIMIT_DEFAULT = 20;
const LIMIT_MAX = 100;

function fail(code, message) {
  return { ok: false, code, message };
}

function mapStoreError(code, message) {
  if (code === 'invalid_input') return fail('connector.invalid_args', message || '参数不合法');
  if (code === 'conflict') return fail('connector.conflict', message || '重复的请求');
  return fail('connector.storage_error', message || '日历存储暂时不可用');
}

function storeOf(env) {
  return createCalendarStore({ filePath: calendarStorePath(env) });
}

function listAction({ actor, args, env }) {
  const rawLimit = args && args.limit;
  let limit = LIMIT_DEFAULT;
  if (rawLimit !== undefined && rawLimit !== null) {
    if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > LIMIT_MAX) return fail('connector.invalid_args', 'limit 需要 1–' + LIMIT_MAX + ' 的整数');
    limit = rawLimit;
  }
  const read = storeOf(env).listChecked({ actor });
  if (!read.ok) return fail('connector.storage_error', read.error || '日历存储读取失败');
  const items = read.entries
    .slice()
    .sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt))
    .slice(0, limit)
    .map((entry) => ({
      id: entry.id,
      title: entry.title,
      startAt: entry.startAt,
      endAt: entry.endAt || null,
      allDay: entry.allDay === true,
    }));
  return { ok: true, items, count: items.length };
}

function addAction({ actor, args, env }) {
  const input = args || {};
  const result = storeOf(env).create({
    actor,
    title: input.title,
    startAt: input.startAt,
    endAt: input.endAt === undefined ? null : input.endAt,
    allDay: input.allDay === true,
  });
  if (!result.ok) return mapStoreError(result.code, result.message);
  const entry = result.entry;
  return {
    ok: true,
    created: result.created !== false,
    entry: { id: entry.id, title: entry.title, startAt: entry.startAt, endAt: entry.endAt || null, allDay: entry.allDay === true },
  };
}

const EXECUTORS = Object.freeze({
  'local_calendar.list': listAction,
  'local_calendar.add': addAction,
});

export function localCalendarExecutorFor(actionName) {
  return EXECUTORS[actionName] || null;
}

/** 执行一个本地日历动作；未实现的 executor 显式 unwired（不静默空成功）。 */
export function executeLocalCalendarAction(actionName, context = {}) {
  const run = localCalendarExecutorFor(actionName);
  if (!run) return fail('connector.unwired', '连接器动作没有接入执行器：' + actionName);
  try {
    return run(context);
  } catch (error) {
    return fail('connector.exec_error', String((error && error.message) || error));
  }
}
