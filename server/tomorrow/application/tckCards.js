// TCK 今日卡应用服务（L4，任务 ⑨ 后端）：采集（collect/facts）→ 判断（judge/cardTopics，AI 选题）
// → 生成（generate/tckCard，AI 写卡+闸门+打包）→ 存储（tckStore）→ 呈现（接口返回卡列表/包）。
// 开关 TCK_CARD=1 才工作（路由层关=404 零读）。生成是后台任务：POST 立即返回 202，页面轮询 today。
// 每人每天生成次数上限 TCK_DAILY_LIMIT（默认 3，失败也计次，防刷模型）；同一人同一时间只跑一个任务。
import { randomUUID } from 'node:crypto';
import { businessDayKey, modelNowText } from '../businessDay.js';
import { createTckStore, dailyLimit, validHash } from '../tckStore.js';
import { collectFacts } from '../collect/facts/index.js';
import { readTodayFeed } from './feed.js';
import { createProviderDispatch } from '../billing/providerDispatch.js';
import { tckModelPorts } from '../readModels/tckGeneration.js';

export const tckEnabled = (env = process.env) => env.TCK_CARD === '1';
const running = new Map(); // actor -> { startedAt, jobId }
const lastError = new Map(); // actor -> { at, code }

function taskFacts(items) {
  return items.filter((i) => i && i.id).map((i) => ({ id: 'task:' + i.id, source: 'task', kind: 'task',
    text: '任务：' + [i.title, i.brief?.conclusion].filter(Boolean).join('——'), occurredAt: null, ref: { taskId: String(i.id) } }));
}

export function readTckToday(actor, { env = process.env, store = createTckStore(), now = Date.now() } = {}) {
  const day = businessDayKey(now);
  const r = store.today({ actor, day });
  if (!r.ok) return { status: 503, body: { ok: false, code: r.code, message: r.message } };
  const job = running.get(actor);
  return { status: 200, body: { ok: true, day, cards: r.cards, generatedAt: r.generatedAt, runs: r.runs, limit: dailyLimit(env),
    generating: !!job, ...(lastError.get(actor)?.day === day ? { lastError: lastError.get(actor).code } : {}) } };
}

export function readTckBundle(actor, hash, { store = createTckStore() } = {}) {
  if (!validHash(hash)) return { status: 404, body: { ok: false, code: 'tck.not_found' } };
  const r = store.bundle({ actor, hash });
  if (!r.ok) return { status: r.code === 'tck.storage_error' ? 503 : 404, body: { ok: false, code: r.code } };
  return { status: 200, zip: r.zip };
}

/** 后台生成。deps 可注入（测试）：generate / collect / feed / store。 */
export function startTckGeneration(actor, { env = process.env, now = Date.now(), store = createTckStore(), deps = {} } = {}) {
  if (running.has(actor)) return { status: 202, body: { ok: true, generating: true, already: true } };
  const day = businessDayKey(now);
  const limit = dailyLimit(env);
  const res = store.reserveRun({ actor, day, limit });
  if (!res.ok) return { status: res.code === 'tck.limit_exceeded' ? 429 : 503, body: { ok: false, code: res.code, message: res.message, limit } };
  const jobId = randomUUID();
  running.set(actor, { startedAt: now, jobId });
  lastError.delete(actor);
  const done = (async () => {
    try {
      const collect = deps.collect || collectFacts;
      const { facts, sourceRuns } = await collect({ actor, now: new Date(now), env });
      const feed = deps.feed ? await deps.feed(actor) : readTodayFeed(actor, null);
      const feedItems = feed?.status === 200 ? (feed.body.items || []) : [];
      const generate = deps.generate || (await import('../generate/tckCard.js')).generateTckCards;
      const ports = deps.ports || tckModelPorts();
      const r = await generate({ ...ports, facts: [...facts, ...taskFacts(feedItems)], feedItems, nowText: modelNowText(now),
        dispatchFor: (phase) => createProviderDispatch({ actor, requestId: 'tck:' + jobId + ':' + phase, dimension: 'chat_runs', units: 1, env }),
        idFor: (t, i) => 'card.' + day + '.' + i });
      const cards = r.cards.filter((c) => c.ok).map((c) => ({ hash: c.hash, zip: c.zip, title: c.topic.title, why: c.topic.why, kind: c.topic.kind, basis: c.basis, taskId: c.topic.taskId }));
      const saved = store.saveRun({ actor, day, cards });
      if (!saved.ok) lastError.set(actor, { day, code: saved.code });
      return { ok: saved.ok, topicBasis: r.topicBasis, sourceRuns, cards: cards.length };
    } catch (e) {
      lastError.set(actor, { day, code: 'tck.generate_failed' });
      return { ok: false, error: String(e?.message || e) };
    } finally { running.delete(actor); }
  })();
  return { status: 202, body: { ok: true, generating: true, jobId, runs: res.runs, limit }, done };
}
