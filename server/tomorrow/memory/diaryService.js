// 日记服务（cc 2026-12-09，对齐 Today「今天的每日记录 / 下次反思：今晚约 3 点」）（L3；纯函数见 memory/diary.js）。
// 存取复用事实库 profiles（kind=diary，profileId=diary:<业务日>；版本 CAS + 四哈希；导出/注销随事实库一起走）。
// 新旧口径：那天的原话（去掉已删的话、已删记忆对应的原话）算指纹——变了 = stale，整篇不展示、后台重写；
// 过去的日子缺了就补写，今天的日记距上次写超过 30 分钟且有新话才重写（防每轮调模型）。
import { createHash } from 'node:crypto';
import { createMemoryStore } from '../memory.js';
import { createMessageStore } from '../messageStore.js';
import { erasedBy } from './episodes.js';
import { businessDayKey, businessTimeZone } from '../businessDay.js';
import { roleComplete, roleConfig } from '../judge/roleModel.js';
import { diaryProfileId, groupByDay, diaryInput, diaryPrompt, parseDiary, DIARY_PROFILE_PREFIX } from './diary.js';
// 调度内核：日记是 memory.diary 作业（记忆车道，优先级低于维护/画像），统一开关 TOMORROW_MEMORY_DIARY / 超时 / 审计
import { runJob } from '../kernel/scheduler.js';

export function diaryEnabled(env = process.env) { return env.TOMORROW_MEMORY_DIARY !== '0'; }

const TODAY_REWRITE_GAP_MS = 30 * 60e3;
const BACKFILL_DAYS = 7; // 页面打开时最多回补最近 7 天
const PER_ENSURE = 3; // 一次最多排 3 篇，其余下次
const inflight = new Map();
const backoff = new Map();

// 指纹按那天全部原话算（不只是喂给模型的那段）；另存条数，好分辨「只是又说了新话」还是「删了话」
const fingerprint = (utterances) => createHash('sha256').update(JSON.stringify((utterances || []).map((u) => [u.at, u.text]))).digest('hex');

function timeOfZone(zone) {
  let f;
  try { f = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hour12: false }); } catch { f = null; }
  return (ms) => (f ? f.format(new Date(ms)) : new Date(ms).toISOString().slice(11, 16));
}

// 这个人每天说过的话（业务日分组；已删的话 messageStore 不给，已删记忆对应的原话按擦除指纹去掉）
export function diaryDays(actor, { store = createMemoryStore(), messages = createMessageStore(), zone = businessTimeZone() } = {}) {
  let episodes = [];
  try { episodes = messages.userEpisodes({ actor }); } catch { episodes = []; }
  let erasures = [];
  try { erasures = store.erasures(actor); } catch { erasures = []; }
  return groupByDay(episodes, (ms) => businessDayKey(ms, zone), (text) => erasedBy(text, erasures));
}

function profilesOf(store, actor) {
  const snap = store.profileSnapshot(actor);
  return snap.ok ? (snap.state.profiles || []).filter((p) => p.kind === 'diary') : [];
}

// 列表：最近 limit 天（有原话的日子），按日期倒序；stale 不给正文
export function listDiaries(actor, { store = createMemoryStore(), messages = createMessageStore(), limit = 14, zone = businessTimeZone() } = {}) {
  const days = diaryDays(actor, { store, messages, zone });
  const saved = new Map(profilesOf(store, actor).map((p) => [p.profileId, p]));
  const items = [...days.keys()].sort().reverse().slice(0, Math.max(1, Math.min(60, limit))).map((day) => {
    const utterances = days.get(day);
    const p = saved.get(diaryProfileId(day));
    const base = { day, utterances: utterances.length };
    if (!p) return { ...base, state: 'none' };
    if (p.generatedFrom?.fingerprints?.[0] !== fingerprint(utterances)) {
      // 只是之后又说了新话（之前那些一句没少）：照常给正文，标 behind，后台按节奏补写；删过话才整篇作废（交叉验证抓到：今天的日记聊一句就空 30 分钟）
      const n = Number(p.sourceCount) || 0;
      const onlyAdded = !p.deleted && !p.empty && p.text && n > 0 && utterances.length > n && fingerprint(utterances.slice(0, n)) === p.generatedFrom.fingerprints[0];
      if (!onlyAdded) return { ...base, state: 'stale', updatedAt: p.updatedAt };
      return { ...base, state: 'fresh', title: p.title || '', text: p.text, events: Array.isArray(p.events) ? p.events : [], updatedAt: p.updatedAt, behind: utterances.length - n };
    }
    if (p.deleted) return { ...base, state: 'deleted', updatedAt: p.updatedAt };
    if (p.empty || !p.text) return { ...base, state: 'empty', updatedAt: p.updatedAt };
    return { ...base, state: 'fresh', title: p.title || '', text: p.text, events: Array.isArray(p.events) ? p.events : [], updatedAt: p.updatedAt };
  });
  return { ok: true, items };
}

const versionOf = (store, actor, day) => profilesOf(store, actor).find((p) => p.profileId === diaryProfileId(day))?.version ?? 0;
// expectVersion：写之前读到的版本（模型写的那段时间里他删了这篇 → 版本变了 → saveProfile 冲突，不覆盖他的删除；交叉验证抓到）
function save(store, actor, day, utterances, body, now, expectVersion = versionOf(store, actor, day)) {
  const updatedAt = new Date(now).toISOString();
  return store.saveProfile(actor, {
    actor, profileId: diaryProfileId(day), kind: 'diary', schemaVersion: 'store-profile/1', version: expectVersion,
    updatedAt, generatedAt: updatedAt, expiresAt: null, state: 'model', day, sourceCount: utterances.length, ...body,
    generatedFrom: { sourceIds: ['day:' + day], fingerprints: [fingerprint(utterances)] },
  });
}

export async function refreshDiary(actor, day, { store = createMemoryStore(), messages = createMessageStore(), transport = roleComplete('memory_steward', process.env, { task: 'profile' }), now = Date.now(), signal, env = process.env, zone = businessTimeZone(env) } = {}) {
  if (!diaryEnabled(env)) return { ok: true, skipped: 'disabled' };
  const utterances = diaryDays(actor, { store, messages, zone }).get(day);
  if (!utterances || !utterances.length) return { ok: true, skipped: 'no_utterances' };
  const before = versionOf(store, actor, day);
  const reply = await transport({ messages: diaryPrompt(day, utterances, { timeOf: timeOfZone(zone) }), json: true, temperature: 0, signal });
  if (reply && reply.mocked) return { ok: true, skipped: 'model_not_enabled' };
  if (!reply || reply.ok === false) return { ok: false, code: reply?.code || 'model_unavailable' };
  let value; try { value = JSON.parse(reply.content || '{}'); } catch { return { ok: false, code: 'bad_json' }; }
  const parsed = parseDiary(value, utterances);
  // 那天确实没什么可写（全是「好的」「几点了」）：存一篇空的，免得每次打开都重写
  const r = save(store, actor, day, utterances, parsed ? { text: parsed.text, title: parsed.title, events: parsed.events } : { text: '', title: '', events: [], empty: true }, now, before);
  return r.ok || r.code !== 'conflict' ? r : { ok: true, skipped: 'changed_meanwhile' };
}

// 他在日记页删掉某天：留一条空的已删标记（同样的原话不再重写；那天后来又说了新话才会重新写）
export function deleteDiary(actor, day, { store = createMemoryStore(), messages = createMessageStore(), now = Date.now(), zone = businessTimeZone() } = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day || ''))) return { ok: false, code: 'invalid_input', message: '日期格式应为 YYYY-MM-DD' };
  const utterances = diaryDays(actor, { store, messages, zone }).get(day);
  if (!utterances) return { ok: false, code: 'not_found', message: '这一天没有日记' };
  const r = save(store, actor, day, utterances, { text: '', title: '', events: [], deleted: true }, now);
  return r.ok ? { ok: true, day } : r;
}

// 页面打开 / 夜间整理时调用：挑要写的日子在后台写（同一个人同时只跑一批），这次先返回要写哪些
export function ensureDiaries(actor, { store = createMemoryStore(), messages = createMessageStore(), now = Date.now(), env = process.env, transport = roleComplete('memory_steward', process.env, { task: 'profile' }), trigger = 'page', zone = businessTimeZone(env) } = {}) {
  if (!diaryEnabled(env)) return { ok: true, due: [] };
  if (inflight.has(actor)) return { ok: true, due: [], updating: true };
  if (now - (backoff.get(actor) || -Infinity) < TODAY_REWRITE_GAP_MS) return { ok: true, due: [] };
  const today = businessDayKey(now, zone);
  // 那天的原话全删光了：日记正文也清掉（只留空的已删标记），不留在记忆库/导出里（交叉验证抓到）
  try {
    const days = diaryDays(actor, { store, messages, zone });
    for (const p of profilesOf(store, actor)) {
      if (!p.day || days.has(p.day) || (!p.text && p.deleted)) continue;
      save(store, actor, p.day, [], { text: '', title: '', events: [], deleted: true }, now, p.version);
    }
  } catch { /* 清理失败下次再清 */ }
  const list = listDiaries(actor, { store, messages, limit: BACKFILL_DAYS, zone }).items;
  const saved = new Map(profilesOf(store, actor).map((p) => [p.profileId, p]));
  const due = list.filter((d) => {
    if (d.state === 'fresh' || d.state === 'deleted' || d.state === 'empty') return false;
    if (d.day !== today) return true;
    const p = saved.get(diaryProfileId(d.day));
    return !p || now - Date.parse(p.updatedAt) > TODAY_REWRITE_GAP_MS; // 今天：没写过，或距上次超过 30 分钟
  }).slice(0, PER_ENSURE).map((d) => d.day);
  if (!due.length) return { ok: true, due };
  const job = (async () => {
    let failed = false;
    for (const day of [...due]) {
      const r = await runJob('memory.diary', { actor, key: DIARY_PROFILE_PREFIX + day, trigger, env, timeoutMs: roleConfig('memory_steward', env, { task: 'profile' }).timeoutMs },
        (signal) => refreshDiary(actor, day, { store, messages, transport, now: Date.now(), env, signal, zone })).catch(() => null);
      if (!r || r.ok === false || r.skipped) { failed = true; if (r && r.ok === false) console.warn('[memory] diary unavailable:', r.code, r.message || ''); break; }
    }
    if (failed) backoff.set(actor, Date.now()); else backoff.delete(actor);
  })().finally(() => { if (inflight.get(actor) === job) inflight.delete(actor); });
  inflight.set(actor, job);
  return { ok: true, due: [...due], updating: true }; // 给调用方副本：后台循环还在读 due
}

// 测试用：等某人的后台日记跑完
export function diaryJob(actor) { return inflight.get(actor) || null; }
