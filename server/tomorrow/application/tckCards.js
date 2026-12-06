// TCK 今日卡生成主流程（应用服务 L4，任务 ⑩）。七刀对位：
//   采集 server/tck/sources（三源 collectFacts）→ 分类 classifyFacts（本文件：角色标注/去旧/去已完成/按时间排序）
//   → 判断 judge/cardTopics（规则硬闸：判断层屏蔽/压制项 + 用户禁忌 + 卡片反馈回避；再 AI 选题，经读取模型 readModels/tckGeneration L3 转交）
//   → 生成 generate/tckCard（AI 写卡 → 事实核对 → 闸门 → 打包；不过重写 1 次 → 规则模板卡）
//   → 存储 server/tck/store（指纹去重、归属人、每日上限、批次）→ 呈现（/api/tomorrow/tck/* + public/tck/today-tck.js）。
// 同步执行（单次约 5–15 秒）；同一 actor 同时只跑一个（进程内互斥），并发请求返回 409。
import { randomUUID } from 'node:crypto';
import { modelNowText, businessDayKey, businessTimeZone } from '../businessDay.js';
import { createProviderDispatch } from '../billing/providerDispatch.js';
import { tckModelPorts } from '../readModels/tckGeneration.js';
import { generateTckCards, starterCard } from '../generate/tckCard.js';
import { readTodayFeed } from './feed.js';
import { mergedTabooEntries } from './taboos.js';

export const MAX_FACT_AGE_DAYS = 14;
export const ASSISTANT_TEXT_MAX = 160;
export const EVENING_FROM_HOUR = 17;
const CLOSED_TASK = new Set(['done', 'completed', 'cancelled', 'canceled', 'archived', 'closed']);
const running = new Set();

const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) + '…' : t; };

/**
 * 分类刀（纯函数）：把三源原始 Fact 整理成判断层能直接用的素材。
 * - 对话：按角色加前缀（"用户："原话 / "助手："短摘——选题与写卡 prompt 据此区分"建议"与"决定"）；
 * - 去掉 14 天前的对话与记忆；去掉已完成/取消的任务；
 * - 按时间新→旧排序（判断层只看前 60 条）。
 */
export function classifyFacts(facts = [], { now = Date.now() } = {}) {
  const cutoff = now - MAX_FACT_AGE_DAYS * 86400e3;
  const out = [];
  for (const f of Array.isArray(facts) ? facts : []) {
    if (!f || typeof f.id !== 'string' || typeof f.text !== 'string' || !f.text.trim()) continue;
    const at = Date.parse(f.occurredAt);
    if (f.kind === 'task') {
      if (CLOSED_TASK.has(String(f.meta?.status || '').toLowerCase())) continue;
      out.push({ ...f, text: '任务：' + clip(f.text, 400) });
      continue;
    }
    if (Number.isFinite(at) && at < cutoff) continue;
    if (f.kind === 'qa') {
      const assistant = f.meta?.role === 'assistant';
      out.push({ ...f, kind: assistant ? 'qa_reply' : 'qa', text: (assistant ? '助手：' : '用户：') + clip(f.text, assistant ? ASSISTANT_TEXT_MAX : 400) });
      continue;
    }
    out.push({ ...f, text: clip(f.text, 400) });
  }
  return out.sort((a, b) => (Date.parse(b.occurredAt) || 0) - (Date.parse(a.occurredAt) || 0));
}

/** 早/晚两批（对齐 Today 早安/晚间两份简报）：业务时区 17 点起为 evening。 */
export function slotOf(ms = Date.now(), zone = businessTimeZone()) {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' }).format(new Date(ms)));
  return hour >= EVENING_FROM_HOUR ? 'evening' : 'morning';
}

async function judgeContext(actor, deps, store) {
  let feedItems = [], taboos = [], avoid = [], pins = [];
  try { const f = deps.feed ? await deps.feed(actor) : readTodayFeed(actor, null); feedItems = f?.status === 200 ? (f.body.items || []) : []; } catch {}
  try { taboos = (deps.taboos ? await deps.taboos(actor) : mergedTabooEntries(actor)).map((t) => t.text).filter(Boolean); } catch {}
  try { const fb = store.recentFeedback?.({ ownerId: actor }); avoid = fb?.ok ? fb.items.filter((x) => x.action !== 'useful') : []; } catch {}
  try { const p = store.pins?.({ ownerId: actor }); pins = p?.ok ? p.items.map(({ title, why }) => ({ title, why })) : []; } catch {}
  return { feedItems, taboos, avoid, pins, stats: { feedItems: feedItems.length, taboos: taboos.length, avoid: avoid.length, pins: pins.length } };
}

/** 运维留痕：写入卡片存储的运行记录 + 一行结构化日志（不含素材原文）。失败不影响生成。 */
function trace(store, actor, run) {
  try { store.logRun?.({ ownerId: actor, run }); } catch {}
  try { console.info('[tck.run] ' + JSON.stringify({ actor: String(actor).slice(0, 8) + '…', ...run, sourceRuns: undefined })); } catch {}
}

/**
 * 生成今日卡并入库。deps：{ collectFacts, store, generateCards, ports, now, env, auto, buildStarter }（测试注入）。
 * auto=true（页面自动触发）时尊重"简报暂停"：长期不看 → 423 tck.paused，不消耗次数；用户手动生成即恢复。
 * @returns {{status:number, body:object}}
 */
export async function generateTodayTckCards(actor, deps = {}) {
  const env = deps.env || process.env;
  const now = deps.now ?? Date.now();
  if (running.has(actor)) return { status: 409, body: { object: 'error', code: 'tck.generating', message: '正在生成，请稍候' } };
  const store = deps.store;
  const usage = store.usage({ ownerId: actor });
  if (!usage.ok) return { status: usage.status ?? 503, body: { object: 'error', code: usage.code ?? 'tck.store_error' } };
  if (usage.limit !== null && usage.used >= usage.limit) {
    return { status: 429, body: { object: 'error', code: 'tck.daily_limit', message: '今日卡片生成次数已达上限', quota: usage } };
  }
  if (deps.auto) {
    let eng = null;
    try { eng = store.engagement?.({ ownerId: actor }); } catch {}
    if (eng?.ok && eng.paused) return { status: 423, body: { object: 'error', code: 'tck.paused', message: '好几天没看今天页了，卡片已暂停；想看时点一下恢复', idleDays: eng.idleDays } };
  }
  running.add(actor);
  try {
    let collected;
    try { collected = await deps.collectFacts({ actor, now: new Date(now), env }); } catch { collected = { facts: [], sourceRuns: [] }; }
    const facts = classifyFacts(collected.facts, { now });
    const jobId = randomUUID().replace(/-/g, '').slice(0, 16);
    const day = businessDayKey(now);
    const slot = slotOf(now);
    const t0 = Date.now();
    if (!facts.length) {
      // 冷启动（对齐 Today 新用户今天页"我还在学习什么对你重要"）：不调模型，出一张固定"认识一下"卡。
      // 今天已有卡（包括这张）就不重复出：去重命中不计次。
      const s = await (deps.buildStarter || starterCard)({ id: 'card.tck.' + day + '.starter' });
      trace(store, actor, { jobId, ms: Date.now() - t0, topicBasis: 'starter', slot, topics: 0, cards: [{ ok: !!s?.ok, basis: 'starter' }], facts: 0, sourceRuns: [] });
      if (!s?.ok) return { status: 422, body: { object: 'error', code: 'tck.no_facts', message: '没有可用于生成卡片的素材（先聊两句再生成）', sourceRuns: collected.sourceRuns } };
      const meta = { why: '刚认识，先聊聊你最近在忙什么', kind: 'starter', basis: 'starter', factIds: [], slot };
      let saved;
      try { saved = store.save({ hash: s.hash, zip: s.zip, ownerId: actor, cardId: s.manifest?.id ?? null, title: '先认识一下', batchId: jobId, meta }); }
      catch { saved = { ok: false, status: 503, code: 'tck.store_error' }; }
      if (!saved.ok) return { status: saved.status ?? 503, body: { object: 'error', code: saved.code, message: saved.message, quota: saved.quota } };
      return { status: 200, body: { object: 'tckCards', dayKey: day, batchId: jobId, slot, items: [{ hash: s.hash, cardId: saved.record.cardId, title: saved.record.title, createdAt: saved.record.createdAt, meta }], topicBasis: 'starter', quota: saved.quota, sourceRuns: collected.sourceRuns } };
    }
    // 判断层硬闸输入：今日 feed 判定（屏蔽/压制/跳过）、用户禁忌、近 14 天卡片反馈（不想看/已处理）
    const ctx = await judgeContext(actor, deps, store);
    const generate = deps.generateCards || generateTckCards;
    const r = await generate({ ...(deps.ports || tckModelPorts()), facts, feedItems: ctx.feedItems, taboos: ctx.taboos, avoid: ctx.avoid, pins: ctx.pins, slot, nowText: modelNowText(now),
      dispatchFor: (phase) => createProviderDispatch({ actor, requestId: 'tck:' + jobId + ':' + phase, dimension: 'chat_runs', units: 1, env }),
      idFor: (t, i) => 'card.tck.' + day + '.' + i });
    const built = (r.cards || []).filter((c) => c.ok);
    trace(store, actor, { jobId, ms: Date.now() - t0, topicBasis: r.topicBasis || null, slot, model: r.model?.code || (r.model?.ok ? 'ok' : null),
      topics: (r.topics || []).length, cards: (r.cards || []).map((c) => ({ ok: !!c.ok, basis: c.basis || null, errors: (c.errors || []).map((e) => String(e).slice(0, 160)).slice(0, 3) })),
      facts: facts.length, gate: ctx.stats, sourceRuns: (collected.sourceRuns || []).map(({ name, ok, count, error }) => ({ name, ok, count, ...(error ? { error: String(error).slice(0, 120) } : {}) })) });
    if (!built.length) {
      const code = (r.topics || []).length ? 'tck.bundle_failed' : 'tck.no_topic';
      return { status: 422, body: { object: 'error', code, message: code === 'tck.no_topic' ? '今天没有值得提醒的事' : '卡片未通过检查', topicBasis: r.topicBasis, sourceRuns: collected.sourceRuns } };
    }
    const items = []; let quota = usage;
    for (const c of built) {
      const meta = { why: clip(c.topic?.why, 160), kind: c.topic?.kind || null, basis: c.basis, factIds: (c.topic?.factIds || []).slice(0, 10), slot, ...(c.topic?.taskId ? { taskId: String(c.topic.taskId) } : {}) };
      let saved;
      try { saved = store.save({ hash: c.hash, zip: c.zip, ownerId: actor, cardId: c.manifest?.id ?? null, title: clip(c.manifest?.name || c.topic?.title, 200), batchId: jobId, meta }); }
      catch { saved = { ok: false, status: 503, code: 'tck.store_error' }; }
      if (!saved.ok) { if (!items.length) return { status: saved.status ?? 503, body: { object: 'error', code: saved.code, message: saved.message, quota: saved.quota } }; break; }
      quota = saved.quota;
      items.push({ hash: c.hash, cardId: saved.record.cardId, title: saved.record.title, createdAt: saved.record.createdAt, meta });
    }
    return { status: 200, body: { object: 'tckCards', dayKey: day, batchId: jobId, slot, items, topicBasis: r.topicBasis, quota, sourceRuns: collected.sourceRuns } };
  } finally {
    running.delete(actor);
  }
}
