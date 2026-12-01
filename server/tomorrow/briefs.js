// A3 三种简报服务化（规则模板版）：早报/晚报/健康简报 后端生成。
// 纯函数、零 IO、零模型调用、不编造：
//   无数据 → 各字段空字符串；每份 ≤200 字；无评分/百分比/连续天数等焦虑指标词。
// 输入形状（与路由 app/api/tomorrow/briefs 的读取链对齐）：
//   tasks   : store.tasks.list 形状（{id,name,description,disposition:'pending'|'done'|'deferred'|null,result}）
//   facts   : 记忆列表（当前模板未消费，保留给后续扩展，绝不据此编内容）
//   events  : 事件列表（照见，当前模板未消费，保留给后续扩展，绝不据此编内容）
//   dayState: readDayState(...).values 形状（bodyState: {value,at}）或 {bodyState:'…'} 直传
//   nowText : 可选，生成时刻文本（当前模板未使用，仅签名预留）
// 截断复用 briefLadder.truncate（按句切不截词、始终 ≤maxLen、不加省略号）。

import { truncate } from './briefLadder.js';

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
function morningOf(tasks) {
  const list = Array.isArray(tasks) ? tasks : [];
  const titles = list.map(taskTitleOf).filter(Boolean);
  if (!titles.length) return '';
  const shown = titles.slice(0, MORNING_TITLE_MAX);
  return truncate('今天 ' + titles.length + ' 件事：' + shown.join('、') + '。慢慢来，不着急。', BRIEF_MAX);
}

// 晚报：今天完成 N 件（disposition=done）+ 未处理 M 件（如实计数，M=0 → 「都处理完了」）；无任务 → 空字符串。
function eveningOf(tasks) {
  const list = Array.isArray(tasks) ? tasks : [];
  if (!list.length) return '';
  const done = list.filter((t) => t && t.disposition === 'done').length;
  const left = list.length - done;
  const tail = left === 0 ? '都处理完了。' : '还有 ' + left + ' 件未处理。';
  return truncate('今天完成 ' + done + ' 件，' + tail, BRIEF_MAX);
}

// 健康：dayState.bodyState 非空 → 「今天记了身体状态：X，记得休息」；否则空字符串（不编）。
function healthOf(dayState) {
  const body = bodyStateTextOf(dayState);
  if (!body) return '';
  return truncate('今天记了身体状态：' + body + '，记得休息。', BRIEF_MAX);
}

export function composeBriefs({ tasks = [], facts = [], dayState = {}, events = [], nowText } = {}) {
  return {
    morning: morningOf(tasks),
    evening: eveningOf(tasks),
    health: healthOf(dayState),
  };
}
