// 工作域动作应用服务（2026-12-14 工作闭环，L4）：
//   ① Event/Reminder：用户说「我明天9点上课 / 明天8点半提醒我上课」→ 确定性落库（createEventFor，同 /api/tomorrow/events 服务），
//      幂等（同 owner + title + start 已存在 → 返回既有，不重复建），失败如实返回 code；回执文案与落库一致。
//   ② Routine：用户说「以后每天9点提醒我上课」→ 确定性落库（createRoutine，同 /api/tomorrow/routines 服务），幂等（title+schedule）。
//   ③ 显式禁忌：用户说「别再提年会的事了」→ 自动生效：写一条记忆 taboo（chat 写权限允许）+ 屏蔽规则（同 /api/tomorrow/taboos 服务）+ 深档事件；
//      幂等（已有同主题 active 规则/已存在 taboo 事实不重复写）；不堆待确认队列（chat/admission 显式禁忌轮跳过候选抽取）。
// 这里只编排既有领域服务，不新建平行存储；时间解析纯函数在 workTime.js（shared-contract）。
import { createEventFor, listEventsFor } from './scheduleEvents.js';
import { createRoutine, listRoutines } from '../routines/service.js';
import { errorBody } from '../errorEnvelope.js';
import { parseWorkTime, humanWhen } from '../workTime.js';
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
  return d.getUTCHours() + ':' + pad2(d.getUTCMinutes());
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
  if (hasReminderWord || (Array.isArray(reminders) && reminders.length)) {
    const c = clockText(event.start);
    const rel = dayWord ? dayWord + ' ' + c : when;
    const lead = Array.isArray(reminders) && reminders.length && reminders[0].minutesBefore > 0
      ? '（提前 ' + reminders[0].minutesBefore + ' 分钟）' : '';
    return '已设提醒：' + rel + ' ' + label + '。' + (dayWord && !allDay ? '（' + when + '）' : '') + lead;
  }
  return '已记到日程：' + when + ' ' + label + '。要提前提醒吗？';
}

// ① Event（含一次性提醒）：parse → 幂等查重 → createEventFor → 回执 + SSE 事件
export function performEvent({ actor, text, nowMs = Date.now() } = {}) {
  const parsed = parseWorkTime(text, { nowMs });
  if (!parsed || !parsed.ok) {
    return {
      ok: false, code: 'event.invalid_time',
      message: parsed && parsed.reason === 'no_date' ? '没听出是哪天——说个具体时间（如“明天9点”“下周三下午3点”）我再记。'
        : '时间没说得够清楚——说个具体时间（如“明天9点”“下周三下午3点”）我再记。',
    };
  }
  if (parsed.kind !== 'event') return { ok: false, code: 'event.invalid_time', message: '这不是一次性日程。' };
  const { title, start, allDay, reminders, hasReminderWord } = parsed;
  const startMs = Date.parse(start);
  // 幂等：同 owner + 同 title + 同 start 不重复建
  try {
    const listed = listEventsFor(actor, { limit: 200 });
    const items = (listed && listed.body && Array.isArray(listed.body.items)) ? listed.body.items : [];
    const existing = items.find((e) => e && e.title === title && Date.parse(e.start) === startMs);
    if (existing) {
      const rec = eventReceipt(existing, { reminders: existing.reminders || [], allDay: existing.allDay === true, hasReminderWord });
      return { ok: true, duplicate: true, event: existing, events: [], receiptText: rec };
    }
  } catch { /* 查重失败不阻断：下面仍会创建 */ }
  const created = createEventFor(actor, { title, start, allDay, location: null, repeat: null, reminders });
  if (!created || created.status >= 400) {
    const body = (created && created.body) || {};
    return { ok: false, code: body.code || 'event.create_failed', message: body.message || '日程没记上，稍后再试', status: created && created.status };
  }
  const event = created.body.event;
  const events = [{ event: 'event.created', data: { object: 'event', event } }];
  const rems = Array.isArray(event.reminders) ? event.reminders : [];
  for (const r of rems) {
    const fireAtMs = Date.parse(event.start) - Number(r.minutesBefore || 0) * 60000;
    events.push({
      event: 'reminder.created',
      data: { object: 'reminder', eventId: event.id, title: event.title, minutesBefore: r.minutesBefore, fireAt: new Date(fireAtMs).toISOString() },
    });
  }
  return { ok: true, duplicate: false, event, events, receiptText: eventReceipt(event, { reminders: rems, allDay: event.allDay === true, hasReminderWord }) };
}

// ② Routine：parse → 幂等查重 → createRoutine（action=message 提醒）→ 回执 + SSE 事件
export function performRoutine({ actor, text, nowMs = Date.now() } = {}) {
  const parsed = parseWorkTime(text, { nowMs });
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
  const created = createRoutine(actor, { title, schedule, action: { type: 'message', text: title + '提醒' }, enabled: true });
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

export function performWorkAction({ actor, kind, text, nowMs = Date.now() } = {}) {
  if (kind === 'routine') return performRoutine({ actor, text, nowMs });
  if (kind === 'event') return performEvent({ actor, text, nowMs });
  return { ok: false, code: 'work.unknown_kind', message: '这类事我还不会直接办。' };
}

// 生成类意图（document 模板 / 可视化页）：从原话推导模板 → 结构化产物管线（sources/gaps/幂等/挂接）。
// 不调模型写正文：来源驱动；缺数据留「待补充」，绝不编数字。
function artifactTitleOf(text, spec) {
  let s = String(text || '').trim();
  const m = /(?:给|帮|为)?(.{1,16}?)(?:生成|做|写|出|整|弄|准备|来|导)(?:成|为)?(?:一份|一个|个)?/.exec(s);
  let title = m && m[1] ? m[1].trim() : '';
  if (!title) title = s.replace(/(?:生成|做|写|出|整|弄|准备|来|导)(?:成|为)?(?:一份|一个|个)?/g, ' ').replace(/[，,。.!！?？]/g, ' ').trim();
  title = title.replace(/^(?:请|麻烦|帮我|给我|你|我)/, '').replace(/^(?:下|本|这)?(?:周|星期|礼拜)[一二三四五六日天]?|明天|今天|后天/, '').trim();
  title = title.replace(/(?:的)$/, '').trim();
  if (!title) title = spec.kind === 'visual' ? '可视化报告' : '文档';
  return title.slice(0, 40);
}

export async function performArtifactFromText({ actor, text, formatHint = null, nowMs = Date.now() } = {}) {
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
    request: { kind: spec.kind, template: spec.template, title, ...(projectId ? { projectId } : {}) },
  });
  if (!r || r.ok !== true) {
    return { ok: false, code: (r && r.code) || 'artifact.failed', message: (r && r.message) || '产物没生成成功', status: r && r.status, gaps: (r && r.gaps) || [] };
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
export function createEventFromTool({ actor, input } = {}) {
  const i = input && typeof input === 'object' ? input : {};
  const title = String(i.title || '').trim().slice(0, 120);
  if (!title) return { ok: false, code: 'event.invalid_input', message: '缺少 title' };
  const startMs = Date.parse(String(i.start || ''));
  if (!Number.isFinite(startMs)) return { ok: false, code: 'event.invalid_time', message: 'start 需要 ISO 时间（如 2026-12-15T09:00:00+08:00）' };
  const start = new Date(startMs).toISOString();
  let end = null;
  if (i.end !== undefined && i.end !== null && i.end !== '') {
    const endMs = Date.parse(String(i.end));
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
  const created = createEventFor(actor, { title, start, end, allDay, location: typeof i.location === 'string' ? i.location.slice(0, 200) : null, repeat: null, reminders });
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

export function createRoutineFromTool({ actor, input } = {}) {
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
  const created = createRoutine(actor, { title, schedule, action, enabled: i.enabled !== false });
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

export default { performWorkAction, performEvent, performRoutine, applyExplicitTaboo, explicitTabooTopic, explicitTabooIntent, createEventFromTool, createRoutineFromTool, performArtifactFromText };
