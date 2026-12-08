// 技能用的 owner 域数据摘要（L3 读取层）。
//
// 每日复盘技能需要“今天这个人做了什么”——只读 owner 域的任务与记忆，不写任何东西，
// 也不做判断：判断交给 L2（engine），这里只负责把“可读的事实”整理成紧凑摘要。
// 读不到的来源（如 JSON 后端没有 tasks.list）如实记入 notes，不伪造空数据。
import { storeForOwner } from '../authn/ownerStore.js';
import { createMemoryStore } from '../memory.js';

const DAY_TIMEZONE = 'Asia/Shanghai';
const MAX_TASKS = 20;
const MAX_MEMORIES = 20;
const ACTOR_MAX = 200;

const dayFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: DAY_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit',
});

function dayKey(value) {
  if (value === null || value === undefined || value === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return dayFormatter.format(date);
}

function clip(value, max) {
  const text = String(value === null || value === undefined ? '' : value).replace(/\s+/g, ' ').trim();
  const chars = Array.from(text);
  return chars.length > max ? chars.slice(0, max).join('') + '…' : text;
}

function readTasks(actor, today, notes) {
  let store;
  try {
    store = storeForOwner(actor);
  } catch (error) {
    notes.push('任务读取失败：' + clip(error && error.message, 80));
    return [];
  }
  if (!store || !store.tasks || typeof store.tasks.list !== 'function') {
    notes.push('当前存储后端不支持任务列表（账号模式 SQLite 才支持）');
    return [];
  }
  let rows;
  try {
    rows = store.tasks.list({ limit: 100 });
  } catch (error) {
    notes.push('任务列表读取出错：' + clip(error && error.message, 80));
    return [];
  }
  if (!Array.isArray(rows)) {
    notes.push('任务列表返回格式异常');
    return [];
  }
  const interesting = [];
  for (const task of rows) {
    if (!task || typeof task !== 'object') continue;
    const status = String(task.status || task.executionStatus || '');
    const disposition = String(task.disposition || '');
    const createdToday = dayKey(task.createdAt) === today;
    const completedToday = dayKey(task.completedAt) === today;
    const dueToday = dayKey(task.dueAt) === today;
    const active = ['queued', 'running', 'planning'].includes(status) || ['pending', 'now', 'reform'].includes(disposition);
    if (!createdToday && !completedToday && !dueToday && !active) continue;
    interesting.push({
      title: clip(task.name || task.title || '未命名任务', 80),
      status: status || null,
      disposition: disposition || null,
      progress: Number.isFinite(task.progress) ? task.progress : null,
      dueAt: task.dueAt || null,
      completed: completedToday || disposition === 'done' || disposition === 'drop',
    });
    if (interesting.length >= MAX_TASKS) break;
  }
  return interesting;
}

function readMemories(actor, today, notes) {
  let memory;
  try {
    memory = createMemoryStore();
  } catch (error) {
    notes.push('记忆存储初始化失败：' + clip(error && error.message, 80));
    return [];
  }
  if (!memory || typeof memory.list !== 'function') {
    notes.push('记忆存储读取接口不可用');
    return [];
  }
  let listed;
  try {
    listed = memory.list({ actor, scope: 'global' });
  } catch (error) {
    notes.push('记忆读取出错：' + clip(error && error.message, 80));
    return [];
  }
  if (!listed || listed.ok !== true || !Array.isArray(listed.items)) {
    notes.push('记忆读取失败：' + clip(listed && (listed.message || listed.code), 80));
    return [];
  }
  const items = [];
  for (const fact of listed.items) {
    if (!fact || typeof fact.text !== 'string' || !fact.text.trim()) continue;
    const createdToday = dayKey(fact.createdAt) === today;
    const updatedToday = dayKey(fact.updatedAt) === today;
    if (!createdToday && !updatedToday) continue;
    items.push({
      text: clip(fact.text, 160),
      type: fact.type || 'fact',
      createdAt: fact.createdAt || null,
      updatedAt: fact.updatedAt || null,
    });
    if (items.length >= MAX_MEMORIES) break;
  }
  return items;
}

/**
 * 汇总 owner 当天摘要。单个来源失败只记 notes，仍返回可用的部分；
 * 只有 actor 非法时返回 {ok:false}。
 */
export function collectOwnerDigest(actor, options = {}) {
  if (typeof actor !== 'string' || !actor.trim() || actor.length > ACTOR_MAX) {
    return { ok: false, code: 'skill.invalid_actor', message: '缺少有效的账号上下文（actor）' };
  }
  const now = options.now || new Date();
  const today = dayKey(now);
  const notes = [];
  let tasks = [];
  let memories = [];
  try {
    tasks = readTasks(actor, today, notes);
  } catch (error) {
    notes.push('任务读取异常：' + clip(error && error.message, 80));
  }
  try {
    memories = readMemories(actor, today, notes);
  } catch (error) {
    notes.push('记忆读取异常：' + clip(error && error.message, 80));
  }
  return { ok: true, date: today, tasks, memories, notes };
}

/** 渲染成给模型看的紧凑文本（只含事实，不含指令）。 */
export function digestText(digest) {
  const lines = ['日期：' + digest.date];
  lines.push('', '今天的任务（' + digest.tasks.length + ' 条）：');
  if (!digest.tasks.length) lines.push('- （没有读到任务记录）');
  for (const task of digest.tasks) {
    const state = task.completed ? '已完成'
      : task.disposition === 'later' ? '已延后'
      : task.status === 'running' ? '进行中'
      : task.status === 'queued' ? '排队中'
      : '未闭环';
    const progress = task.progress === null ? '' : '，进度 ' + task.progress + '%';
    const due = task.dueAt ? '，截止 ' + String(task.dueAt).slice(0, 16) : '';
    lines.push('- [' + state + '] ' + task.title + progress + due);
  }
  lines.push('', '今天新增/更新的记忆（' + digest.memories.length + ' 条）：');
  if (!digest.memories.length) lines.push('- （没有读到记忆记录）');
  for (const memory of digest.memories) lines.push('- ' + memory.text);
  if (digest.notes && digest.notes.length) lines.push('', '读取备注：' + digest.notes.join('；'));
  return lines.join('\n');
}
