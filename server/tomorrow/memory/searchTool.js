// B3 记忆查询工具的执行器（cc 2026-12-08，对齐 Today L3-09「条目多了靠检索去找」）。只读、只查本人。
// 查三处：全局事实（FTS）、主题事实（词面）、别的对话里的原话（情景检索：关键词 + 事件线 + 检索注）。
// 删除尊重：已删记忆的原话不返回（删除指纹）；墓碑原话本来就不在 userEpisodes 里。
// 高敏：模型是因为他这轮问到才查的，按用户决定（v3 §8.1「当轮问到时随会话发出」）照常返回。
//
// W1 语义检索（2026-12-14）：新增异步入口 searchOwnerMemoryHybrid —— 在原有 FTS/词面/情景之上加「向量分路」：
//   query 向量 → 余弦 topK → 与词面（text 分路）用 RRF 融合（HYBRID_RECALL_WEIGHTS，只消费名次，不消费/不返回原始分数）。
//   原同步函数 searchOwnerMemory 保留（无 key/embed 失败/超时/开关关时 hybrid 逐字返回它的结果 = 纯 FTS 原行为）。
import { createMemoryStore, tokenizeCjkBigrams, currentAffirmedFacts } from '../memory.js';
import { createMessageStore } from '../messageStore.js';
import { selectEpisodes, episodeStamp } from './episodes.js';
import { normalizeTimeContext } from './timeContext.js';
import { businessDayKey } from '../businessDay.js';
import { rrfFuse, HYBRID_RECALL_WEIGHTS } from './fusion.js';
import { semanticRecall } from './semanticIndex.js';
import { conceptHitsFor, expandQuery, isPollutionFact } from './conceptLexicon.js';
import { readMemoryTopic, TOPIC_READ_MAX_BYTES } from './topicBrowse.js';
import { detectFactEpisodeConflicts, conflictNoteText } from './conflictReconcile.js';

// 概念分路 RRF 权重（只消费名次）：词面 1、向量 1、概念 0.85（概念只补位，原路优先）。
import { CONCEPT_RECALL_WEIGHTS } from './fusion.js';

const MAX_FACTS = 8;
const MAX_EPISODES = 10;
const MAX_CHARS = 2400;
const one = (t, n) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, n);

// 同步执行器（FTS + 词面 + 情景；可选 semanticHits：已由 hybrid 取好的语义 topK，按名次与词面 facts 做 RRF 并集）。
// 不传 semanticHits 时输出与旧版逐字一致（既有调用/测试/回退路径）。
export function searchOwnerMemory(actor, { query, topic, limit, maxBytes } = {}, { store = createMemoryStore(), messages = createMessageStore(), now = Date.now(), excludeConversationId = null, semanticHits = null } = {}) {
  // 2026-12-14 T1.2：按主题读（memory_search 的 topic 参数）——模型看目录后按主题翻，不依赖词面重合。
  const topicArg = one(topic, 40);
  if (topicArg) {
    const r = readMemoryTopic(actor, { topic: topicArg, limit, maxBytes: Number.isFinite(Number(maxBytes)) ? Number(maxBytes) : TOPIC_READ_MAX_BYTES, store, now });
    if (!r.ok) return { ok: false, code: r.code || 'invalid_input', message: r.message };
    return { ok: true, count: r.count, text: r.text, mode: 'topic', topic: r.topic, total: r.total, truncated: r.truncated, bytes: r.bytes, factIds: r.factIds };
  }
  const q = one(query, 200);
  if (!q) return { ok: false, code: 'invalid_input', message: '要给 query（关键词）或 topic（主题名，可先 list_memory_topics）' };
  const terms = new Set(tokenizeCjkBigrams(q).filter((w) => w.length >= 2));
  // P1-2 日期检索（「昨天聊了什么 / 12月3号说过啥」）：问题里带确定日期 → 按业务日补回当天的事实与原话，
  // 不再只靠词面重合（问「昨天聊了什么」几乎没有检索词，靠日期定位）。
  const dayHit = normalizeTimeContext(q, { anchorAt: now });
  const dayKey = dayHit.status === 'resolved' && dayHit.date ? dayHit.date : null;
  const lines = [];
  // ① 事实：全局 FTS + 主题词面（只要真有词面重合的）
  const facts = [];
  try {
    const found = store.search({ actor, scope: 'global', q, limit: 12 });
    if (found.ok) facts.push(...found.items);
    const snap = store.profileSnapshot(actor);
    if (snap.ok) facts.push(...snap.state.facts.filter((f) => f.scope === 'theme' && (f.expiresAt == null || f.expiresAt > now)));
  } catch (_) { /* 事实读失败只少一类结果 */ }
  const seen = new Set();
  if (dayKey) {
    try {
      // 日期定位同口径：全局 + 主题 + 任务的事实都算（此前只看 global，主题记忆的日期问不到）
      let dayFacts = null;
      try {
        const snap = store.profileSnapshot(actor);
        if (snap && snap.ok === true && Array.isArray(snap.state && snap.state.facts)) dayFacts = snap.state.facts;
      } catch { dayFacts = null; }
      if (!Array.isArray(dayFacts)) {
        const all = store.list({ actor, scope: 'global' });
        dayFacts = all && all.ok ? all.items : [];
      }
      {
        for (const f of currentAffirmedFacts(dayFacts)) {
          if (seen.has(f.factId) || f.type === 'taboo' || (f.expiresAt != null && f.expiresAt <= now) || isPollutionFact(f)) continue;
          const at = Date.parse(f.createdAt || '');
          if (!Number.isFinite(at) || businessDayKey(at) !== dayKey) continue;
          seen.add(f.factId);
          lines.push('- [记忆·' + dayKey + '] ' + one(f.text, 200));
          if (seen.size >= MAX_FACTS) break;
        }
      }
    } catch (_) { /* 日期补回失败只少一类结果 */ }
  }
  // 词面分路：原口径（真有词面重合才收；顺序即旧版顺序）。
  const lexical = [];
  for (const f of currentAffirmedFacts(facts)) {
    if (seen.has(f.factId) || f.type === 'taboo' || (f.expiresAt != null && f.expiresAt <= now) || isPollutionFact(f)) continue;
    if (!tokenizeCjkBigrams(f.text).some((w) => terms.has(w))) continue;
    lexical.push(f);
    if (lexical.length >= MAX_FACTS) break;
  }
  // 语义分路（可选）：只认 active 的本人事实（调用方取好的当前候选），去重后与词面分路做 RRF（只消费名次）。
  let semanticFacts = [];
  if (Array.isArray(semanticHits) && semanticHits.length) {
    for (const f of currentAffirmedFacts(semanticHits)) {
      if (!f || seen.has(f.factId) || f.type === 'taboo' || (f.expiresAt != null && f.expiresAt <= now) || isPollutionFact(f)) continue;
      if (semanticFacts.some((x) => x.factId === f.factId)) continue;
      semanticFacts.push(f);
      if (semanticFacts.length >= MAX_FACTS) break;
    }
  }
  // 概念/同义分路（2026-12-14 T1.1，零模型零 key）：问句触发概念词表 → 在 text ∪ key ∪ tags ∪ topic 上按命中词长度加权；
  // 与词面/语义分路做 RRF（只消费名次；原路优先、概念补位）。噪音问句不触发 → 结果与旧版一致。
  let conceptFacts = [];
  let conceptMeta = null;
  if (process.env.TOMORROW_MEMORY_CONCEPT !== '0') {
    const exp = expandQuery(q);
    if (exp.triggered) {
      const pool = [];
      try {
        const snap = store.profileSnapshot(actor);
        if (snap && snap.ok === true && snap.state && Array.isArray(snap.state.facts)) {
          for (const f of currentAffirmedFacts(snap.state.facts)) {
            if (!f || f.type === 'taboo' || (f.expiresAt != null && f.expiresAt <= now) || isPollutionFact(f)) continue;
            pool.push(f);
          }
        }
      } catch (_) { /* 概念候选读失败 → 只走原路 */ }
      if (!pool.length) pool.push(...currentAffirmedFacts(facts).filter((f) => f && f.type !== 'taboo' && !isPollutionFact(f)));
      const seenP = new Set();
      const cand = pool.filter((f) => f && f.factId && !seenP.has(f.factId) && seenP.add(f.factId));
      const hits = conceptHitsFor(cand, q, { topK: MAX_FACTS });
      conceptFacts = hits.items.map((f) => f).filter((f) => f && f.factId);
      conceptMeta = { triggered: true, groups: hits.groups, labels: hits.labels, count: conceptFacts.length };
    } else {
      conceptMeta = { triggered: false, groups: [], labels: [], count: 0 };
    }
  }
  // 融合：只传名次（数组顺序），RRF 权重 HYBRID_RECALL_WEIGHTS = { text:1, vector:1 }；
  // 没有语义命中时等价于词面原顺序（单分路 RRF 保持原排名）。
  const branches = [{ id: 'text', items: lexical }];
  if (semanticFacts.length) branches.push({ id: 'vector', items: semanticFacts });
  if (conceptFacts.length) branches.push({ id: 'concept', items: conceptFacts });
  const ordered = branches.length > 1
    ? rrfFuse(branches, { weights: CONCEPT_RECALL_WEIGHTS })
    : lexical;
  /* 2026-12-14 P0-B：原话 vs 事实按时间线对账（只读）：过时的原话/事实标注「已被更新的 X 更正」，并附冲突提示；
     避免模型把 12-10 的旧原话（杭州/拿铁）当现状、与较新的记忆/原话互相打架。 */
  let conflictInfo = null;
  let allEpisodes = [];
  if (process.env.TOMORROW_MEMORY_CONFLICT !== '0') {
    try {
      allEpisodes = messages.userEpisodes({ actor, ...(excludeConversationId ? { excludeConversationId } : {}) });
      const snapC = store.profileSnapshot(actor);
      const allFacts = snapC && snapC.ok && snapC.state && Array.isArray(snapC.state.facts)
        ? snapC.state.facts.filter((f) => f && (f.subject || 'self') === 'self') : [];
      conflictInfo = detectFactEpisodeConflicts(allFacts, allEpisodes, { now });
    } catch (_) { conflictInfo = null; }
  }
  const staleEp = new Map(); const staleFact = new Map();
  for (const c of (conflictInfo && conflictInfo.conflicts) || []) {
    for (const e of c.staleEpisodes || []) staleEp.set(String(e.ts || '') + '|' + String(e.text || '').slice(0, 80), c.currentValue);
    for (const f of c.staleFacts || []) staleFact.set(f.factId, c.currentValue);
  }
  for (const f of ordered) {
    if (seen.has(f.factId) || f.type === 'taboo' || (f.expiresAt != null && f.expiresAt <= now) || isPollutionFact(f)) continue;
    seen.add(f.factId);
    lines.push('- [记忆' + (f.theme ? '·' + one(f.theme, 12) : '') + '] ' + one(f.text, 200)
      + (staleFact.has(f.factId) ? '（较旧，已被更新的「' + staleFact.get(f.factId) + '」更正；以新的为准）' : ''));
    if (seen.size >= MAX_FACTS) break;
  }
  // ② 原话：强制走检索档（allCap 0），按时间先后
  let eps = [];
  try {
    const all = allEpisodes.length ? allEpisodes : messages.userEpisodes({ actor, ...(excludeConversationId ? { excludeConversationId } : {}) }); // 本对话已在上下文里，不重复
    const erasures = store.erasures(actor);
    eps = selectEpisodes({ episodes: all, query: q, now, erasures, allCap: 0, limit: MAX_EPISODES });
    if (dayKey && !eps.length) {
      // 日期定位：把当天说过的话（业务日）按时间补回；只取最近 MAX_EPISODES 条。
      const dayEps = all.filter((e) => e && businessDayKey(Date.parse(e.at) || 0) === dayKey).slice(-MAX_EPISODES);
      for (const e of dayEps) lines.push('- [' + episodeStamp(e.at) + ' 他说] ' + one(e.text, 200));
      eps = [];
    }
  } catch (_) { eps = []; }
  for (const e of eps.slice(-MAX_EPISODES)) {
    const staleTo = staleEp.get(String(e.ts || e.at || '') + '|' + String(e.text || '').slice(0, 80));
    lines.push('- [' + episodeStamp(e.at) + ' 他说] ' + one(e.text, 200) + (staleTo ? '（较早说法，已被更新的「' + staleTo + '」更正；以新的为准）' : ''));
  }
  let text = '';
  for (const l of lines) { if (text.length + l.length + 1 > MAX_CHARS) break; text += (text ? '\n' : '') + l; }
  // P0-A：结果里明确告诉模型「能答就直接答、同一参数不必再查」——减少拿到答案后还反复 memory_search 的空转。
  // 冲突提示（≤~760 字）附在末尾；仅当存在事实/原话冲突时出现（无冲突时与之前输出一致）。
  const conflictText = conflictInfo ? conflictNoteText(conflictInfo) : '';
  const tail = '\n（以上是已有记忆/原话；能回答就直接据此作答，同一句/同一参数不必再查。）';
  const result = { ok: true, count: lines.length, text: text ? '查到这些（带日期的是他的原话，同一件事以较新的为准）：\n' + text + (conflictText ? '\n' + conflictText : '') + tail : (conflictText ? conflictText + tail : '') };
  if (conflictText) {
    result.conflict = { used: true, count: conflictInfo.conflicts.length, domains: conflictInfo.conflicts.map((c) => c.domain) };
  }
  // 只增字段（带 semanticHits 调用时才有）：给模型/日志看「语义分路用没用、并入几条」，不含任何分数。
  if (Array.isArray(semanticHits)) result.semantic = { used: semanticFacts.length > 0, count: semanticFacts.length };
  if (conceptMeta) result.concept = { used: conceptFacts.length > 0, count: conceptFacts.length, triggered: conceptMeta.triggered, groups: conceptMeta.groups };
  return result;
}

// 混合检索（async）：语义分路在 searchTool 内完成 —— 收集本人当前生效的全局+主题事实 → 懒同步索引 → 问句 embedding →
// 余弦 topK → 交给 searchOwnerMemory 做 RRF 并集。无 key/embed 失败/超时/开关关 → 原样返回同步 FTS 结果（fail-open，不抛）。
// opts 同 searchOwnerMemory，另可注入 embed（测试 fake）/ semanticRecall 配置（topK、minScore、filePath 等）。
export async function searchOwnerMemoryHybrid(actor, args = {}, opts = {}) {
  const base = searchOwnerMemory(actor, args, opts);
  if (!base.ok) return base;
  try {
    const now = Number.isFinite(opts.now) ? opts.now : Date.now();
    const store = opts.store || createMemoryStore();
    const q = one(args && args.query, 200);
    if (!q) return base;
    // 候选范围与词面分路同口径：全局（list 已按可见性过滤）+ 主题（profileSnapshot 里未过期的）；active 事实由 currentAffirmedFacts 判定。
    const candidates = [];
    try {
      const g = store.list({ actor, scope: 'global' });
      if (g && g.ok === true && Array.isArray(g.items)) candidates.push(...g.items);
    } catch (_) { /* 全局读失败只少语义候选 */ }
    try {
      const snap = store.profileSnapshot(actor);
      if (snap && snap.ok === true && snap.state && Array.isArray(snap.state.facts)) {
        candidates.push(...snap.state.facts.filter((f) => f && f.scope === 'theme' && (f.expiresAt == null || f.expiresAt > now)));
      }
    } catch (_) { /* 主题读失败只少语义候选 */ }
    const active = currentAffirmedFacts(candidates).filter((f) => f.type !== 'taboo' && (f.expiresAt == null || f.expiresAt > now));
    const seen = new Set();
    const unique = active.filter((f) => f && f.factId && !seen.has(f.factId) && seen.add(f.factId));
    const sem = await semanticRecall({
      actor, query: q, facts: unique, now,
      ...(opts.embed ? { embed: opts.embed } : {}),
      ...(opts.env ? { env: opts.env } : {}),
      ...(opts.filePath ? { filePath: opts.filePath } : {}),
      ...(opts.topK != null ? { topK: opts.topK } : {}),
      ...(opts.minScore != null ? { minScore: opts.minScore } : {}),
      ...(opts.timeoutMs != null ? { timeoutMs: opts.timeoutMs } : {}),
      ...(opts.maxEntriesPerOwner != null ? { maxEntriesPerOwner: opts.maxEntriesPerOwner } : {}),
      ...(opts.batchSize != null ? { batchSize: opts.batchSize } : {}),
    });
    if (!sem.ok || !Array.isArray(sem.items) || !sem.items.length) {
      return { ...base, semantic: { used: false, count: 0, ...(sem.code ? { code: sem.code } : {}) } };
    }
    const fused = searchOwnerMemory(actor, args, { ...opts, semanticHits: sem.items });
    return { ...fused, semantic: { used: true, count: fused.semantic ? fused.semantic.count : 0 } };
  } catch (_) {
    return base; // 任何意外都退回纯 FTS 原行为
  }
}
