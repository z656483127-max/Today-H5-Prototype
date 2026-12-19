// 工作域动作应用服务（2026-12-14 工作闭环，L4）：
//   ① Event/Reminder：用户说「我明天9点上课 / 明天8点半提醒我上课」→ 确定性落库（createEventFor，同 /api/tomorrow/events 服务），
//      幂等（同 owner + title + start 已存在 → 返回既有，不重复建），失败如实返回 code；回执文案与落库一致。
//   ② Routine：用户说「以后每天9点提醒我上课」→ 确定性落库（createRoutine，同 /api/tomorrow/routines 服务），幂等（title+schedule）。
//   ③ 显式禁忌：用户说「别再提年会的事了」→ 自动生效：写一条记忆 taboo（chat 写权限允许）+ 屏蔽规则（同 /api/tomorrow/taboos 服务）+ 深档事件；
//      幂等（已有同主题 active 规则/已存在 taboo 事实不重复写）；不堆待确认队列（chat/admission 显式禁忌轮跳过候选抽取）。
// 这里只编排既有领域服务，不新建平行存储；时间解析纯函数在 workTime.js（shared-contract）。
import { createEventFor, listEventsFor, getEventFor, updateEventFor } from './scheduleEvents.js';
import { createRoutine, listRoutines } from '../routines/service.js';
import { REMINDER_MAX_COUNT } from '../calendar/reminders.js';
import { errorBody } from '../errorEnvelope.js';
import { parseWorkTime, humanWhen, parseFollowupReply, defaultLeadMinutes, parsePastStatement } from '../workTime.js';
import { getPendingFollowup, savePendingFollowup, clearPendingFollowup } from '../workFollowupStore.js';
import { explicitTabooIntent, workArtifactSpec } from '../intentRouter.js';
import { createSuppressionStore, recordTabooMoved } from './taboosAdmin.js';
import { createMemoryStore } from '../memory.js';
import { listProjects } from '../projects/projectStore.js';
import { generateWorkArtifact } from '../generate/workPipeline.js';

const pad2 = (n) => String(n).padStart(2, '0');
const ISO_LOCAL = { tz: 'Asia/Shanghai' };

export function relativeDayWord(startIso, nowMs = Date.now()) {
  const t = Date.parse(startIso);
  if (!Number.isFinite(t)) return '';
  const today = new Date(nowMs + 8 * 3600e3);
  const day = new Date(t + 8 * 3600e3);
  const d0 = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const d1 = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate());
  const diff = Math.round((d1 - d0) / 864e5);
  if (diff === 0) return '今天';
  if (diff === 1) return '明天';
  if (diff === 2) return '后天';
  if (diff === 3) return '大后天';
  return '';
}

export function clockText(iso) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms + 8 * 3600e3);
  const sec = d.getUTCSeconds();
  return d.getUTCHours() + ':' + pad2(d.getUTCMinutes()) + (sec ? ':' + pad2(sec) : '');
}

export function scheduleText(schedule) {
  if (!schedule || typeof schedule !== 'object') return '';
  const at = String(schedule.at || '');
  if (schedule.type === 'daily') return '每天 ' + at;
  if (schedule.type === 'weekly') {
    const days = Array.isArray(schedule.days) ? schedule.days : [];
    if (days.length === 7) return '每天 ' + at;
    return '每周' + days.map((d) => '日一二三四五六'[d]).join('、') + ' ' + at;
  }
  if (schedule.type === 'monthly') return '每月 ' + schedule.day + ' 号 ' + at;
  if (schedule.type === 'once') return schedule.date + ' ' + at;
  return at;
}

function eventReceipt(event, { reminders = [], allDay = false, hasReminderWord = false } = {}) {
  const when = humanWhen(event.start, { allDay });
  const dayWord = relativeDayWord(event.start);
  const label = event.title || '日程';
  // 第二轮：区间（9点到10点）回执带 end，不再静默丢结束时间
  let whenText = when;
  if (event.end) {
    try {
      const end = new Date(new Date(event.end).getTime() + 8 * 3600e3);
      const sec = end.getUTCSeconds();
      const t = end.getUTCHours() + ':' + pad2(end.getUTCMinutes()) + (sec ? ':' + pad2(sec) : '');
      whenText = when + '–' + t;
    } catch { /* keep when */ }
  }
  if (hasReminderWord || (Array.isArray(reminders) && reminders.length)) {
    const c = clockText(event.start);
    const rel = dayWord ? dayWord + ' ' + c + (event.end ? '–' + whenText.split('–')[1] : '') : whenText;
    const leadMins = Array.isArray(reminders) && reminders.length
      ? (typeof reminders[0] === 'number' ? reminders[0] : Number((reminders[0] && reminders[0].minutesBefore) || 0)) : 0;
    const lead = leadMins > 0 ? '（提前 ' + leadMins + ' 分钟）' : '';
    return '已设提醒：' + rel + ' ' + label + '。' + (dayWord && !allDay ? '（' + when + '）' : '') + lead;
  }
  return '已记到日程：' + whenText + ' ' + label + '。要提前提醒吗？';
}

// Phase 1.5B：规则链的日程写入口全部走 expectedVersion CAS。
// 版本缺失/非法 → 不写、如实失败；409（被别处改过）→ 明确提示刷新，绝不覆盖别人结果，也不谎称成功。
const VERSION_CONFLICT_TEXT = '日程已被别处修改，请刷新后再试';

function eventVersionOf(event) {
  const version = event && event.version;
  return Number.isSafeInteger(version) && version >= 1 ? version : null;
}

function eventPatchFailed(patched, { duplicate = false } = {}) {
  const status = patched && typeof patched.status === 'number' ? patched.status : 0;
  const body = (patched && patched.body) || {};
  if (status === 409) {
    return {
      ok: false, ...(duplicate ? { duplicate: true } : {}),
      code: 'event.version_conflict', status: 409,
      ...(Number.isSafeInteger(body.currentVersion) ? { currentVersion: body.currentVersion } : {}),
      message: VERSION_CONFLICT_TEXT,
    };
  }
  return {
    ok: false, ...(duplicate ? { duplicate: true } : {}),
    code: 'event.update_failed', status,
    message: body.message || '日程没改成，稍后再试。',
  };
}

// ① Event（含一次性提醒）：parse → 幂等查重 → createEventFor → 回执 + SSE 事件
export function performEvent({ actor, text, nowMs = Date.now(), conversationId = null, turnId = null } = {}) {
  const parsed = parseWorkTime(text, { nowMs });
  if (!parsed || !parsed.ok) {
    return {
      ok: false, code: 'event.invalid_time',
      message: parsed && parsed.reason === 'no_date' ? '没听出是哪天——说个具体时间（如“明天9点”“下周三下午3点”）我再记。'
        : '时间没说得够清楚——说个具体时间（如“明天9点”“下周三下午3点”）我再记。',
    };
  }
  if (parsed.kind !== 'event') return { ok: false, code: 'event.invalid_time', message: '这不是一次性日程。' };
  const { title, start, end, allDay, reminders, hasReminderWord } = parsed;
  const startMs = Date.parse(start);
  // 幂等：同 owner + 同 title + 同 start 不重复建
  try {
    const listed = listEventsFor(actor, { limit: 200 });
    const items = (listed && listed.body && Array.isArray(listed.body.items)) ? listed.body.items : [];
    const existing = items.find((e) => e && e.title === title && Date.parse(e.start) === startMs);
    if (existing) {
      // 第二轮：同 title+start 已存在 → 不新建，但把新说出来的信息补齐（区间 end / 提醒 reminders），不静默丢
      // Phase 1.5B（复审 B2）：需要改的 end / reminders 合并成「一个 patch」单次 updateEventFor 原子提交（expectedVersion=existing.version）。
      //   校验失败（如合并后 reminders 超过上限 / end<start）→ 一次都不写（不会出现 end 已落、reminders 失败的部分写）；
      //   成功用返回的 event（含新 version）构造 reminder.created / fireAt / 回执。只改一种字段也照常单次提交。
      const patch = {};
      const wantEnd = end ? Date.parse(end) : null;
      const curEnd = existing.end ? Date.parse(existing.end) : null;
      if (wantEnd && wantEnd !== curEnd) patch.end = end;
      const cur = Array.isArray(existing.reminders) ? existing.reminders.map((x) => (typeof x === 'number' ? x : Number(x && x.minutesBefore))) : [];
      let next = cur;
      if (reminders.length) {
        const want = reminders.map((x) => (typeof x === 'number' ? x : Number(x && x.minutesBefore)));
        next = [...new Set([...cur, ...want])].sort((a, b) => a - b);
        if (next.length > REMINDER_MAX_COUNT) {
          return {
            ok: false, duplicate: true, code: 'event.reminder_limit', status: 400,
            message: '一条日程最多设 ' + REMINDER_MAX_COUNT + ' 条提醒，这条已有 ' + cur.length + ' 条；这次没加，日程其它内容也没改，请先到日程里删掉一条再试。',
          };
        }
        if (JSON.stringify(next) !== JSON.stringify(cur)) patch.reminders = next;
      }
      let ev2 = existing;
      const dupeEvents = [];
      if (Object.keys(patch).length) {
        const baseVersion = eventVersionOf(ev2);
        if (baseVersion === null) return { ok: false, duplicate: true, code: 'event.version_unavailable', message: '这条日程缺少版本信息，请刷新后再试。' };
        const patched = updateEventFor(actor, existing.id, { ...patch, expectedVersion: baseVersion });
        if (!patched || patched.status !== 200 || !patched.body || !patched.body.event) return eventPatchFailed(patched, { duplicate: true });
        ev2 = patched.body.event;
        if (patch.reminders) {
          for (const m of next) {
            if (cur.includes(m)) continue;
            const fireMs = Date.parse(ev2.start) - m * 60000;
            dupeEvents.push({ event: 'reminder.created', data: { object: 'reminder', eventId: ev2.id, title: ev2.title, minutesBefore: m, fireAt: new Date(fireMs).toISOString(), version: ev2.version } });
          }
        }
      }
      const rec = eventReceipt(ev2, { reminders: ev2.reminders || [], allDay: ev2.allDay === true, hasReminderWord });
      // 追问 pending：同前（无提醒→ask；已有提醒→adjust），让「要提前提醒吗」/「提前15分钟」还接得上
      if (conversationId && Date.parse(ev2.start) > nowMs + 30000 && (!existing.reminders || !existing.reminders.length || reminders.length)) {
        try { savePendingFollowup({ actor, conversationId, eventId: ev2.id, title: ev2.title, start: ev2.start, nowMs, turnId, mode: (Array.isArray(ev2.reminders) && ev2.reminders.length) ? 'adjust' : 'ask' }); } catch { /* ignore */ }
      }
      return { ok: true, duplicate: true, event: ev2, events: dupeEvents, receiptText: rec };
    }
  } catch { /* 查重失败不阻断：下面仍会创建 */ }
  const created = createEventFor(actor, { title, start, ...(end ? { end } : {}), allDay, location: null, repeat: null, reminders,
    sourceKind: 'chat', sourceBasis: 'chat_event',
    ...(conversationId ? { sourceConversationId: conversationId } : {}),
    ...(turnId ? { sourceTurnId: turnId } : {}) });
  if (!created || created.status >= 400) {
    const body = (created && created.body) || {};
    return { ok: false, code: body.code || 'event.create_failed', message: body.message || '日程没记上，稍后再试', status: created && created.status };
  }
  const event = created.body.event;
  const events = [{ event: 'event.created', data: { object: 'event', event } }];
  const rems = Array.isArray(event.reminders) ? event.reminders : [];
  // P0-1 追问闭环：尚未开始的 Event → 会话级 pending（TTL 10 分钟）。
  //   无提醒 → mode:'ask'（回执已问「要提前提醒吗？」，要/提前X/不用都接管）；
  //   已有提醒 → mode:'adjust'（只接管「提前X/8点半提醒我」这类调整，不劫持「要/好的」等其它话）。
  if (conversationId && Date.parse(event.start) > nowMs + 30000) {
    try { savePendingFollowup({ actor, conversationId, eventId: event.id, title: event.title, start: event.start, nowMs, turnId, mode: rems.length ? 'adjust' : 'ask' }); } catch { /* 状态失败不阻断落库 */ }
  }
  for (const r of rems) {
    const rMin = typeof r === 'number' ? r : Number((r && r.minutesBefore) || 0);
    const fireAtMs = Date.parse(event.start) - rMin * 60000;
    events.push({
      event: 'reminder.created',
      data: { object: 'reminder', eventId: event.id, title: event.title, minutesBefore: rMin, fireAt: new Date(fireAtMs).toISOString() },
    });
  }
  const defaultNote = parsed.defaultClock ? '没说几点，先按早上 9 点提醒；要换时间直接说「改到X点」。' : '';
  return { ok: true, duplicate: false, event, events, receiptText: eventReceipt(event, { reminders: rems, allDay: event.allDay === true, hasReminderWord }) + defaultNote };
}

// ② Routine：parse → 幂等查重 → createRoutine（action=message 提醒）→ 回执 + SSE 事件
export function performRoutine({ actor, text, nowMs = Date.now(), source = null } = {}) {
  const parsed = parseWorkTime(text, { nowMs });
  if (parsed && !parsed.ok && parsed.reason === 'unsupported_recurrence') {
    return {
      ok: false, code: 'routine.unsupported', unsupported: true, label: parsed.label || '',
      message: '「' + String(parsed.label || '这个周期') + '」这种间隔的定时任务暂不支持，先没建（不会当成普通日程）。可以换成「每天9点」「每周一9点」这种说法；要提醒的事也可以直接说「明天9点提醒我…」记成一条日程。',
    };
  }
  if (!parsed || !parsed.ok || parsed.kind !== 'routine') {
    return { ok: false, code: 'routine.invalid_schedule', message: '这个定时安排没听清——试试“每天9点提醒我上课”“每周一9点提醒我开会”。' };
  }
  const { title, repeat } = parsed;
  const schedule = repeat;
  // 幂等：同 owner + 同 title + 同 schedule
  try {
    const listed = listRoutines(actor);
    const items = (listed && listed.body && Array.isArray(listed.body.items)) ? listed.body.items : [];
    const existing = items.find((r) => r && r.title === title && JSON.stringify(r.schedule) === JSON.stringify(schedule));
    if (existing) {
      return { ok: true, duplicate: true, routine: existing, events: [], receiptText: '已建定时任务：' + scheduleText(existing.schedule) + ' ' + existing.title + '提醒（重复设置不会多建一条）。' };
    }
  } catch { /* 查重失败继续尝试创建 */ }
  const routineSource = source && typeof source === 'object' && !Array.isArray(source) ? source : null;
  const created = createRoutine(actor, { title, schedule, action: { type: 'message', text: title + '提醒' }, enabled: true }, routineSource ? { source: routineSource } : {});
  if (!created || created.status >= 400) {
    const body = (created && created.body) || {};
    return { ok: false, code: body.code || 'routine.create_failed', message: body.message || '定时任务没建成，稍后再试', status: created && created.status };
  }
  const routine = created.body.routine;
  return {
    ok: true, duplicate: false, routine,
    events: [{ event: 'routine.created', data: { object: 'routine', routine } }],
    receiptText: '已建定时任务：' + scheduleText(routine.schedule) + ' ' + routine.title + '提醒（在例程里能看到；要停/改时间跟我说）。',
  };
}

// 2026-12-19 收敛 T3：一句话里两个提醒（「明天下午3点提醒我开会，4点提醒我去接孩子」）此前合成一条「开会 去接孩子」15:00，16:00 那件丢了。
// 按「，；。」切成分句；每个分句都有提醒词和钟点时才拆。后面的分句没写日期/时段的，沿用第一句的（「4点」接「明天下午」）。
const DAY_WORD_RE = /(?:今天|明天|后天|大后天|今晚|明早|明晚|今早|(?:这|本|下下?)?(?:周|星期|礼拜)[一二三四五六日天]|\d{1,2}\s*月\s*\d{1,2}\s*[日号])/u;
const PERIOD_WORD_RE = /(?:早上|上午|中午|下午|傍晚|晚上|凌晨|夜里)/u;
const CLAUSE_CLOCK_RE = /\d{1,2}\s*(?:[点时:：])|[零一二两三四五六七八九十]{1,3}\s*[点时]/u;
export function splitReminderClauses(text) {
  const parts = String(text || '').split(/[，,；;。]/u).map((x) => x.trim()).filter(Boolean);
  if (parts.length < 2 || !parts.every((p) => /(?:提醒|叫|喊)我/u.test(p) && CLAUSE_CLOCK_RE.test(p))) return [];
  const day = (parts[0].match(DAY_WORD_RE) || [])[0] || '';
  const period = (parts[0].match(PERIOD_WORD_RE) || [])[0] || '';
  return parts.map((p, i) => {
    if (i === 0) return p;
    let out = p;
    if (period && !PERIOD_WORD_RE.test(out) && !/(?:今晚|明早|明晚|今早)/u.test(out)) out = period + out;
    if (day && !DAY_WORD_RE.test(out)) out = day + out;
    return out;
  });
}
function performEvents({ actor, clauses, nowMs, conversationId, turnId }) {
  const results = clauses.map((clause) => performEvent({ actor, text: clause, nowMs, conversationId, turnId }));
  const okOnes = results.filter((r) => r && r.ok);
  if (!okOnes.length) return results[0];
  const failed = results.filter((r) => !r || !r.ok);
  const receiptText = okOnes.map((r) => r.receiptText).join('\n') + (failed.length ? '\n另外有 ' + failed.length + ' 条没建成：' + failed.map((r) => (r && r.message) || '').join('；') : '');
  return { ok: true, duplicate: okOnes.every((r) => r.duplicate), event: okOnes[0].event, eventsCreated: okOnes.map((r) => r.event),
    events: okOnes.flatMap((r) => r.events || []), receiptText };
}

export function performWorkAction({ actor, kind, text, nowMs = Date.now(), conversationId = null, turnId = null, source = null } = {}) {
  if (kind === 'routine') return performRoutine({ actor, text, nowMs, ...(source ? { source } : {}) });
  if (kind === 'event') {
    const clauses = splitReminderClauses(text);
    if (clauses.length >= 2) return performEvents({ actor, clauses, nowMs, conversationId, turnId });
    return performEvent({ actor, text, nowMs, conversationId, turnId });
  }
  if (kind === 'past') return performPast({ actor, text, nowMs });
  return { ok: false, code: 'work.unknown_kind', message: '这类事我还不会直接办。' };
}

// 第二轮 P0-2：过去时陈述 → 不建日程/任务，确定性说明「已经过去」（带具体时间，不猜）
export function performPast({ text, nowMs = Date.now() } = {}) {
  const past = parsePastStatement(text, { nowMs });
  if (past) {
    return {
      ok: true, kind: 'past', past,
      receiptText: '这已经是过去的时间了（' + past.humanWhen + ' ' + (past.title || '这件事').replace(/\s+/g, ' ').trim() + '），就不新建日程/任务了。要记到别的日期直接说新的时间；想回忆那天的事可以问我。',
    };
  }
  return { ok: true, kind: 'past', receiptText: '这已经是过去的时间了，就不新建日程/任务了。要记到别的日期直接说新的时间。' };
}

// 第二轮 P0-1：追问回复执行（要 / 提前X / 8点半提醒我 / 不用）——只改上一条 Event 的 reminders，绝不新建第二个事件、不叠加提醒
export function applyFollowupReply({ actor, text = '', followup = null, eventId = null, conversationId = 'main', nowMs = Date.now() } = {}) {
  const pending = getPendingFollowup(actor, conversationId, nowMs);
  const targetId = eventId || (pending && pending.eventId) || null;
  if (!targetId) {
    return { ok: false, code: 'followup.none', message: '刚才那条日程的提醒确认已经过期了——要设提醒可以直接说「明天9点提醒我…」。' };
  }
  const got = getEventFor(actor, targetId);
  if (!got || got.status !== 200 || !got.body || !got.body.event) {
    clearPendingFollowup(actor, conversationId);
    return { ok: false, code: 'followup.event_missing', message: '上一条日程没找到（可能已删除）——要设提醒可以重新说一遍。' };
  }
  const ev = got.body.event;
  const startMs = Date.parse(ev.start);
  if (!Number.isFinite(startMs) || startMs <= nowMs) {
    clearPendingFollowup(actor, conversationId);
    return { ok: true, kind: 'followup', expired: true, events: [], receiptText: '这个日程（' + ev.title + '，' + humanWhen(ev.start, { allDay: ev.allDay === true }) + '）已经到点/过去了，就不再设提前提醒了。' };
  }
  let fu = followup;
  if (!fu || typeof fu !== 'object') fu = parseFollowupReply(text, { nowMs, eventStart: ev.start });
  if (!fu) return { ok: false, code: 'followup.unparsed', message: '要设提前提醒的话，回「要」「提前15分钟」或「不用」都行。' };
  if (fu.kind === 'decline') {
    clearPendingFollowup(actor, conversationId);
    const cur = Array.isArray(ev.reminders) ? ev.reminders : [];
    if (cur.length) {
      const m = typeof cur[0] === 'number' ? cur[0] : Number(cur[0] && cur[0].minutesBefore) || 0;
      return { ok: true, kind: 'followup', action: 'decline', events: [], event: ev, receiptText: '好，不调整提醒了（保持现在的提醒：' + (m > 0 ? '提前 ' + m + ' 分钟' : '准点') + '）。' };
    }
    return { ok: true, kind: 'followup', action: 'decline', events: [], event: ev, receiptText: '好，不设提醒。' };
  }
  if (fu.kind === 'invalid') {
    return { ok: false, code: 'followup.invalid', invalid: true, message: fu.message || '提前量没听清，说「提前15分钟」或「提前1小时」。' };
  }
  let minutesBefore = null;
  if (fu.kind === 'affirm') {
    minutesBefore = defaultLeadMinutes(ev.start, { nowMs });
    if (minutesBefore === null) {
      clearPendingFollowup(actor, conversationId);
      return { ok: true, kind: 'followup', expired: true, events: [], receiptText: '这个日程马上就要到点了，来不及再设提前提醒了；到点会提醒你。' };
    }
  } else if (fu.kind === 'lead') {
    minutesBefore = Number(fu.minutesBefore);
    if (!Number.isFinite(minutesBefore) || minutesBefore < 0 || minutesBefore > 7 * 24 * 60) {
      return { ok: false, code: 'followup.invalid', invalid: true, message: '提前量要小于 7 天，换个小点的（比如「提前15分钟」）。' };
    }
    const fireMs = startMs - minutesBefore * 60000;
    if (fireMs <= nowMs - 60000) {
      return { ok: false, code: 'followup.too_early', invalid: true, message: '提前 ' + minutesBefore + ' 分钟就早于现在了（现在是 ' + new Date(nowMs).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) + '），换个小一点的提前量吧。' };
    }
  } else {
    return { ok: false, code: 'followup.unparsed', message: '要设提前提醒的话，回「要」「提前15分钟」或「不用」都行。' };
  }
  const desired = [minutesBefore];
  const existing = Array.isArray(ev.reminders) ? ev.reminders : [];
  const existingMins = existing.map((x) => (typeof x === 'number' ? x : Number(x && x.minutesBefore)));
  const same = existing.length === 1 && existingMins[0] === Number(minutesBefore);
  let event = ev;
  if (!same) {
    const baseVersion = eventVersionOf(ev);
    if (baseVersion === null) {
      return { ok: false, code: 'followup.version_unavailable', message: '这个日程缺少版本信息，请刷新后再试。' };
    }
    const patched = updateEventFor(actor, targetId, { reminders: desired, expectedVersion: baseVersion });
    if (!patched || patched.status >= 400 || !patched.body || !patched.body.event) {
      if (patched && patched.status === 409) {
        return { ok: false, code: 'followup.version_conflict', status: 409, message: VERSION_CONFLICT_TEXT };
      }
      return { ok: false, code: 'followup.patch_failed', message: '提醒没设上，稍后再试一次。' };
    }
    event = patched.body.event;
  }
  clearPendingFollowup(actor, conversationId);
  const fireAtMs = Date.parse(event.start) - minutesBefore * 60000;
  const fireAt = new Date(fireAtMs).toISOString();
  const label = minutesBefore === 0 ? '准点（' + humanWhen(event.start) + '）' : '提前 ' + minutesBefore + ' 分钟（' + humanWhen(fireAt) + '）';
  const override = same && existing.length === 1 && fu.kind !== 'lead' ? true : false;
  return {
    ok: true, kind: 'followup', action: fu.kind, duplicate: same, event,
    events: [{
      event: 'reminder.created',
      data: { object: 'reminder', eventId: event.id, title: event.title, minutesBefore, fireAt, via: 'followup' },
    }],
    receiptText: (same ? '提醒已经设好了：' : '已设提醒：') + label + ' ' + event.title + '。' + (same ? '（重复确认不会叠加）' : ''),
  };
}

// 生成类意图（document 模板 / 可视化页）：从原话推导模板 → 结构化产物管线（sources/gaps/幂等/挂接）。
// 不调模型写正文：来源驱动；缺数据留「待补充」，绝不编数字。
function artifactTitleOf(text, spec) {
  let s = String(text || '').trim();
  // R7 P1-A：显式模板/脚手架短语不进入标题（「用提案模板给客户提案生成一份提案文档」→ 标题「客户提案」）。
  s = s.replace(/(?:用|按|按照|依照|照|套|套用|套着|走|使用|采用|指定|选择)?[^\s，,。；;]{0,10}(?:模板|脚手架)(?:来做?|来|做)?/g, ' ').replace(/\s+/g, ' ').trim();
  const m = /(?:给|帮|为)?(.{1,16}?)(?:生成|做|写|出|整|弄|准备|来|导)(?:成|为)?(?:一份|一个|个)?/.exec(s);
  let title = m && m[1] ? m[1].trim() : '';
  if (!title) title = s.replace(/(?:生成|做|写|出|整|弄|准备|来|导)(?:成|为)?(?:一份|一个|个)?/g, ' ').replace(/[，,。.!！?？]/g, ' ').trim();
  title = title.replace(/^(?:请|麻烦|帮我|给我|你|我|把)/, '').replace(/^(?:(?:下|本|这)?(?:周|星期|礼拜)[一二三四五六日天]?|明天|今天|后天)(?!的)/, '').trim();
  title = title.replace(/^(?:一份|一个|张|套|个)/, '').trim();
  title = title.replace(/(?:的)$/, '').trim();
  if (!title) title = spec.kind === 'visual' ? '可视化报告' : '文档';
  return title.slice(0, 40);
}

export async function performArtifactFromText({ actor, text, formatHint = null, nowMs = Date.now(), conversationId = null, turnId = null } = {}) {
  const spec = workArtifactSpec(text, formatHint);
  if (!spec) return { ok: false, code: 'artifact.not_template', message: '这类产物还没接模板。' };
  const title = artifactTitleOf(text, spec);
  let projectId = null;
  try {
    const hit = listProjects(actor).find((p) => p && p.name && String(p.name).length >= 2 && String(text || '').includes(String(p.name)));
    if (hit) projectId = hit.id;
  } catch { projectId = null; }
  const r = await generateWorkArtifact({
    actor, nowMs,
    // P1-D：规则生成也带本轮原文/会话，供管线确定性匹配任务/项目上下文并登记 conversationId。
    request: {
      kind: spec.kind, template: spec.template, title,
      ...(projectId ? { projectId } : {}),
      ...(conversationId ? { conversationId: String(conversationId).slice(0, 100) } : {}),
      ...(String(text || '').trim() ? { userText: String(text).trim().slice(0, 2000) } : {}),
    },
  });
  if (!r || r.ok !== true) {
    const code = (r && r.code) || 'artifact.failed';
    // 对用户说人话：不暴露 projectId/taskId/sources 等内部口径；没来源时给可执行替代（说一句让我按原话写短版/先记几条）。
    const message = code === 'artifact.no_source'
      ? '这件事还没有可用的任务、日程或记忆，我没法编一份。先记几条再来；或者直接说「帮我给这件事写一份合适的材料」，我先按你说的写个短版。'
      : ((r && r.message) || '产物没生成成功');
    return { ok: false, code, message, status: r && r.status, gaps: (r && r.gaps) || [] };
  }
  const url = spec.kind === 'visual' ? (r.previewUrl || r.downloadUrl) : r.downloadUrl;
  const marker = spec.kind === 'visual' ? '\n\n【页面】' + r.filename + '｜' + url : '\n\n【文件】' + r.filename + '｜' + url;
  const gapNote = Array.isArray(r.gaps) && r.gaps.length ? '有 ' + r.gaps.length + ' 处待补充，已在产物里标出；' : '';
  return {
    ok: true, kind: 'artifact', artifact: r,
    events: [{
      event: 'artifact.created',
      data: {
        object: 'artifact', hash: r.hash, template: r.template, title: r.title, kind: r.kind,
        downloadUrl: r.downloadUrl, previewUrl: r.previewUrl, gaps: r.gaps || [],
        ...(r.docId ? { docId: r.docId, docVersion: r.docVersion } : {}),
      },
    }],
    receiptText: '已生成「' + r.title + '」：' + r.filename + '（' + gapNote + '可下载/打开查看）。' + marker,
  };
}

// ---- 模型工具入口（校验结构化入参，落同一批服务；与应用路由同一 idempotency 口径） ----
export function createEventFromTool({ actor, input, context = null } = {}) {
  const i = input && typeof input === 'object' ? input : {};
  const title = String(i.title || '').trim().slice(0, 120);
  if (!title) return { ok: false, code: 'event.invalid_input', message: '缺少 title' };
  const startMs = Date.parse(String(i.start || ''));
  if (!Number.isFinite(startMs)) return { ok: false, code: 'event.invalid_time', message: 'start 需要 ISO 时间（如 2026-12-15T09:00:00+08:00）' };
  const start = new Date(startMs).toISOString();
  // end 是可选区间终点：缺省 / null / 空白串 = 不设 end（不再把 null 传给 createEventFor）；只有显式非法值才拒。
  // 非字符串（数字/对象/布尔）属于显式非法；空串与纯空白视为「没填」，与模型 schema「end 可选」一致。
  const endRaw = i.end;
  const hasEnd = endRaw !== undefined && endRaw !== null && !(typeof endRaw === 'string' && !endRaw.trim());
  let end = null;
  if (hasEnd) {
    if (typeof endRaw !== 'string') return { ok: false, code: 'event.invalid_time', message: 'end 不合法或早于 start' };
    const endMs = Date.parse(endRaw);
    if (!Number.isFinite(endMs) || endMs < startMs) return { ok: false, code: 'event.invalid_time', message: 'end 不合法或早于 start' };
    end = new Date(endMs).toISOString();
  }
  const reminders = Array.isArray(i.reminders) ? i.reminders.filter((r) => r && (typeof r === 'number' || (r && Number.isInteger(r.minutesBefore)))).slice(0, 8) : [];
  const allDay = i.allDay === true;
  try {
    const listed = listEventsFor(actor, { limit: 200 });
    const items = (listed && listed.body && Array.isArray(listed.body.items)) ? listed.body.items : [];
    const existing = items.find((e) => e && e.title === title && Date.parse(e.start) === startMs);
    if (existing) {
      const w = humanWhen(existing.start, { allDay: existing.allDay === true });
      return { ok: true, duplicate: true, event: existing, text: '已记到日程：' + w + ' ' + existing.title + (Array.isArray(existing.reminders) && existing.reminders.length ? '（含提醒）' : '') + '。' };
    }
  } catch { /* 查重失败继续创建 */ }
  const ctx = context && typeof context === 'object' ? context : {};
  const created = createEventFor(actor, { title, start, ...(end ? { end } : {}), allDay, location: typeof i.location === 'string' ? i.location.slice(0, 200) : null, repeat: null, reminders,
    sourceKind: 'tool', sourceBasis: 'chat_event',
    ...(ctx.sourceConversationId || ctx.conversationId ? { sourceConversationId: ctx.sourceConversationId || ctx.conversationId } : {}),
    ...(ctx.sourceMessageId ? { sourceMessageId: ctx.sourceMessageId } : {}),
    ...(ctx.sourceTurnId || ctx.turnId ? { sourceTurnId: ctx.sourceTurnId || ctx.turnId } : {}) });
  if (!created || created.status >= 400) {
    const body = (created && created.body) || {};
    return { ok: false, code: body.code || 'event.create_failed', message: body.message || '日程没记上' };
  }
  const event = created.body.event;
  const rems = Array.isArray(event.reminders) ? event.reminders : [];
  return {
    ok: true, event,
    text: '已记到日程：' + humanWhen(event.start, { allDay: event.allDay === true }) + ' ' + event.title
      + (rems.length ? '（已设提醒：准点' + (rems[0].minutesBefore ? '，提前 ' + rems[0].minutesBefore + ' 分钟' : '') + '）' : '') + '。',
  };
}

export function createRoutineFromTool({ actor, input, context = null } = {}) {
  const i = input && typeof input === 'object' ? input : {};
  const title = String(i.title || '').trim().slice(0, 100);
  if (!title) return { ok: false, code: 'routine.invalid_input', message: '缺少 title' };
  if (!i.schedule || typeof i.schedule !== 'object') return { ok: false, code: 'routine.invalid_schedule', message: '缺 schedule' };
  const action = i.action && typeof i.action === 'object'
    ? { type: i.action.type === 'task' ? 'task' : 'message', ...(i.action.text ? { text: String(i.action.text).slice(0, 1000) } : {}) }
    : { type: 'message', text: title + '提醒' };
  const schedule = { ...i.schedule };
  try {
    const listed = listRoutines(actor);
    const items = (listed && listed.body && Array.isArray(listed.body.items)) ? listed.body.items : [];
    const existing = items.find((r) => r && r.title === title && JSON.stringify(r.schedule) === JSON.stringify(schedule));
    if (existing) return { ok: true, duplicate: true, routine: existing, text: '已建定时任务：' + scheduleText(existing.schedule) + ' ' + existing.title + '（重复设置不会多建）' };
  } catch { /* 查重失败继续创建 */ }
  // P0-1 写侧来源（R7.1，additive）：工具入口注入的真实会话/消息/轮次上下文透传到新例程（无上下文不写、不猜）。
  const routineSource = context && typeof context === 'object' && !Array.isArray(context) ? context : null;
  const created = createRoutine(actor, { title, schedule, action, enabled: i.enabled !== false }, routineSource ? { source: routineSource } : {});
  if (!created || created.status >= 400) {
    const body = (created && created.body) || {};
    return { ok: false, code: body.code || 'routine.create_failed', message: body.message || '定时任务没建成' };
  }
  const routine = created.body.routine;
  return { ok: true, routine, text: '已建定时任务：' + scheduleText(routine.schedule) + ' ' + routine.title + '（在例程里能看到；要停/改时间跟我说）。' };
}

// ③ 显式禁忌：「别再提 X / 不要再提 X / 以后别推荐 X / 别提醒我 X」→ 主题词（纯函数，供测试/回执复用）
const TABOO_VERB_RE = /(?:以后|往后|从今往后|从此)?\s*(?:都|也)?\s*(?:请|麻烦)?(?:你)?(?:别再提|不要再提|别再推荐|不要推荐|别推荐|不要推|别推|别再发|不要再发|别发了?|不要再给我发|别(?:再)?(?:给我|跟我)?(?:推|推送|发)|以后(?:都|也)?(?:别|不要|不用|少)(?:推荐|推|推送|发|提|打扰|提醒)|别(?:打扰|提醒)我)(?:了|吧|啊)?/u;
const TABOO_TAIL_RE = /(?:的)?(?:事情|事|这件事|这事|那个事|这个事|那个|这个|东西|玩意儿|了|吧|啊|哦|呀|呗|呢)+$/u;

export function explicitTabooTopic(text) {
  const s = String(text || '').trim();
  if (!s) return '';
  const m = TABOO_VERB_RE.exec(s);
  if (!m) return '';
  let rest = s.slice(m.index + m[0].length).replace(/[，,。.!！？?：:\s]+/g, '').trim();
  rest = rest.replace(TABOO_TAIL_RE, '').trim();
  if (!rest) return '';
  return rest.slice(0, 40);
}

export { explicitTabooIntent };

// 显式禁忌自动生效：写记忆 taboo（只写主题词，inject 常驻「别再提：主题」）+ 屏蔽规则（feed/push 别推）+ 深档事件。
// 幂等：记忆同文本 taboo 已存在（saveAs 去重会返回 duplicate）；屏蔽规则同主题 active 已存在则跳过创建。
export function applyExplicitTaboo({ actor, text, nowMs = Date.now() } = {}) {
  const topic = explicitTabooTopic(text);
  if (!topic) return { ok: false, code: 'taboo.invalid_input', message: '没听出要我不提什么——说「别再提XX」我再记。' };
  const events = [];
  let factId = null;
  let memoryOp = 'create';
  try {
    const mem = createMemoryStore();
    const saved = mem.saveAs('chat', actor, {
      text: topic, type: 'taboo', scope: 'global', certainty: 'stated',
      source: '对话 · 你说的',
      ...(Number.isFinite(Number(nowMs)) ? { createdAt: new Date(Number(nowMs)).toISOString() } : {}),
    });
    if (saved && saved.ok && saved.fact) {
      factId = saved.fact.factId || null;
      memoryOp = saved.duplicate ? 'duplicate' : 'create';
    }
  } catch { /* 记忆写失败不阻断屏蔽规则 */ }
  let ruleId = null;
  let duplicateRule = false;
  try {
    const store = createSuppressionStore();
    const active = store.list(actor, { includeRevoked: false }).active || [];
    const existing = active.find((r) => r && r.scope === 'theme' && String(r.topic || '') === topic);
    if (existing) { ruleId = existing.id; duplicateRule = true; }
    else {
      const created = store.create({ actor, scope: 'theme', topic, reason: '对话 · 你说的（别再提）' });
      if (created && created.ok && created.rule) ruleId = created.rule.id || null;
    }
  } catch { /* 屏蔽规则失败不阻断回执：记忆 taboo 仍会进注入 */ }
  try { recordTabooMoved({ actor, fact: { text: topic, domain: null } }); } catch { /* 事件丢失只丢溯源 */ }
  events.push({
    event: 'memory.updated',
    data: {
      via: 'explicit', items: [{ factId: factId || ('taboo:' + topic), text: '别再提：' + topic, op: memoryOp, type: 'taboo' }],
      ...(ruleId ? { tabooRuleId: ruleId } : {}),
    },
  });
  const savedOk = !!factId || !!ruleId;
  return {
    ok: savedOk,
    kind: 'taboo', topic, factId, ruleId,
    duplicate: memoryOp === 'duplicate' && duplicateRule,
    events,
    receiptText: savedOk
      ? '好，不提了：「' + topic + '」以后不主动提（记忆页「不再提」里能恢复）。'
      : '没记上，稍后再试。',
    message: savedOk ? undefined : '禁忌没存上，稍后再试。',
  };
}

export default { performWorkAction, performEvent, performRoutine, performPast, applyFollowupReply, applyExplicitTaboo, explicitTabooTopic, explicitTabooIntent, createEventFromTool, createRoutineFromTool, performArtifactFromText };
