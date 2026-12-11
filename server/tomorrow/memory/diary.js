// 日记（cc 2026-12-09，对齐 Today「今天的每日记录 / %s的日记 / 和我聊聊，日子会慢慢被记录下来」）【shared-contract，纯函数零依赖】
// 每天一篇：只从他那天自己说的话里写（原话是证据），不推断、不编；他删了某句话或删了某条记忆，那天的日记就作废重写。
// 存取在 memory/diaryService.js（事实库 profiles，kind=diary），模型调用经 judge/roleModel。
// 提示词文案已集中到 prompts/maintenance.js（文本逐字未改）。
import { DIARY_SYSTEM } from '../prompts/maintenance.js';

export const DIARY_PROFILE_PREFIX = 'diary:';
export const DIARY_MAX_UTTERANCES = 80;
export const DIARY_MAX_CHARS = 6000;
export const DIARY_TEXT_MAX = 300;
export const DIARY_EVENTS_MAX = 6;

export const diaryProfileId = (day) => DIARY_PROFILE_PREFIX + day;

// 原话按业务日分组（dayKeyOf 由调用方给：业务时区口径在 businessDay.js，DSH 管时间）；被删记忆的原话不进日记
export function groupByDay(episodes, dayKeyOf, erasedBy = () => false) {
  const days = new Map();
  for (const e of Array.isArray(episodes) ? episodes : []) {
    const text = String(e && e.text || '').trim();
    const at = Date.parse(e && (e.ts || e.at));
    if (!text || !Number.isFinite(at) || erasedBy(text)) continue;
    const day = dayKeyOf(at);
    if (!days.has(day)) days.set(day, []);
    days.get(day).push({ text, at });
  }
  for (const list of days.values()) list.sort((a, b) => a.at - b.at);
  return days;
}

// 写日记用的原话（按时间先后，最多 80 句 / 6000 字，超了留最近的）
export function diaryInput(utterances) {
  const list = (Array.isArray(utterances) ? utterances : []).slice(-DIARY_MAX_UTTERANCES);
  const out = [];
  let chars = 0;
  for (let i = list.length - 1; i >= 0; i--) {
    const t = String(list[i].text).slice(0, 300);
    if (chars + t.length > DIARY_MAX_CHARS) break;
    chars += t.length;
    out.unshift({ text: t, at: list[i].at });
  }
  return out;
}

const hhmm = (ms, zoneFmt) => (zoneFmt ? zoneFmt(ms) : new Date(ms).toISOString().slice(11, 16));

export function diaryPrompt(day, utterances, { timeOf = null } = {}) {
  const lines = diaryInput(utterances).map((u) => '[' + hhmm(u.at, timeOf) + '] ' + u.text).join('\n');
  return [
    { role: 'system', content: DIARY_SYSTEM },
    { role: 'user', content: '日期：' + day + '\n他这天说的话：\n' + lines },
  ];
}

// 二字片段（中文），给「事件得在原话里有出处」用
function bigrams(s) {
  const out = new Set();
  const t = String(s || '').replace(/[^\p{Script=Han}A-Za-z0-9]/gu, '');
  for (let i = 0; i + 1 < t.length; i++) out.add(t.slice(i, i + 2));
  return out;
}

// 校验：正文/标题限长；每件事至少有 2 个二字片段能在当天原话里找到（防编）——对不上的丢掉
export function parseDiary(value, utterances) {
  const v = value && typeof value === 'object' ? value : {};
  const text = typeof v.text === 'string' ? v.text.trim().slice(0, DIARY_TEXT_MAX) : '';
  if (!text) return null;
  const title = typeof v.title === 'string' ? v.title.trim().slice(0, 12) : '';
  const source = bigrams((Array.isArray(utterances) ? utterances : []).map((u) => u.text).join('\n'));
  const events = (Array.isArray(v.events) ? v.events : [])
    .filter((e) => typeof e === 'string' && e.trim())
    .map((e) => e.trim().slice(0, 30))
    .filter((e) => [...bigrams(e)].filter((g) => source.has(g)).length >= 2)
    .slice(0, DIARY_EVENTS_MAX);
  return { title, text, events };
}
