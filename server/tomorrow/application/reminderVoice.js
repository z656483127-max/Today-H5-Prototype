// 二总融合 M4 事件进主控（最小版，2026-12-19，docs/erzong/SPEC-01）——编排（L4）：
// 到点投递 tick 记下提醒之后，找出刚到点、还没问过主控的通知，经内核作业问一次主控，把结果挂到通知上
// （铃铛与系统推送读 voice.say；没有 voice 或 PASS/FALLBACK 时照原模板）。判定与模型调用在 readModels/reminderVoice。
// 开关 TOMORROW_REMINDER_VOICE=1（默认关）。
import { listNotifications, notificationOwners, annotateNotificationVoice } from '../workDeliveryStore.js';
import { reconcileNotifications } from './workDelivery.js';
import { ownerWorkingSetText } from '../chat/context.js';
import { runJob } from '../kernel/scheduler.js';
import { voiceGate, voiceForNotification, VOICE_TIMEOUT_MS, VOICE_MAX_PER_TICK } from '../readModels/reminderVoice.js';

export { voiceGate, parseVoice, voiceForNotification, VOICE_TIMEOUT_MS, VOICE_MAX_PER_TICK, VOICE_SAY_MAX } from '../readModels/reminderVoice.js';

const DAY_MS = 24 * 3600e3;

export function reminderVoiceEnabled(env = process.env) {
  return env.TOMORROW_REMINDER_VOICE === '1';
}

/**
 * 到点投递 tick 之后跑：找出刚到点、还没问过主控的通知，问一次、把结果挂到通知上（推送与铃铛都读 voice.say）。
 * 每 tick 最多 VOICE_MAX_PER_TICK 条，串行；任何失败只影响那一条的「补一句」，提醒本身已由投递 tick 记下。
 */
export async function voiceDueNotifications({ now = Date.now(), env = process.env, actors = null, complete = undefined, reconcile = reconcileNotifications, workingSetText = ownerWorkingSetText, timeoutMs = VOICE_TIMEOUT_MS, limit = VOICE_MAX_PER_TICK } = {}) {
  if (!reminderVoiceEnabled(env)) return { ok: true, skipped: 'off', asked: 0 };
  let owners;
  try { owners = Array.isArray(actors) ? actors : notificationOwners(env, { unreadOnly: true }); } catch { return { ok: false, asked: 0, code: 'voice.owners_unavailable' }; }
  const tally = { ok: true, asked: 0, say: 0, pass: 0, fallback: 0, errors: 0 };
  for (const owner of owners) {
    if (tally.asked >= limit) break;
    let items;
    try {
      // PolicyGate 前先收敛：删了/改期/完成的提醒这里已作废，不会被问
      const rec = reconcile(owner, { nowMs: now, env });
      if (!rec || rec.ok !== true) { tally.errors += 1; continue; }
      items = listNotifications(owner, { sinceMs: now - DAY_MS, limit: 20, env }).items;
    } catch { tally.errors += 1; continue; }
    for (const item of items) {
      if (tally.asked >= limit) break;
      if (voiceGate(item, now)) continue;
      tally.asked += 1;
      let ws = '';
      try { ws = workingSetText(owner, { nowMs: now }) || ''; } catch { ws = ''; }
      // 内核作业登记（proactive.voice，即时车道不排队）：预算不够/作业失败 → 模板兜底，提醒照发
      const job = await runJob('proactive.voice', { actor: owner, trigger: 'work_delivery', timeoutMs: timeoutMs + 1000, env },
        () => voiceForNotification(item, { actor: owner, workingSetText: ws, ...(complete ? { complete } : {}), timeoutMs }));
      const v = job && (job.decision === 'SAY' || job.decision === 'PASS' || job.decision === 'FALLBACK') ? job
        : { decision: 'FALLBACK', reason: String((job && (job.code || job.skipped)) || 'job_error').slice(0, 40), say: '', why: '', ms: 0 };
      tally[v.decision === 'SAY' ? 'say' : v.decision === 'PASS' ? 'pass' : 'fallback'] += 1;
      const w = annotateNotificationVoice(owner, item.id, { ...v, at: new Date(now).toISOString() }, { env });
      if (!w || w.ok !== true) tally.errors += 1;
    }
  }
  tally.ok = tally.errors === 0;
  return tally;
}
