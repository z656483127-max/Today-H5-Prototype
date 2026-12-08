// 主控主动开口·影子编排（cc 2026-12-08，ENGINEERING-LIST A2）【L4】
// 推送巡检每人一轮之后（规则已判、已按规则发或不发），在内核 proactive.shadow 作业里让主控模型也判一次，
// 只把「模型怎么判 vs 规则实际怎么做」写进影子日志，不发送、不改任何用户数据。开关 TOMORROW_PROACTIVE_SHADOW=1（默认关）。
import { runJob } from '../kernel/scheduler.js';
import { listTasks } from './tasks.js';
import { agentTaskContextText } from './agentTasks.js';
import { createMessageStore } from '../messageStore.js';
import { judgeProactive, appendShadowLog } from '../readModels/proactiveShadow.js';

export const proactiveShadowEnabled = (env = process.env) => env.TOMORROW_PROACTIVE_SHADOW === '1';
const OPEN = /queued|pending|open|todo|scheduled|active/;

export function shadowInputs(actor, { now = Date.now(), tasks = null, messages = null, agentText = null } = {}) {
  let t = tasks;
  if (!t) { try { t = listTasks(actor, 100); } catch { t = []; } }
  const open = t.filter((x) => x && !/done|complete|cancel/.test(String(x.status) + String(x.disposition || '')) && (OPEN.test(String(x.status)) || x.dueAt))
    .sort((a, b) => (a.dueAt || Infinity) - (b.dueAt || Infinity)).slice(0, 8)
    .map((x) => '- ' + String(x.name || x.title || '').slice(0, 40) + (x.dueAt ? '（到期 ' + new Date(x.dueAt).toISOString() + (x.dueAt < now ? '，已过期' : '') + '）' : ''));
  let m = messages;
  if (!m) { try { const r = createMessageStore().list({ actor, limit: 6 }); m = r.ok ? r.items : []; } catch { m = []; } }
  const recent = m.slice(-6).map((x) => (x.role === 'user' ? '他' : '你') + '（' + x.ts + '）：' + String(x.text).replace(/\s+/g, ' ').slice(0, 80));
  let a = agentText;
  if (a == null) { try { a = agentTaskContextText(actor); } catch { a = ''; } }
  return { tasks: open.join('\n'), recent: recent.join('\n'), agentTasks: a || '' };
}

// 节流（复盘补）：巡检每 5 分钟一轮，没信号或输入没变就不调模型；输入没变最多每小时重判一次（时段会变）
export const SHADOW_REJUDGE_MS = 60 * 60 * 1000;
const lastSeen = new Map(); // actor → { key, at }
export function shadowSkipReason(actor, inputs, rule, now, seen = lastSeen) {
  if (!inputs.tasks && !inputs.recent && !inputs.agentTasks && !rule.sent && !rule.wouldPush) return 'no_signal';
  const key = JSON.stringify([inputs, rule.sent, rule.wouldPush, rule.skipped]);
  const prev = seen.get(actor);
  if (prev && prev.key === key && now - prev.at < SHADOW_REJUDGE_MS) return 'unchanged';
  seen.set(actor, { key, at: now });
  return null;
}

// 规则这轮实际怎么做（交叉验证 cc 2026-12-08 修：guardianTick 的 sent/skipped 是数组；判断层观察期（默认开）不真发，
// 「规则想发」在 observed[].wouldPush 里——原来一律记成 sent=0，A3 对比会全错）
export const ruleSummary = (r) => {
  const n = (v) => (Array.isArray(v) ? v.length : Number(v) || 0);
  const observed = (r && Array.isArray(r.observed)) ? r.observed : [];
  return {
    ok: !!(r && r.ok),
    skipped: r && typeof r.skipped === 'string' ? r.skipped : null,
    sent: n(r && (r.sent ?? r.delivered)),
    wouldPush: observed.filter((o) => o && o.wouldPush && !o.duplicate).length,
    dryRun: !!(r && r.dryRun),
    status: (r && r.deliveryStatus) || null,
  };
};

/** 推送巡检后调用：不等结果（后台），失败只少一条影子日志 */
export function shadowAfterTick(actor, ruleResult, { env = process.env, deps = {} } = {}) {
  if (!proactiveShadowEnabled(env)) return Promise.resolve({ ok: true, skipped: 'disabled' });
  return runJob('proactive.shadow', { actor, key: 'tick', busy: 'skip', trigger: 'push_tick', timeoutMs: 60000, env }, async (signal) => {
    const now = deps.now || Date.now();
    const inputs = shadowInputs(actor, { now, ...deps.inputs });
    const skip = shadowSkipReason(actor, inputs, ruleSummary(ruleResult), now, deps.seen);
    if (skip) return { ok: true, skipped: skip };
    const j = await judgeProactive(inputs, { env, complete: deps.complete, now, signal });
    const entry = { actor, at: new Date(now).toISOString(), rule: ruleSummary(ruleResult), model: j.ok ? j.decision : null, error: j.ok ? null : j.code, tokens: j.tokens || 0 };
    appendShadowLog(entry, deps.filePath ? { filePath: deps.filePath } : {});
    return { ok: j.ok, code: j.ok ? undefined : j.code };
  }).catch(() => ({ ok: false }));
}
