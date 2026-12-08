// TCK 信息源：calendar —— 日历条目（calendarStore 只读投影）【L4 采集刀 · ⑦ 今天卡片补信息源】。
// 默认关：TCK_SOURCE_CALENDAR=1 才进采集（注册表 sourcesFor 过滤 + enabled 同口径双保险）；
// 关 = 不读（记 skipped 运行），与既有 3 源口径逐字一致。
// 读失败抛错：注册表统一捕获 → 记 sourceRuns（ok:false），不拖垮整体采集。
// 数据来源：server/tomorrow/calendarStore.js（listChecked 读口，损坏 fail-closed 不静默空）。
import { createCalendarStore, calendarStorePath } from '../../tomorrow/calendarStore.js';
import { sourceFlag } from './contract.mjs';

export const CALENDAR_SOURCE = 'calendar';
export const CALENDAR_FLAG = sourceFlag(CALENDAR_SOURCE);
export const FACT_TEXT_MAX = 2000;

function textOf(entry) {
  const title = String(entry.title ?? '').trim();
  const time = entry.allDay === true
    ? '全天 ' + (entry.startAt ?? '')
    : (entry.startAt ?? '') + (entry.endAt ? ' – ' + entry.endAt : '');
  return [title, time].filter((part) => part && part.trim()).join('：').slice(0, FACT_TEXT_MAX);
}

function occurredAtOf(entry, now) {
  if (typeof entry.startAt === 'string' && Number.isFinite(Date.parse(entry.startAt))) return entry.startAt;
  return now instanceof Date ? now.toISOString() : new Date().toISOString();
}

export default {
  name: CALENDAR_SOURCE,
  enabled: (env = process.env) => env[CALENDAR_FLAG] === '1',
  async collect({ actor, now = new Date(), limit = 50, env = process.env, stores } = {}) {
    const target = Number.isSafeInteger(limit) && limit > 0 ? limit : 50;
    const store = stores?.calendarStore ?? createCalendarStore({ filePath: calendarStorePath(env) });
    const read = store.listChecked({ actor });
    if (!read || read.ok !== true || !Array.isArray(read.entries)) throw new Error('日历存储不可读');
    return read.entries
      .slice()
      .sort((a, b) => Date.parse(b.startAt ?? 0) - Date.parse(a.startAt ?? 0))
      .slice(0, target)
      .map((entry) => ({
        id: 'cal:' + entry.id,
        source: CALENDAR_SOURCE,
        kind: 'event',
        text: textOf(entry),
        occurredAt: occurredAtOf(entry, now),
        ref: { calendarEntryId: entry.id },
        meta: {
          allDay: entry.allDay === true,
          ...(entry.endAt ? { endAt: entry.endAt } : {}),
          // 区分外部同步/推断产物与手工条目（与 calendarStore provenance 同口径）。
          inferred: entry.inferred === true,
        },
      }));
  },
};
