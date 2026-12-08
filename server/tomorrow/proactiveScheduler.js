// B1b #52 两方向主动调度（规则版，OWN）——纯函数快照：提问队列 + 推送队列 + 抑制表联动 + 节拍接口。
// 诚实口径：本模块只做"读时快照"，不实现守护循环——注释与输出 rule 均声明「有卡片调度器、无 user_state 守护」；
// 与 lib/scheduler 的 tick 挂钩预留（返回 tick 字段供未来守护循环消费），本批不启动任何定时器。
// 抑制表联动：suppressions 为屏蔽链（B1 6b.1 观测→标记→拦截→可查可改）第 3 步的拦截输出（topicKey 集合），
// 命中主题的推送不进队列、列入 suppressed（可查可改，绝不静默丢）。
export const SELECTION_STRATEGIES = Object.freeze(['none', 'model_priority', 'aged_fairness']);
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export function selectByStrategy(candidates, { strategy = 'none', now = Date.now(), limit = 1, maxWaitMs = WEEK_MS } = {}) {
  const count = Math.max(0, Math.trunc(limit));
  if (strategy !== 'aged_fairness' && strategy !== 'model_priority') return candidates.slice(0, count);
  const threshold = Number.isFinite(maxWaitMs) && maxWaitMs >= 0 ? maxWaitMs : WEEK_MS;
  const ranked = candidates.map((candidate) => {
    const queuedAt = typeof candidate.queuedAt === 'string' ? Date.parse(candidate.queuedAt) : candidate.queuedAt;
    const wait = Number.isFinite(queuedAt) && queuedAt <= now ? now - queuedAt : -1;
    const score = Number.isFinite(candidate.score) ? candidate.score : -Infinity;
    return { candidate, wait, score, overdue: wait >= threshold };
  });
  ranked.sort((a, b) => {
    if (strategy === 'model_priority') return b.score - a.score || 0;
    if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
    if (a.overdue && a.wait !== b.wait) return b.wait - a.wait;
    return b.score - a.score || b.wait - a.wait;
  });
  return ranked.slice(0, count).map(({ candidate }) => candidate);
}

export function buildProactiveSnapshot({ tasks = [], quotaCounts = [], suppressions = [], now = Date.now, strategy, maxWaitMs } = {}) {
  const nowVal = typeof now === 'function' ? now() : now;
  const nowMs = Number.isFinite(nowVal) ? nowVal : Date.now();
  const suppSet = new Set(Array.isArray(suppressions) ? suppressions : []);
  const candidates = [];
  const questionQueue = [];
  const suppressed = [];

  for (const t of Array.isArray(tasks) ? tasks : []) {
    if (!t || typeof t !== 'object') continue;
    // pending 时窗：deferred 未到期不调度；muted（禁忌）永不调度
    if (t.state === 'muted') continue;
    if (t.state === 'deferred' && t.deferredUntil && Date.parse(t.deferredUntil) > nowMs) continue;
    const entry = { type: 'push', taskId: typeof t.id === 'string' ? t.id : '', topicKey: t.topicKey || null, state: t.state || 'pending', at: new Date(nowMs).toISOString() };
    if (t.topicKey && suppSet.has(t.topicKey)) {
      suppressed.push({ type: 'shielded', taskId: entry.taskId, topicKey: t.topicKey, reason: '屏蔽链拦截（可查可改）' });
    } else {
      candidates.push({ entry, score: t.score, queuedAt: t.queuedAt ?? t.createdAt });
    }
  }

  for (const q of Array.isArray(quotaCounts) ? quotaCounts : []) {
    if (!q || typeof q !== 'object' || !(q.timesAsked > 0)) continue;
    questionQueue.push({
      type: 'ask',
      topicKey: q.key || null,
      topic: q.topic || '',
      timesAsked: q.timesAsked,
      phase: q.phase || 'accommodate',
      reason: q.phase === 'truth' ? ('第 ' + q.timesAsked + ' 次问同一主题：必须说真话') : '配额内：迎合适配形式',
    });
  }

  const pushQueue = selectByStrategy(candidates, { strategy, now: nowMs, maxWaitMs, limit: candidates.length }).map(({ entry }) => entry);
  const pending = pushQueue.length + questionQueue.length;
  return {
    object: 'proactiveSnapshot',
    rule: '调度演示（规则版）· 有卡片调度器、无 user_state 守护',
    pushQueue,
    questionQueue,
    suppressed,
    // 节拍接口预留：未来守护循环的 tick 从这里取；本批无定时器
    tick: { pending, nextEligibleAt: pending > 0 ? new Date(nowMs).toISOString() : null },
  };
}

// P1 接线（只加调用，不改判断语义）：Web Push 发送端点取"现在该推"条目用。
// 直接复用 buildProactiveSnapshot 的 pushQueue（muted 永不调度 / deferred 未到期不调度 / 屏蔽由调用方再拦一次）。
export function nowPushEntries(input = {}) {
  const snap = buildProactiveSnapshot(input);
  return { entries: snap.pushQueue, suppressed: snap.suppressed, tick: snap.tick };
}
