import { createHash } from 'node:crypto';
import { readContrastDecision, dailyTaskCounts } from '../readModels/briefInputs.js';
import { presentContrastRow } from '../presentation/contrastRow.js';
import { morningOf, eveningOf, healthOf, briefDayFormatter, presentBriefBatch } from '../presentation/dailyBriefs.js';
import { savedResultFacts } from '../evidenceChain.js';
import { presentBrief } from '../presentation/brief.js';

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
export async function readBriefBatch(actor, stateHeader, { timeZone = 'Asia/Shanghai' } = {}) {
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
    const feed = await readTodayFeed(actor, stateHeader, {});
    if (feed.status !== 200) return { status: feed.status, body: { object: 'error', ...feed.body } };
    if (!Array.isArray(feed.body?.items)) throw new Error('invalid feed batch');
    const members = feed.body.items
      .filter(item => ['give_now', 'give_brief'].includes(item.decision) && item.suppressed !== true)
      .map(item => ({
        taskId: item.id, title: item.title, decision: item.decision,
        form: item.decision === 'give_brief' ? 'one' : item.presentationForm || item.judgment?.form || 'full',
        text: item.text, textBasis: item.textBasis,
        ...(item.textFallbackReason ? { textFallbackReason: item.textFallbackReason } : {}),
        brief: item.brief,
        internal: { reason: item.reason || '', reasons: item.judgment?.reasons || [] },
      }));
    const now = Date.now();
    const dayKey = calendar.format(now);
    const effectiveZone = calendar.resolvedOptions().timeZone;
    // Canonical member projection includes content, evidence, form and internal
    // inclusion basis. A new timestamp alone must not create a different batch.
    const digest = createHash('sha256').update(JSON.stringify([1, actor, dayKey, effectiveZone, members])).digest('hex');
    return { status: 200, body: {
      object: 'brief-batch', schemaVersion: 1, mode: 'rule', readOnly: true, scope: 'current_feed',
      timeZone: effectiveZone, dayKey, generatedAt: new Date(now).toISOString(),
      batch: presentBriefBatch({ id: 'brief-batch-' + digest, members }),
      ...(feed.body.truncation ? { sourceTruncation: feed.body.truncation } : {}),
    } };
  } catch {
    return { status: 503, body: { object: 'error', code: 'brief.batch_unavailable', message: '简报批次暂时无法读取，请重试' } };
  }
}
