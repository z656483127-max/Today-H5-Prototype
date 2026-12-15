// A5 · Today 简报实时同源快照（G1/G8）
// 一个 owner × 一个业务日（默认 Asia/Shanghai）× 一个数据版本：
//   - 卡片数/首卡 = readBriefBatch 的今日名单（= 今日批次：view=today 且 createdAt 属今天的 give_now/give_brief 未压制成员）；
//   - 待处置 = 任务页同一投影：taskType=plan 且 disposition ∈ {pending, null/空} 且 status≠canceled；
//   - 每次读取按当前 store/feed 重算（无跨请求缓存），asOf/dataVersion 随源变化；
//   - 文案里的每个数字都由同一份 counts 生成，不出现「简报 28 张 vs 批次 1 张」两套口径。
// 约定：读侧只读；不写库、不生成记忆、不调模型。
import { createHash } from 'node:crypto';
import { storeForOwner } from '../authn/ownerStore.js';
import { briefDayFormatter, briefDayRange, MORNING_TITLE_MAX } from '../presentation/dailyBriefs.js';
import { dailyTaskCounts } from '../readModels/briefInputs.js';
import { readDayState } from '../events/state.js';
import { composeBriefs, readBriefBatch } from './taskBriefs.js';
import { resolveManagedBriefs } from './managedBriefs.js';

export const LIVE_BRIEF_TIMEZONE = 'Asia/Shanghai';
export const LIVE_BRIEF_VERSION = 1;

const fail = (status, code, message) => ({ status, body: { object: 'error', code, message } });

function hhmmOf(ms, timeZone) {
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hour12: false }).format(ms);
  } catch (_) {
    return '';
  }
}

// 任务页同一投影：taskType=plan 且 disposition 为 pending/空 且未取消。
// 与 /api/tomorrow/tasks 的 listTasks 投影一致；这里用全量列表（不截断 50 条）。
export function pendingPlanTasks(tasks) {
  return (Array.isArray(tasks) ? tasks : []).filter((t) => t && typeof t === 'object'
    && t.taskType === 'plan'
    && (t.disposition === undefined || t.disposition === null || t.disposition === '' || t.disposition === 'pending')
    && t.status !== 'canceled');
}

export function liveBriefText({ cards, firstCard, pendingTasks, asOfLabel }) {
  const parts = [];
  if (cards > 0 && firstCard && firstCard.title) {
    parts.push('今天有 ' + cards + ' 张卡片等你看，最上面是「' + firstCard.title + '」。');
  } else {
    parts.push('今天还没有卡片要给你，有新的我会放在这里。');
  }
  if (pendingTasks > 0) parts.push('任务页还有 ' + pendingTasks + ' 件待处置，点开任务能看结果和过程。');
  if (asOfLabel) parts.push('（更新于 ' + asOfLabel + '）');
  return parts.join('');
}

// 纯函数：把同一份快照素材拼成对外 body（测试可注入 nowMs/calendar/tasks/batch）。
export function buildTodayBriefBody({ actor = '', tasks = [], batch = null, nowMs = Date.now(), calendar, timeZone = LIVE_BRIEF_TIMEZONE, dayState = {}, enabled = null, managed = null, hygiene = null } = {}) {
  const nowIso = new Date(nowMs).toISOString();
  const members = Array.isArray(batch?.members) ? batch.members : [];
  const cards = members.length;
  const titleOf = (m) => {
    const t = typeof m?.title === 'string' && m.title.trim() ? m.title.trim() : '';
    if (t) return t;
    const c = typeof m?.brief?.conclusion === 'string' && m.brief.conclusion.trim() ? m.brief.conclusion.trim() : '';
    return c;
  };
  const first = cards ? members[0] : null;
  const firstTitle = first ? titleOf(first) : '';
  const firstCard = cards ? { id: typeof first.taskId === 'string' ? first.taskId : '', title: firstTitle } : null;
  const pendingList = pendingPlanTasks(tasks);
  const pendingTasks = pendingList.length;
  const dayKey = calendar.format(nowMs);
  const effectiveZone = calendar.resolvedOptions().timeZone;
  const asOfLabel = hhmmOf(nowMs, effectiveZone);

  const liveText = liveBriefText({ cards, firstCard, pendingTasks, asOfLabel });

  const base = composeBriefs({
    tasks, dayState, nowText: nowIso, calendar,
    ...(enabled ? { enabled } : {}),
  });
  const counts = dailyTaskCounts(tasks, nowIso, calendar);

  // 早报：同一份卡片名单（数字/首卡与 counts 同源）。
  let morning = '';
  if (enabled?.morning !== false && cards > 0) {
    const titles = members.map(titleOf).filter(Boolean);
    const shown = titles.slice(0, MORNING_TITLE_MAX);
    morning = '今天 ' + cards + ' 件事：' + (shown.join('、') || firstTitle) + '。慢慢来，不着急。';
  }
  // 晚报：只在原本有「今天」内容（有计划/完成）时出现；出现时「还有 N 件未处理」= 任务页待处置同一数。
  let evening = base.evening;
  if (evening) {
    evening = pendingTasks === 0
      ? '今天完成 ' + counts.done + ' 件，都处理完了。'
      : '今天完成 ' + counts.done + ' 件，还有 ' + pendingTasks + ' 件未处理。';
  }
  const health = base.health;

  const fingerprint = [
    LIVE_BRIEF_VERSION, actor, dayKey, effectiveZone, cards,
    firstCard ? firstCard.id : '', firstTitle,
    pendingTasks,
    members.map((m) => [m.taskId || '', m.taskVersion ?? null, titleOf(m)]),
    pendingList.map((t) => [t.id, t.version ?? t.updatedAt ?? t.createdAt ?? null]),
    liveText, morning, evening, health,
  ];
  const dataVersion = 'sha256:' + createHash('sha256').update(JSON.stringify(fingerprint)).digest('hex');

  return {
    object: 'briefs',
    schemaVersion: LIVE_BRIEF_VERSION,
    timeZone: effectiveZone,
    businessDate: dayKey,
    asOf: nowIso,
    generatedAt: nowIso,
    dataVersion,
    counts: { cards, firstCard, pendingTasks },
    liveText,
    morning,
    evening,
    health,
    ...(hygiene ? { hygiene } : {}),
    ...(managed && managed.enabled === true ? { management: { version: managed.version, briefs: managed.briefs } } : {}),
  };
}

/**
 * 读今日简报实时快照（无缓存，按请求重算）。
 * @returns {Promise<{status:number, body:object}>}
 */
export async function readTodayBriefSnapshot(actor, stateHeader, { nowMs = Date.now(), timeZone = LIVE_BRIEF_TIMEZONE, trigger = 'manual', env = process.env } = {}) {
  if (typeof actor !== 'string' || !actor.trim()) return fail(400, 'brief.invalid_actor', '需要有效账号');
  const ms = Number(nowMs);
  if (!Number.isFinite(ms) || !Number.isFinite(new Date(ms).getTime())) return fail(400, 'brief.invalid_input', 'now 必须是有效毫秒时间戳');
  let calendar;
  try { calendar = briefDayFormatter(timeZone); calendar.format(ms); } catch {
    return fail(400, 'demo.invalid_time_zone', '无效时区');
  }

  let managed = { enabled: false };
  try {
    managed = resolveManagedBriefs(actor, { nowMs: ms, trigger: trigger === 'scheduled' ? 'scheduled' : 'manual' });
  } catch (_) { return fail(503, 'brief.manage_unavailable', '简报管理策略不可用'); }
  if (managed && managed.ok === false) return fail(managed.status || 503, managed.code || 'brief.manage_unavailable', managed.message || '简报管理策略不可用');

  let tasks;
  try { tasks = storeForOwner(actor).tasks.list({ limit: -1 }); } catch (_) { return fail(503, 'brief.storage_error', '任务存储不可用'); }
  if (!Array.isArray(tasks)) return fail(503, 'brief.storage_error', '任务存储不可用');

  // 今日名单：与 view=batch 同一函数（其内部已限定为今日名单），不另建一套口径。
  const batchResult = await readBriefBatch(actor, stateHeader, { timeZone, nowMs: ms });
  if (!batchResult || batchResult.status !== 200) {
    const b = batchResult?.body || {};
    return fail(batchResult?.status || 503, b.code || 'brief.batch_unavailable', b.message || '简报批次暂时无法读取，请重试');
  }
  const batch = batchResult.body?.batch || null;
  if (batchResult.body?.dayKey !== calendar.format(ms)) {
    return fail(409, 'brief.day_mismatch', '简报批次业务日与当前业务日不一致，请重试');
  }

  let dayState = {};
  try {
    const range = briefDayRange(ms, calendar);
    const ds = readDayState({ actor, fields: ['bodyState'], dayKey: calendar.format(ms), range });
    dayState = ds && ds.ok && ds.values ? ds.values : {};
  } catch (_) { /* 身体状态读失败按空处理（不编内容） */ }

  const enabled = managed && managed.enabled === true ? managed.allowed : null;
  const body = buildTodayBriefBody({ actor, tasks, batch, nowMs: ms, calendar, timeZone, dayState, enabled, managed,
    ...(batchResult.body?.hygiene ? { hygiene: batchResult.body.hygiene } : {}) });
  return { status: 200, body };
}
