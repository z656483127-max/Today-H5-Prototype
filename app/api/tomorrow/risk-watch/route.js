import { NextResponse } from 'next/server';
// 调度内核（AGENT-ROLES §6.3）：打开页面即调模型的洞察是 content.insight 作业（即时车道：预算闸/超时/审计；不过闸或超时 → 照旧回落规则）
import { runJob } from '@/server/tomorrow/kernel/scheduler';
import { ownerSession } from '@/server/tomorrow/ownerRead';
import { storeForOwner } from '@/server/tomorrow/application/persistence';
import { defaultFeedbackStore } from '@/server/tomorrow/feedback';
import { errorBody } from '@/server/tomorrow/errorEnvelope';
import { detectRisks, l3Profile, RISK_RULE, RISK_CONFIDENCE, RISK_DEFAULTS, RISK_MODEL_PATH_ENABLED, RISK_MODEL_DISABLED_REASON, L4_SUPPORTED } from '@/server/tomorrow/riskL3';

export const dynamic = 'force-dynamic';

// B3 #54 预判 L3 风险预警端点（规则版，只读，非 user_state）：
// GET readForOwner：硬触发规则（miss_due/stale_pending/unknown_outcome/overload）→ 风险清单；
//   每条 warning 必须有 evidence（可追溯）、advisory 恒 null（只给依据不给结论）、含「你怎么看？」；
//   L4 替他决策永不做（响应级 l4.supported=false；warning 内不出现任何 L4/结论字段）。
// B1C 契约映射（仅返回形状映射层，不动 riskL3 纯函数）：
// Muse 批1 形状数组 [{t,basis:[...]}] 以 muse 字段附加（顶层保持对象，旧字段兼容）。
// t 用风险中文标题（risk 枚举码映射），basis 由 evidence 逐条转可读字符串；advisory 恒 null 语义保留（只摆依据不下结论）。
const RISK_TITLE_MUSE = {
  miss_due: '有件事的延后窗口临近或已过',
  stale_pending: '完成的事还挂着没处置',
  unknown_outcome: '有件事的结果还没人知道',
  overload: '眼下待办堆得有点多',
};
// R7.1/D8：全景「值得留意的地方」只说人话 —— 不暴露内部字段名/内部 ID/时间戳/状态枚举。
// （warnings/evidence 旧字段保留供追溯；用户可见的 muse.basis 全部翻成自然语言。）
function humanClock(iso) {
  const ms = Date.parse(String(iso || ''));
  if (!Number.isFinite(ms)) return '';
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    return (p.month || '') + '月' + (p.day || '') + '日 ' + (p.hour || '00') + ':' + (p.minute || '00');
  } catch (_) { return ''; }
}
export function riskBasisString(e, titleOf) {
  if (typeof e === 'string') return e;
  if (!e || typeof e !== 'object') return '';
  // 时钟等内部度量不直接展示；只有 ageDays 翻成「已经悬置 N 天」。
  if (e.type === 'clock' && e.field !== 'ageDays') return '';
  const name = e.taskId ? (titleOf(e.taskId) || '有一件事') : '';
  const task = name ? '「' + name + '」' : '';
  switch (e.field) {
    case 'state': return task ? task + (e.value === 'deferred' ? ' 被延后了' : ' 的状态有变化') : '';
    case 'deferredUntil': { const when = humanClock(e.value); return task && when ? task + ' 的延后到 ' + when + ' 结束' : ''; }
    case 'createdAt': { const when = humanClock(e.value); return task && when ? task + ' 是 ' + when.slice(0, when.indexOf(' ') > -1 ? when.indexOf(' ') : when.length) + ' 记下的' : ''; }
    case 'disposition': return task ? task + (e.value === 'pending' ? ' 还没处置' : ' 已经处置过了') : '';
    case 'status': return task ? task + (e.value === 'needs_reconciliation' ? ' 的结果还没核对' : ' 的状态需要你核对一下') : '';
    case 'name': return ''; // 名称已在「…」里，不重复
    case 'ageDays': return '已经悬置 ' + Number(e.value || 0) + ' 天';
    case 'pendingCount': return '待处置的事现在有 ' + Number(e.value || 0) + ' 件';
    case 'threshold': return '你设的提醒线是 ' + Number(e.value || 0) + ' 件';
    default: return task ? task + ' 有一项情况需要你留意' : '';
  }
}
export function risksMuseItems(warnings, tasks = []) {
  const byId = new Map();
  for (const t of Array.isArray(tasks) ? tasks : []) if (t && typeof t.id === 'string') {
    byId.set(t.id, (t.result && typeof t.result.title === 'string' && t.result.title.trim()) || (typeof t.name === 'string' ? t.name.trim() : '') || '');
  }
  const titleOf = (id) => byId.get(id) || '';
  // 同一风险的重复依据去重，保持原顺序；去空。
  return (Array.isArray(warnings) ? warnings : []).map((w) => ({
    t: RISK_TITLE_MUSE[w && w.risk] || '有件事想请你看一眼',
    basis: [...new Set((w && Array.isArray(w.evidence) ? w.evidence : []).map((e) => riskBasisString(e, titleOf)).filter(Boolean))],
  })).filter((x) => x.basis.length > 0);
}

export async function GET(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const tasks = storeForOwner(session.actor).tasks.list({ limit: 500 }).filter((t) => t && t.taskType === 'plan');
  const taskStates = defaultFeedbackStore().listTaskStates({ actor: session.actor });
  const detected = detectRisks({ tasks, taskStates });
  if (!detected.ok) {
    return NextResponse.json(errorBody(detected.error.code, detected.error.message), { status: 400 });
  }
  // 模型路径：RISK_L3_MODEL=1 时推断（附加 modelReminders，不动规则基线 warnings）
  let modelReminders = [];
  let modelMode = 'rule';
  if (process.env.RISK_L3_MODEL === '1') {
    const text = tasks.map((t) => (t.description || '') + ' ' + ((t.result && t.result.title) || '')).join('\n').slice(0, 6000);
    const mp = await runJob('content.insight', { actor: session.actor, trigger: 'risk-watch', timeoutMs: 90e3 }, () => l3Profile({ text }));
    if (mp && mp.ok) {
      modelMode = mp.mode;
      if (mp.reminders && mp.reminders.length) modelReminders = mp.reminders;
    }
  }
  return Response.json({
    object: 'riskWatch',
    mode: 'rule',
    rule: RISK_RULE,
    model: { path: 'rule', enabled: RISK_MODEL_PATH_ENABLED, reason: RISK_MODEL_DISABLED_REASON },
    advisoryPolicy: detected.advisoryPolicy,
    confidence: RISK_CONFIDENCE,
    defaults: { ...RISK_DEFAULTS },
    warnings: detected.warnings,
    muse: risksMuseItems(detected.warnings, tasks),
    counts: detected.counts,
    empty: detected.warnings.length === 0,
    l4: { supported: L4_SUPPORTED, attempted: false, note: 'L4 替他决策永不做（B1:496/1433/1445）' },
    modelReminders,
    modelMode,
    now: detected.now,
  }, { headers: session.headers });
}
