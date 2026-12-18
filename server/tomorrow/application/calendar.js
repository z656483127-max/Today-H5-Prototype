import { readCalendar, derivationSources, sourceForEntry, saveEntry, calendarEntries } from '../../store/calendarEntries.js';
import { recordCalendarSaved } from '../../store/eventCommands.js';
import { errorBody } from '../errorEnvelope.js';

export function listCalendar(actor, options) {
  // task-125：readCalendar 已统一读 SQLite 正式日程 + 旧 calendar.json 兼容条目；options.now 便于调用方对齐业务时钟。
  return { object: 'calendar', ...readCalendar(actor, options) };
}

function failure(status, code, message) {
  return { status, body: errorBody('demo.' + code, message) };
}

// P1-04：日历证据写失败显式上报（原 try/catch 静默吞，客户端无法感知）。
// 日历条目本身已由 saveEntry 落库；此处仅证据事件。写失败（返回 ok:false 或抛异常）
// 一律显式返回失败（503 + event_write_failed），绝不吞掉。
function recordEvidence(actor, entry) {
  try {
    const written = recordCalendarSaved({ actor, entry });
    if (!written || written.ok === false) {
      return { ok: false, status: 503, code: 'event_write_failed',
        message: '日历条目已保存，但事件写入失败，请重试' };
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, status: 503, code: 'event_write_failed',
      message: '日历条目已保存，但事件写入失败：' + String((error && error.message) || error) };
  }
}

export function scheduleEntry(actor, body) {
  const inferred = body.action === 'derive';
  let input = body;
  if (inferred) {
    // Only the server can supply the contents and provenance of an inferred entry.
    if (typeof body.eventId !== 'string' || !body.eventId.trim()
      || ['title', 'when', 'startAt', 'endAt', 'allDay', 'inferred', 'derivedFrom', 'eventIds'].some(key => key in body)
      || (body.requestId !== undefined && (typeof body.requestId !== 'string' || !body.requestId.trim()))) {
      return failure(400, 'invalid_input', '推导入口仅接受单个 eventId 和可选 requestId');
    }
    const source = sourceForEntry(actor, body.eventId);
    if (!source.ok) return failure(source.status, source.code, source.message);
    input = { ...source.entry, requestId: body.requestId ?? source.entry.id };
  } else if (body.action !== undefined || (body.inferred !== undefined && body.inferred !== false)) {
    return failure(400, 'invalid_input', '手工日历入口不接受推断标记；推断条目须由事件来源生成');
  }
  const result = saveEntry(actor, input, inferred);
  if (!result.ok) {
    const status = result.code === 'storage_error' ? 503 : result.code === 'conflict' ? 409 : 400;
    return failure(status, result.code, result.message);
  }
  if (!inferred && result.entry && result.created !== false) {
    // A new manual entry is evidence. An inferred or replayed entry already has a source.
    const evidence = recordEvidence(actor, result.entry);
    if (!evidence.ok) {
      return { status: evidence.status,
        body: { ok: false, object: 'error', code: 'demo.' + evidence.code, message: evidence.message } };
    }
  }
  return { status: 200, body: { object: 'calendar-entry', entry: result.entry, created: result.created !== false,
    ...(inferred ? { note: '根据事件时间推断，待确认' } : {}), relation: result.relation } };
}

export function removeEntry(actor, id) {
  const result = calendarEntries.remove({ actor, id });
  if (!result.ok) return failure(400, 'invalid_input', result.message);
  return { status: 200, body: { object: 'calendar-delete', removed: result.removed, id } };
}

export function listDerivationSources(actor) {
  const result = derivationSources(actor);
  return result.ok ? result : Response.json(result, { status: 503 });
}
