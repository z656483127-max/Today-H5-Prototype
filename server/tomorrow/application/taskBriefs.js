import { createHash } from 'node:crypto';
import { readContrastDecision, dailyTaskCounts } from '../readModels/briefInputs.js';
import { presentContrastRow } from '../presentation/contrastRow.js';
import { morningOf, eveningOf, healthOf, briefDayFormatter, presentBriefBatch } from '../presentation/dailyBriefs.js';
import { savedResultFacts } from '../evidenceChain.js';
import { presentBrief } from '../presentation/brief.js';
import { analyzeTasks, hygieneSummary } from '../taskQuality.js';

export function briefOf(task) {
  return presentBrief(savedResultFacts(task));
}

export function tomorrowRowOf({ task, actor, prefs, fb, scene = 'work' }) {
  const decisionInputs = readContrastDecision({ task, actor, prefs, fb, scene });
  const row = presentContrastRow({ task, prefs, scene, decisionInputs });
  return { ...row, brief: briefOf(task) };
}

export function composeBriefs({ tasks = [], dayState = {}, nowText = Date.now(), calendar = briefDayFormatter(), enabled = null } = {}) {
  const { planned, done, pending } = dailyTaskCounts(tasks, nowText, calendar);
  return {
    morning: enabled?.morning===false?'':morningOf(planned),
    evening: enabled?.evening===false?'':eveningOf(done, pending),
    health: enabled?.health===false?'':healthOf(dayState),
  };
}


// 方式：消费当前账号 Feed 的最终可呈现集合；不另建准入或门禁。
// 类型：只读批次投影，非通知投递。时间：读取时重判，以用户日历日标识本批。
// 权重：禁提/屏蔽/延期等沿用 Feed；批次不复活旧成员。
// 呈现：保存成果与来源原样保留，理由只放 internal，不拼入摘要。
export async function readBriefBatch(actor, stateHeader, { timeZone = 'Asia/Shanghai', nowMs = Date.now() } = {}) {
  if (typeof actor !== 'string' || !actor.trim()) {
    return { status: 400, body: { object: 'error', code: 'brief.invalid_actor', message: '需要有效账号' } };
  }
  let calendar;
  try { calendar = briefDayFormatter(timeZone); }
  catch {
    return { status: 400, body: { object: 'error', code: 'demo.invalid_time_zone', message: '无效时区' } };
  }
  try {
    // Legacy composeBriefs imports remain pure. Only the explicit batch request
    // loads Feed's storage dependencies; no implicit model/provider is injected.
    const { readTodayFeed } = await import('./feed.js');
    const { storeForOwner } = await import('./persistence.js');
    const effectiveZone = calendar.resolvedOptions().timeZone;
    const now = Number(nowMs);
    const dayKey = calendar.format(now);
    // 同源（A5/G1）：今日 batch = Today 今日批次同一集合 —— view=today 且
    // createdAt 属于当前业务日（Asia/Shanghai）的可见成员；不再把所有历史日的
    // 可呈现卡片都算进「今天」。
    const feed = await readTodayFeed(actor, stateHeader, { history: true, view: 'today', timeZone: effectiveZone, now });
    if (feed.status !== 200) return { status: feed.status, body: { object: 'error', ...feed.body } };
    if (!Array.isArray(feed.body?.items)) throw new Error('invalid feed batch');
    const store = storeForOwner(actor);
    const stamp = (value) => {
      if (typeof value !== 'number' && typeof value !== 'string') return null;
      const n = typeof value === 'number' ? value : Date.parse(value);
      return Number.isFinite(n) && Math.abs(n) <= 8.64e15 ? n : null;
    };
    const todayItems = feed.body.items.filter(item => {
      if (item.suppressed === true) return false;
      const task = store.tasks.get(item.id);
      const created = stamp(Object.hasOwn(item, 'createdAt') ? item.createdAt : task?.createdAt);
      const due = stamp(task?.dueAt ?? item?.dueAt);
      // 精度来源：sqlite store 不映射 duePrecision；chat 任务把精度记在 result.duePrecision / dueFor。
      const duePrecision = task?.duePrecision ?? task?.result?.duePrecision ?? item?.duePrecision ?? null;
      const resultDueFor = stamp(task?.result?.dueFor);
      const createdToday = created !== null && calendar.format(created) === dayKey;
      // 明确到期日（非 guessed 推断）的任务：其到期日（按同一业务日/时区）必须落在 dayKey；
      // 否则不能算「今天的卡片」（V2 时区反例：LA/UTC 的 12-14 批次不得把 12-15 09:00Z 到期的任务算进今天）。
      // 估出来的截止（duePrecision='guessed'，且绑定同一 dueFor）不改变归属：今天创建、截止是推断的仍属今天。
      const precisionGuessed = duePrecision === 'guessed' && (resultDueFor === null || resultDueFor === due);
      const explicitDue = due !== null && !precisionGuessed;
      const dueToday = !explicitDue || calendar.format(due) === dayKey;
      return createdToday && dueToday;
    });
    const members = todayItems
      .filter(item => ['give_now', 'give_brief'].includes(item.decision))
      .map(item => ({
        taskId: item.id, title: item.title, decision: item.decision,
        form: item.decision === 'give_brief' ? 'one' : item.presentationForm || item.judgment?.form || 'full',
        text: item.text, textBasis: item.textBasis,
        ...(item.textFallbackReason ? { textFallbackReason: item.textFallbackReason } : {}),
        brief: item.brief,
        internal: { reason: item.reason || '', reasons: item.judgment?.reasons || [] },
      }))
      // 沿用既有有界 Feed 窗口契约（≤50）：今日成员不得比 feed 可见窗口多出旧任务。
      .slice(0, 50);
    // Canonical member projection includes content, evidence, form and internal
    // inclusion basis. A new timestamp alone must not create a different batch.
    const digest = createHash('sha256').update(JSON.stringify([1, actor, dayKey, effectiveZone, members])).digest('hex');
    const hygiene = hygieneSummary(analyzeTasks(store.tasks.list({ limit: -1 }), { now, timeZone: effectiveZone }));
    return { status: 200, body: {
      object: 'brief-batch', schemaVersion: 1, mode: 'rule', readOnly: true, scope: 'current_feed',
      timeZone: effectiveZone, dayKey, generatedAt: new Date(now).toISOString(),
      batch: presentBriefBatch({ id: 'brief-batch-' + digest, members }),
      // A5/G5：批次读口 additive 的任务质量提示（重复/冲突/测试/逾期；只报告，不自动合并）。
      ...(hygiene ? { hygiene } : {}),
      ...(feed.body.truncation ? { sourceTruncation: feed.body.truncation } : {}),
    } };
  } catch {
    return { status: 503, body: { object: 'error', code: 'brief.batch_unavailable', message: '简报批次暂时无法读取，请重试' } };
  }
}
