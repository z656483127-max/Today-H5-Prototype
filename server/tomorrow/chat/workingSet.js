// 二总融合 M2 工作集（2026-12-19，docs/erzong/SPEC-01）：每轮给主控一份固定 6 槽的只读工作集。
// 槽位固定、顺序固定、空槽写「无」——模型每轮看到同一副骨架，不必猜「没写 = 没有还是没查」。
// 纯函数零 IO：数据由 chat/context.js 从现有存储读好传进来；这里只挑选、裁剪、出文本和每槽哈希（M3 快照用）。
// 来源 id 只进 slots/hashes（审计用），不进给模型的文本（免得模型把 id 照抄进回复）。
// 开关 TOMORROW_WORKING_SET=1（默认关；关时 prepareReply 收不到工作集，请求逐字不变）。
import { createHash } from 'node:crypto';

export const WORKING_SET_VERSION = 'ws-v1';
export const WORKING_SET_SLOTS = Object.freeze([
  ['identity', '身份关系'],
  ['commitments', '承诺'],
  ['preferences', '当前偏好'],
  ['recent', '最近24小时'],
  ['pending', '待办待确认'],
  ['evidence', '本轮证据'],
]);
export const WORKING_SET_HEAD = '【工作集（只读，系统按记录整理；空的写「无」）】';
export const WORKING_SET_FOOT = '工作集只是索引：细节以上面的记忆、清单和工具结果为准；这里没写的不等于没有，这里写了的也不用主动复述。';
const PER_SLOT = 3;
const ITEM_CHARS = 40;
const DAY_MS = 24 * 3600e3;
const IDENTITY_THEMES = new Set(['家人朋友', '居住生活', '工作', '学习成长']);

export function workingSetEnabled(env = process.env) {
  return env.TOMORROW_WORKING_SET === '1';
}

const clip = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, ITEM_CHARS);
const touched = (f) => Math.max(Number(f && f.lastRefreshedAt) || 0, Date.parse((f && f.updatedAt) || '') || 0, Date.parse((f && f.createdAt) || '') || 0);
const subjectOf = (f) => (f && typeof f.subject === 'string' && f.subject) || 'self';
const hash8 = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 16);

function factItems(list) {
  return list.slice().sort((a, b) => touched(b) - touched(a)).slice(0, PER_SLOT)
    .map((f) => ({ text: clip(f.text || f.content), ref: 'fact:' + String(f.factId || f.id || '') }))
    .filter((x) => x.text);
}

/**
 * @param {object} input
 * @param {object[]} [input.facts]     可注入的记忆事实（已过敏感/污染过滤）
 * @param {{name:string,dueText?:string,id?:string}[]} [input.tasks]  未完成任务（已按轻重排）
 * @param {{title:string,atText:string,id?:string}[]} [input.reminders] 将要响的提醒（按时间排）
 * @param {{title:string,id?:string}[]} [input.fired] 最近 24 小时已到点的提醒/通知
 * @param {number} [input.pendingCount] 待他确认的记忆候选/提问条数
 * @param {{text:string,ref?:string}[]} [input.evidence] 本轮系统已做成的事（刚记住、刚标完成…）
 */
export function buildWorkingSet({ facts = [], tasks = [], reminders = [], fired = [], pendingCount = 0, evidence = [], nowMs = Date.now() } = {}) {
  const fs = (Array.isArray(facts) ? facts : []).filter((f) => f && (f.text || f.content));
  const prefs = fs.filter((f) => subjectOf(f) !== 'agent' && (f.type === 'preference' || f.type === 'taboo'));
  const identity = fs.filter((f) => f.type !== 'preference' && f.type !== 'taboo' && subjectOf(f) !== 'agent' &&
    (subjectOf(f) !== 'self' || IDENTITY_THEMES.has(f.theme || f.topic)));
  const agent = fs.filter((f) => subjectOf(f) === 'agent');
  const slots = {
    identity: factItems(identity),
    commitments: [
      ...factItems(agent).slice(0, 1),
      ...(Array.isArray(reminders) ? reminders : []).slice(0, PER_SLOT)
        .map((r) => ({ text: clip((r.title || '提醒') + (r.atText ? '（' + r.atText + '提醒）' : '')), ref: 'event:' + String(r.id || '') })),
    ].slice(0, PER_SLOT),
    preferences: factItems(prefs),
    recent: [
      ...(Array.isArray(fired) ? fired : []).slice(0, 2).map((n) => ({ text: clip((n.title || '提醒') + '（已到点）'), ref: 'notif:' + String(n.id || '') })),
      ...factItems(fs.filter((f) => nowMs - touched(f) <= DAY_MS && touched(f) <= nowMs + 60e3)),
    ].slice(0, PER_SLOT),
    pending: [
      ...(Array.isArray(tasks) ? tasks : []).slice(0, PER_SLOT)
        .map((t) => ({ text: clip(t.name + (t.dueText ? '（' + t.dueText + '）' : '')), ref: 'task:' + String(t.id || '') })),
      ...(Number(pendingCount) > 0 ? [{ text: '还有 ' + Number(pendingCount) + ' 条等他确认', ref: 'pending:count' }] : []),
    ].slice(0, PER_SLOT + 1),
    evidence: (Array.isArray(evidence) ? evidence : []).slice(0, PER_SLOT)
      .map((e) => ({ text: clip(e && e.text), ref: String((e && e.ref) || 'turn') })).filter((x) => x.text),
  };
  for (const [key] of WORKING_SET_SLOTS) slots[key] = slots[key].filter((x) => x && x.text);
  const lines = WORKING_SET_SLOTS.map(([key, label]) => label + '：' + (slots[key].length ? slots[key].map((x) => x.text).join('；') : '无'));
  const text = [WORKING_SET_HEAD, ...lines, WORKING_SET_FOOT].join('\n');
  const hashes = Object.fromEntries(WORKING_SET_SLOTS.map(([key]) => [key, hash8(slots[key].map((x) => [x.ref, x.text]))]));
  return {
    version: WORKING_SET_VERSION,
    slots,
    text,
    hashes,
    counts: Object.fromEntries(WORKING_SET_SLOTS.map(([key]) => [key, slots[key].length])),
    hash: hash8(hashes),
  };
}
