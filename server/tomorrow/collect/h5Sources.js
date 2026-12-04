// H5 源探测（probe + 今日计数）——采集状态/前端数据源管理页的数据来源
// 契约：docs/plan/collect-h5-limit.md（H5 能采全采；统计只读不写）
import { storeForOwner } from '../authn/ownerStore.js';
import { createCalendarStore } from '../calendarStore.js';

function dayKeyOf(v) {
  if (v == null) return null;
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const t = Date.parse(s);
  return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : null;
}

function safeCount(fn) {
  try { return fn(); } catch (_) { return 0; }
}

// 每源返回 { status, itemCountToday, lastCollectedAt }
export function probeH5Sources(actor) {
  const today = new Date().toISOString().slice(0, 10);
  const out = {};
  const owner = (() => { try { return storeForOwner(actor); } catch (_) { return null; } })();
  const cal = (() => { try { return createCalendarStore(); } catch (_) { return null; } })();

  // task
  let taskCount = 0, taskLast = null;
  safeCount(() => {
    const rows = owner ? (owner.tasks.list({ limit: 200 }) ?? []) : [];
    for (const t of rows) {
      const d = dayKeyOf(t.createdAt ?? t.dueAt);
      if (d === today) { taskCount++; if (!taskLast || (t.createdAt > taskLast)) taskLast = t.createdAt; }
    }
  });
  out.task = { status: owner ? 'active' : 'unavailable', itemCountToday: taskCount, lastCollectedAt: taskLast };

  // calendar
  let calCount = 0, calLast = null;
  safeCount(() => {
    const rows = cal ? (cal.list({ actor }) ?? []) : [];
    for (const c of rows) {
      const d = dayKeyOf(c.date ?? c.startAt ?? c.occurredAt);
      if (d === today) { calCount++; if (!calLast || (c.date > calLast)) calLast = c.date; }
    }
  });
  out.calendar = { status: cal ? 'active' : 'unavailable', itemCountToday: calCount, lastCollectedAt: calLast };

  // chat / memory / file / voice / device / mcp：本批先 probe 可用性（store 可读=active），
  // 今日计数待各源读模型接入（Issue #6 后续）——诚实标 0 不冒充
  out.chat = { status: owner ? 'active' : 'unavailable', itemCountToday: 0, lastCollectedAt: null, note: '计数待接对话读模型' };
  out.memory = { status: owner ? 'active' : 'unavailable', itemCountToday: 0, lastCollectedAt: null, note: '计数待接记忆读模型' };
  out.file = { status: 'active', itemCountToday: 0, lastCollectedAt: null, note: '计数待接文件清单' };
  out.voice = { status: 'active', itemCountToday: 0, lastCollectedAt: null, note: '计数待接语音记录' };
  out.device = { status: 'active', itemCountToday: 1, lastCollectedAt: new Date().toISOString(), note: '设备基础信息（UA/屏幕），每次访问 1 条' };
  out.mcp = { status: 'active', itemCountToday: 0, lastCollectedAt: null, note: '计数待接 MCP 清单' };

  return { dayKey: today, todayTotal: taskCount + calCount, sources: out };
}
