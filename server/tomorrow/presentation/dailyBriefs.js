import { truncate } from '../briefLadder.js';

export const BRIEF_MAX = 200; // 每份简报 ≤200 字（规则版常量，可调）
export const MORNING_TITLE_MAX = 3; // 早报标题列表最多 3 条

// 任务标题：result.title 优先；回退 name / result.items[].what / description；都无 → ''（不编标题）。
export function taskTitleOf(task) {
  if (!task || typeof task !== 'object') return '';
  const r = task.result && typeof task.result === 'object' ? task.result : null;
  if (r && typeof r.title === 'string' && r.title.trim()) return r.title.trim();
  if (typeof task.name === 'string' && task.name.trim()) return task.name.trim();
  if (r && Array.isArray(r.items)) {
    const items = r.items.map((i) => (i && typeof i.what === 'string' ? i.what : '')).filter((s) => s.trim());
    if (items.length) return items.join(' ');
  }
  if (typeof task.description === 'string' && task.description.trim()) return task.description.trim();
  return '';
}

// 身体状态归一：兼容 readDayState 的 values（bodyState:{value,at}）与直传 {bodyState:'…'}；空 → ''（不编）。
export function bodyStateTextOf(dayState) {
  const d = dayState && typeof dayState === 'object' ? dayState : {};
  let v = d.bodyState;
  if ((v === undefined || v === null) && d.values && typeof d.values === 'object') v = d.values.bodyState;
  if (typeof v === 'string') return v.trim();
  if (v && typeof v === 'object' && typeof v.value === 'string') return v.value.trim();
  return '';
}

// 早报：今天 X 件事（标题列表，最多 3 条）+ 一句「慢慢来」；无任务 → 空字符串。
export function morningOf(tasks) {
  const list = Array.isArray(tasks) ? tasks : [];
  const titles = list.map(taskTitleOf).filter(Boolean);
  if (!titles.length) return '';
  const shown = titles.slice(0, MORNING_TITLE_MAX);
  return truncate('今天 ' + titles.length + ' 件事：' + shown.join('、') + '。慢慢来，不着急。', BRIEF_MAX);
}

// 晚报：今天完成 N 件（disposition=done）+ 未处理 M 件（如实计数，M=0 → 「都处理完了」）；无任务 → 空字符串。
export function eveningOf(done, left) {
  if (!done && !left) return '';
  const tail = left === 0 ? '都处理完了。' : '还有 ' + left + ' 件未处理。';
  return truncate('今天完成 ' + done + ' 件，' + tail, BRIEF_MAX);
}

// 健康：dayState.bodyState 非空 → 「今天记了身体状态：X，记得休息」；否则空字符串（不编）。
export function healthOf(dayState) {
  const body = bodyStateTextOf(dayState);
  if (!body) return '';
  return truncate('今天记了身体状态：' + body + '，记得休息。', BRIEF_MAX);
}

export function briefDayFormatter(timeZone) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
}

// Locate both calendar boundaries separately. An IANA day can span 23 or 25 hours.
export function briefDayRange(now, calendar) {
  const instant = Number(now);
  const dayKey = calendar.format(instant);
  function boundary(passed) {
    let lo = instant - 48 * 3600000;
    let hi = instant + 48 * 3600000;
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      if (passed(calendar.format(mid))) hi = mid;
      else lo = mid;
    }
    return hi;
  }
  return { dayKey, startMs: boundary(day => day >= dayKey), endMs: boundary(day => day > dayKey) };
}


// Already eligible members only: presentation never admits or restores a task.
// Internal decision reasons are returned separately and never used as summary copy.
export function presentBriefBatch({ id, members } = {}) {
  if (!Array.isArray(members) || !members.length) return null;
  const titles = members.map(member => {
    const conclusion = member.brief?.conclusion;
    return typeof conclusion === 'string' && conclusion.trim() ? conclusion.trim() :
      typeof member.title === 'string' ? member.title.trim() : '';
  }).filter(Boolean);
  const shown = titles.slice(0, MORNING_TITLE_MAX);
  const raw = '本次可查看 ' + members.length + ' 项' +
    (shown.length ? '：' + shown.join('、') + (titles.length > shown.length ? '等' : '') : '') + '。';
  return {
    id, count: members.length, memberTaskIds: members.map(member => member.taskId),
    summary: truncate(raw, BRIEF_MAX),
    summaryTruncated: raw.length > BRIEF_MAX || titles.length > shown.length,
    members,
  };
}
