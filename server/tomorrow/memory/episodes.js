// S2-② 情景记忆（cc 2026-12-07，对标 Today「记得你哪天说过什么」；思路取自 Graphiti 的 episode 层 + Mem0 多信号召回）。
//
// 为什么不是「抽成事实再确认」：记忆基准探针实测（真模型 pass^3）——顺口说的「周三面试了字节、感觉一般」
// 只会变成待确认候选，新开对话问「上周面试的哪家」0/3 答得上；「我从腾讯离职了」之后问在哪上班，3/3 仍答腾讯。
// 候选是模型的推断，要用户确认；而用户自己的原话是证据，不需要确认。这里检索的就是原话（带日期），
// 不改写、不推断，所以不会把推断当事实（与候选确认的权威模型不冲突）。
//
// 召回信号（纯函数、零 IO、零新依赖）：
//   ① 关键词：中文二字切分，按稀有度加权（「我的」「今天」这类到处都有的词几乎不加分）；
//   ② 关联扩展（一跳）：取最相关几条原话里的稀有词再搜一次（问「在哪上班」→ 命中「我在腾讯上班」→ 带出「从腾讯离职了」）；
//   ③ 时间窗：问「上周 / 这周 / 昨天…」→ 窗口内的原话全部入选（问「这周跑了几次」，「今天下雨没跑」没有关键词也要在）；
//   ④ 新近度：同分时新的优先。
// 输出按时间先后排，让模型看得出「先说在减肥、后来放弃了」的先后。

import { tokenizeCjkBigrams, erasureFingerprint } from '../memory.js';
import { businessTimeZone } from '../businessDay.js';
import { annotateRelativeDays } from '../relativeDayNote.js';

export const EPISODE_LIMIT = 16;
export const EPISODE_CHAR_CAP = 6000;
// 全量档（R1 基线 cc 2026-12-07）：原话总量放得下就全给、按时间排——与 S1「整段会话进窗口」同一思路，
// 检索只在放不下时才上场（关键词对不上的「17号回来」「我搬到海淀区了」此前就是这样漏掉的）。约 7k token，200k 窗口里很小。
export const EPISODE_ALL_CAP = 60000; // 干草堆实验（cc 2026-12-07）：12000 字时多跳 6/20，60000 字全量 18/18——检索档留给真放不下的时候
export function episodeAllCap(env = process.env) {
  const n = Number(env.TOMORROW_EPISODE_ALL_CAP);
  return Number.isFinite(n) && n >= 0 ? Math.min(Math.floor(n), 400000) : EPISODE_ALL_CAP;
}
// M2 检索注（gloss）的预热门槛（inf INF-01 修复）：原话总量到多少字才开始逐句写注。
// 注只进「检索档」的索引（情景原话放不下、或 memory_search 强制走检索档），历史小时用不上；
// 但若等历史长到放不下才从零写注，之前的话永远没有注。旧门槛 = episodeAllCap/2（默认 30000 字）——
// 实测真实历史（beta05 232 条/3888 字）永远达不到，messages.json 800 条消息 gloss=0，检索注成了死代码。
// 改成「提前预热」：默认 3000 字就开始写，跨进检索档时索引里已经有注；同时仍受全量档一半约束
// （allCap 被调小时门槛跟着提前，与检索档切换保持一致）。TOMORROW_MEMORY_GLOSS_MIN_CHARS 可调（调高省成本）。
export const EPISODE_GLOSS_MIN_CHARS = 3000;
export function episodeGlossMinChars(env = process.env) {
  const n = Number(env.TOMORROW_MEMORY_GLOSS_MIN_CHARS);
  return Number.isFinite(n) && n >= 0 ? Math.min(Math.floor(n), 2_000_000) : EPISODE_GLOSS_MIN_CHARS;
}
// 写注门槛：min(全量档一半, 预热门槛)。两处入口（glossUtterance / maintainMemory）共用同一口径。
export function glossGateChars(env = process.env) {
  return Math.min(episodeAllCap(env) / 2, episodeGlossMinChars(env));
}
export function shouldGlossHistory(episodes, env = process.env) {
  const total = (Array.isArray(episodes) ? episodes : [])
    .reduce((n, e) => n + String((e && e.text) || '').length, 0);
  return total >= glossGateChars(env);
}
const WINDOW_LIMIT = 30;
// 近期档：最近说的话不论关键词都带上（Letta 的 recall memory / Mem0 的 recent messages 同一思路）
export const EPISODE_RECENT_CHARS = 0;
const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const DAY = 864e5;

// 一律按业务时区（默认北京）算日子，不用机器本地时区——DSH 12-07 在 UTC-8 机器上抓到 dayTag 同类问题（feaade5）。
const FMT = new Map();
function zoneParts(ms, zone = businessTimeZone()) {
  let f = FMT.get(zone);
  if (!f) { f = new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }); FMT.set(zone, f); }
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const y = +p.year; const m = +p.month; const d = +p.day; const h = +p.hour % 24; const min = +p.minute;
  const offset = Date.UTC(y, m - 1, d, h, min) - Math.floor(ms / 60000) * 60000; // 业务时区相对 UTC 的偏移
  return { y, m, d, h, min, dow: new Date(Date.UTC(y, m - 1, d)).getUTCDay(), offset };
}
// 业务时区里 y-m-d（可越界，交给 Date.UTC 进位）那天 0 点的时间戳
function zoneMidnight(y, m, d, offset) { return Date.UTC(y, m - 1, d) - offset; }
function startOfDay(ms) { const z = zoneParts(ms); return zoneMidnight(z.y, z.m, z.d, z.offset); }
function mondayOf(ms) { const z = zoneParts(ms); return zoneMidnight(z.y, z.m, z.d + (z.dow === 0 ? -6 : 1 - z.dow), z.offset); }

// 问句里的时间窗 → [from, to)；没有 → null。只认明确的相对说法，不猜。
export function timeWindowOf(text, nowMs = Date.now()) {
  const t = String(text || '');
  const today = startOfDay(nowMs);
  const shiftDays = (ms, n) => ms + n * DAY; // 业务时区（北京）无夏令时
  const z = zoneParts(nowMs);
  if (/前天/.test(t)) return [shiftDays(today, -2), shiftDays(today, -1)];
  if (/昨天|昨晚|昨儿/.test(t)) return [shiftDays(today, -1), today];
  if (/上上周|上上个?星期|上上个?礼拜/.test(t)) { const m = mondayOf(nowMs); return [shiftDays(m, -14), shiftDays(m, -7)]; }
  if (/上周|上个?星期|上个?礼拜/.test(t)) { const m = mondayOf(nowMs); return [shiftDays(m, -7), m]; }
  if (/这周|本周|这个?星期|这个?礼拜/.test(t)) { const m = mondayOf(nowMs); return [m, shiftDays(m, 7)]; }
  const monthStart = (dm) => Date.UTC(z.y, z.m - 1 + dm, 1) - z.offset;
  if (/上个月/.test(t)) return [monthStart(-1), monthStart(0)];
  if (/这个月|本月/.test(t)) return [monthStart(0), monthStart(1)];
  if (/最近|这几天|这两天|前几天/.test(t)) return [shiftDays(today, -7), shiftDays(today, 1)];
  if (/今天|今晚/.test(t)) return [today, shiftDays(today, 1)];
  return null;
}

const tokensOf = (text) => [...new Set(tokenizeCjkBigrams(text).filter((w) => w.length >= 2))];
// 单字信号（低权）：「我现在住哪个区」与「我搬到海淀区了」没有一个二字词相同，只有「住」「区」这类单字能连上
const STOP_CHARS = new Set(Array.from('我你他她它的了是在吗呢吧啊呀哦哈有和就也都要不这那个么什一上下来去说过还很没会能想到把被给对让'));
const charsOf = (text) => [...new Set(Array.from(String(text || '')).filter((c) => /\p{Script=Han}/u.test(c) && !STOP_CHARS.has(c)))];

// 已删记忆的原话不捞（删除指纹见 memory.js erasureFingerprint）：
// 指纹片段有六成以上出现在这句原话里 → 视为同一件事，跳过。只看片段重合，不存也不比原文。
export function erasedBy(text, erasures = []) {
  if (!erasures.length) return false;
  const mine = new Set(erasureFingerprint(text));
  return erasures.some((grams) => grams.length >= 2 && grams.filter((g) => mine.has(g)).length >= Math.max(2, Math.ceil(grams.length * 0.6)));
}

export function selectEpisodes({ episodes = [], query = '', now = Date.now(), limit = EPISODE_LIMIT, charCap = EPISODE_CHAR_CAP, erasures = [], recentChars = EPISODE_RECENT_CHARS, allCap = episodeAllCap() } = {}) {
  const rows = (Array.isArray(episodes) ? episodes : [])
    .map((e) => ({ ...e, gloss: typeof e.gloss === 'string' ? e.gloss : '', at: typeof e.ts === 'number' ? e.ts : Date.parse(e.ts || ''), text: String(e.text || '').replace(/\s+/g, ' ').trim() }))
    .filter((e) => Number.isFinite(e.at) && e.at <= now && e.text && !erasedBy(e.text, erasures));
  if (!rows.length) return Object.assign([], { complete: true }); // 没有可用原话 = 全量（空），不算「放不下」（B3 据 complete 决定给不给查询工具）
  if (rows.reduce((n, r) => n + r.text.length, 0) <= allCap) {
    const all = rows.sort((a, b) => a.at - b.at).map(({ at, text, conversationId }) => ({ at, text, conversationId }));
    all.complete = true;
    return all;
  }
  // M2：检索注（gloss）和原文一起建索引；输出仍只给原文
  for (const r of rows) { const key = r.gloss ? r.text + ' ' + r.gloss : r.text; r.tokens = tokensOf(key); r.chars = charsOf(key); }
  const df = new Map();
  for (const r of rows) for (const w of [...r.tokens, ...r.chars]) df.set(w, (df.get(w) || 0) + 1);
  const n = rows.length;
  // 稀有度：出现在一半以上原话里的词不加分
  const idf = (w) => { const d = df.get(w) || 0; return d === 0 || d > Math.max(2, n / 2) ? 0 : Math.log(1 + n / d); };
  const scoreBy = (terms, weight, field = 'tokens') => {
    const set = new Map(terms.map((w) => [w, idf(w) * weight]).filter(([, v]) => v > 0));
    if (!set.size) return;
    for (const r of rows) { let s = 0; for (const w of r[field]) s += set.get(w) || 0; if (s > 0) r.score = (r.score || 0) + s; }
  };
  const qTokens = tokensOf(query);
  scoreBy(qTokens, 1);
  // 种子只认二字词命中（M2 cc 2026-12-08）：单字命中在大历史里遍地都是，拿它当种子会把线索带偏
  for (const r of rows) r.strong = r.score || 0;
  scoreBy(charsOf(query), 0.35, 'chars');
  const seeds = rows.filter((r) => r.strong > 0).sort((a, b) => b.strong - a.strong || b.at - a.at).slice(0, 3);
  // 关联扩展：取种子原话里、问句没有的稀有词，半权再搜一次
  const q = new Set(qTokens);
  const expand = [...new Set(seeds.flatMap((r) => r.tokens))].filter((w) => !q.has(w) && (df.get(w) || 0) <= Math.max(2, n / 5));
  scoreBy(expand, 0.5);
  // 事件线（M2）：同一件事的后续，按两条线串起来，排在只有单字命中的散句前面（tier 2）——
  //  ① 同会话接着说的话：种子前后 3 句、彼此相隔 2 小时内（「下周三去成都出差」→「17号回来。」零共同词）；
  //  ② 同一实体的后续：和种子共有一个极稀有的二字词（全历史里出现 ≤3 次，像「围巾」「税法」）的原话，
  //     跨会话也算（「想送条围巾」→ 两周后「围巾买好了」）。只看极稀有词，避免「今天」「工作」把无关的串进来。
  const veryRare = (w) => (df.get(w) || 0) <= 3 && (df.get(w) || 0) < n;
  for (const seed of seeds) {
    seed.tier = 2;
    const byTime = rows.filter((r) => r.conversationId === seed.conversationId).sort((a, b) => a.at - b.at);
    const i = byTime.indexOf(seed);
    for (let k = 1; k <= 3; k++) {
      for (const nb of [byTime[i - k], byTime[i + k]]) {
        if (nb && Math.abs(nb.at - seed.at) <= 2 * 3600e3) { nb.tier = 2; nb.score = Math.max(nb.score || 0, seed.strong * 0.6); }
      }
    }
    const rare = seed.tokens.filter(veryRare);
    if (!rare.length) continue;
    for (const r of rows) if (r !== seed && r.tokens.some((w) => rare.includes(w))) { r.tier = 2; r.score = Math.max(r.score || 0, seed.strong * 0.8); }
  }
  const picked = new Map();
  const window = timeWindowOf(query, now);
  if (window) {
    for (const r of rows.filter((x) => x.at >= window[0] && x.at < window[1]).sort((a, b) => b.at - a.at).slice(0, WINDOW_LIMIT)) picked.set(r, true);
  }
  if (recentChars > 0) {
    let n = 0;
    for (const r of [...rows].sort((a, b) => b.at - a.at)) { if (n + r.text.length > recentChars) break; n += r.text.length; picked.set(r, true); r.recent = true; }
  }
  // 关键词 / 扩展命中：另取至多 limit 条（时间窗入选的不占这个名额）
  let added = 0;
  const rank = (a, b) => (b.tier || 0) - (a.tier || 0) || (b.score || 0) - (a.score || 0) || b.at - a.at;
  for (const r of rows.filter((x) => x.score > 0 && !picked.has(x)).sort(rank)) {
    if (added >= limit) break;
    picked.set(r, true); added++;
  }
  const out = [];
  let used = 0;
  for (const r of [...picked.keys()].sort((a, b) => (b.recent ? 1 : 0) - (a.recent ? 1 : 0) || rank(a, b))) {
    if (used + r.text.length > charCap) continue;
    used += r.text.length;
    out.push(r);
  }
  return out.sort((a, b) => a.at - b.at).map(({ at, text, conversationId }) => ({ at, text, conversationId }));
}

// 他当时让 Tomorrow 办的事（取消/改时间/提醒我…）：办没办、现在什么状态，只有任务清单说了算。
// e2e 交叉验证（cc 2026-12-07）：全量档把旧命令「取消明天的面试」也塞进来，问「明天天气怎么样」，
// 模型顺嘴说「明天下午三点那个面试已经取消了」——无关、而且凭旧话断言办了。所以给这类原话打标，并在用法里禁止据此断言状态。
const TASK_OP_RE = /^(?:帮我|请|麻烦你?|给我)?(?:把[^，。！？]{1,20})?(?:取消|删掉|删除|删了|改到|改成|挪到|推到|推迟|提前到)|提醒我|(?:帮我|给我)(?:建|加|记|设)(?:个|一个)?(?:任务|提醒|待办|闹钟)/u;
export function isTaskOp(text) { return TASK_OP_RE.test(String(text || '').trim()); }

export function episodeStamp(ms) {
  const z = zoneParts(ms);
  return z.m + '月' + z.d + '日 ' + WEEK[z.dow] + ' ' + String(z.h).padStart(2, '0') + ':' + String(z.min).padStart(2, '0');
}

export function episodeContextText(selected) {
  if (!Array.isArray(selected) || !selected.length) return null;
  return (selected.complete
    ? '【他在别的对话里说过的话（他的原话，全部，按时间先后）】\n'
    : '【他在别的对话里说过的话（他的原话，按时间先后；系统按这一句检索出来的，不一定都相关）】\n') +
    selected.map((e) => '- [' + episodeStamp(e.at) + '] ' + annotateRelativeDays(e.text.slice(0, 300), e.at, businessTimeZone()) + (isTaskOp(e.text) ? '〔当时让我办的事，现在怎样以任务清单为准〕' : '')).join('\n') + '\n' +
    // 「只在相关时才用、别主动提」这句撤了（cc 2026-12-07 R1 r1e 交叉验证）：e2e 那次乱提旧事的根因在同会话历史（已由历史副本去毒修掉），
    // 不在这里；加了这句后模型把「我现在在做什么计划」和「现在在增肌」判成不相关，0/3。
    '用法：他问自己的近况、计划、习惯、经历时，这些原话就是答案来源（说「现在在增肌」就是他现在的计划），按最新的说法答。' +
    '标了〔当时让我办的事〕的只说明他当时这么吩咐过，不能据此说已经取消/改了/办了——任务现在什么状态只看任务清单。' +
    '他问起以前的事，按这些原话答，可以说「你12月3日说过…」；原话里的「今天/明天/后天/大后天/昨天/上周/下周」等相对说法都按方括号那天推算，原话后面已用「」注好具体日期（如「明天」= 12月7日 周一），直接用注好的日期，不要自己再推。' +
    '他问「今天/明天/几点」这类问题时，先按【当前时间】那行确定今天，再对原话里注好的日期：注好的日期就是今天就说今天，别自己往前/往后挪；说过的事和该办事的时间是两回事，别把「哪天说的」当成「事情发生在哪天」。' +
    '同一件事前后说法不一样，以后面的为准（先说在减肥、后来说放弃了 → 现在没在减肥；先说住院、后来说出院了 → 已经出院）；' +
    '和记忆条目冲突时，比记忆日期新的原话为准。这里没有、记忆里也没有的，就说没听你提过，别编。';
}
