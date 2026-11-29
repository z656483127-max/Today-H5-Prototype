import { NextResponse } from 'next/server';
import { readForOwner, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { store } from '@/server/store';
import { defaultFeedbackStore } from '@/server/tomorrow/feedback';
import { CONTEXTS } from '@/server/tomorrow/contextDecision';
import { tomorrowRowOf } from '@/server/tomorrow/modeContrast';
import { topicKey, topicTextOfTask } from '@/server/tomorrow/feedbackShadow';
import { errorBody } from '@/server/tomorrow/errorEnvelope';
import {
  DELIVERY_STATES,
  DELIVERY_STATE_LABEL,
  DELIVERY_FORMS,
  DELIVERY_FORM_LABEL,
  mapDecisionToState,
  transition,
  createDeliveryStore,
} from '@/server/tomorrow/deliveryStates';
import { applySuppressionChain, createSuppressionStore } from '@/server/tomorrow/suppression';

export const dynamic = 'force-dynamic';

// B1b #51 九态投递端点（规则版，非 user_state）
// GET  readForOwner：按 feed 同链（modeContrast.tomorrowRowOf 复用同一决策链）输出九态化视图 {state, form, reason}；
//      叠加屏蔽链（#62）与持久化投递记录（016 预留表的 JSON 域实现）；标注「九态演示（规则版）」。
// POST ownerWriteSession：显式状态转移（九态状态机），非法转移 409、缺理由 400、任务不存在 404；
//      写的是投递记录（不改 feed 决策、不改任务处置）。
const RULE = '九态演示（规则版）· 按 feed 同链（不改变 feed 决策）';
const STATE_OPTIONS = DELIVERY_STATES.map((k) => ({ key: k, label: DELIVERY_STATE_LABEL[k] }));
const FORM_OPTIONS = DELIVERY_FORMS.map((k) => ({ key: k, label: DELIVERY_FORM_LABEL[k] }));
const NON_DELIVERABLE = ['suppressed', 'no_delivery', 'canceled', 'quarantined', 'unknown'];

function sceneOf(request) {
  const raw = String(request.headers.get('x-tomorrow-context') || '').trim().toLowerCase();
  return CONTEXTS.includes(raw) ? raw : 'work';
}
function themeOfTask(task) {
  try {
    return topicKey(topicTextOfTask(task));
  } catch {
    return null;
  }
}
function baseStateOf(task, { actor, prefs, fb, scene }) {
  const row = tomorrowRowOf({ task, actor, prefs, fb, scene });
  const mapped = mapDecisionToState(row.decision, { reason: row.reason });
  if (!mapped.ok) return { ok: false, row, error: mapped.error };
  return { ok: true, row, state: mapped.state, label: mapped.label, form: mapped.form, mapping: mapped };
}

export function GET(request) {
  return readForOwner(request, (actor) => {
    const scene = sceneOf(request);
    const prefs = store.explicitPrefs.listByOwner(actor);
    const fb = defaultFeedbackStore();
    const tasks = store.tasks.list({ limit: 50 }).filter((t) => t.taskType === 'plan' && t.result && t.result.title);
    const deliveryStore = createDeliveryStore();
    const persisted = new Map(deliveryStore.list(actor).map((r) => [r.taskId, r]));
    const suppressionRules = createSuppressionStore().list(actor, { includeRevoked: false }).active;

    const base = [];
    for (const task of tasks) {
      const b = baseStateOf(task, { actor, prefs, fb, scene });
      if (!b.ok) {
        base.push({ id: task.id, title: task.name, theme: themeOfTask(task), decision: null, state: 'unknown', label: 'unknown', form: null, reason: '状态映射失败：' + (b.error && b.error.message), deliverable: false, persisted: false });
        continue;
      }
      base.push({
        id: task.id,
        title: task.name,
        theme: themeOfTask(task),
        decision: b.row.decision,
        state: b.state,
        label: b.label,
        form: b.form,
        mappedForm: b.mapping.form,
        selectedForm: b.row.form || null,
        formLabel: b.form ? DELIVERY_FORM_LABEL[b.form] || b.mapping.formLabel || b.form : null,
        reason: b.row.reason,
        deliverable: !NON_DELIVERABLE.includes(b.state),
        persisted: false,
      });
    }
    // #62 屏蔽链（第 3 步拦截 + 第 4 步可查可改）：只标注，不删除
    const chained = applySuppressionChain(base, suppressionRules);
    // 持久化投递记录覆盖（显式转移优先于计算态）
    let persistedCount = 0;
    const items = chained.items.map((it) => {
      const rec = persisted.get(it.id);
      if (!rec) return it;
      persistedCount += 1;
      return {
        ...it,
        state: rec.state,
        label: rec.label || rec.state,
        form: rec.form === null ? it.form : rec.form,
        reason: rec.reason || it.reason,
        persisted: true,
        persistedAt: rec.updatedAt,
        deliverable: !NON_DELIVERABLE.includes(rec.state),
      };
    });
    const counts = { total: items.length, persisted: persistedCount, suppressed: chained.chain.blocked };
    for (const s of DELIVERY_STATES) counts[s] = items.filter((x) => x.state === s).length;
    return {
      object: 'deliveryView',
      mode: 'rule',
      scene,
      rule: RULE,
      states: STATE_OPTIONS,
      forms: FORM_OPTIONS,
      chain: chained.chain,
      counts,
      items,
    };
  });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  let body = {};
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(errorBody('demo.invalid_json', '无效 JSON'), { status: 400, headers: session.headers });
  }
  const taskId = typeof body.taskId === 'string' ? body.taskId.trim() : '';
  if (!taskId) return NextResponse.json(errorBody('demo.invalid_input', 'taskId 必填'), { status: 400, headers: session.headers });
  const task = store.tasks.get(taskId);
  if (!task) return NextResponse.json(errorBody('task.not_found', '任务不存在'), { status: 404, headers: session.headers });
  try {
    const scene = sceneOf(request);
    const prefs = store.explicitPrefs.listByOwner(session.actor);
    const fb = defaultFeedbackStore();
    const store1 = createDeliveryStore();
    const rec = store1.get(session.actor, taskId);
    let from = rec ? rec.state : null;
    if (!from) {
      const b = baseStateOf(task, { actor: session.actor, prefs, fb, scene });
      if (!b.ok) return NextResponse.json(errorBody('demo.invalid_input', '当前任务状态不可映射：' + (b.error && b.error.message)), { status: 400, headers: session.headers });
      from = b.state;
    }
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    const t = transition(from, body.to, { form: body.form === undefined ? undefined : body.form, reason: reason || null });
    if (!t.ok) {
      const status = t.error.code === 'delivery.illegal_transition' ? 409 : 400;
      return NextResponse.json(errorBody(t.error.code, t.error.message), { status, headers: session.headers });
    }
    if (['suppressed', 'deferred_dnd', 'canceled', 'quarantined', 'no_delivery'].includes(t.state) && !reason) {
      return NextResponse.json(errorBody('demo.invalid_input', '该状态转移必须给出理由（为什么不投/为什么延后）'), { status: 400, headers: session.headers });
    }
    const saved = store1.save({ actor: session.actor, taskId, state: t.state, form: t.form, label: t.label, reason: reason || null });
    if (!saved.ok) return NextResponse.json(errorBody(saved.error.code, saved.error.message), { status: 400, headers: session.headers });
    return NextResponse.json(
      {
        object: 'deliveryTransition',
        taskId,
        from: t.from,
        to: t.to,
        state: t.state,
        label: t.label,
        form: t.form,
        formLabel: t.form ? DELIVERY_FORM_LABEL[t.form] || t.form : null,
        idempotent: t.idempotent,
        reason: t.reason,
        persisted: true,
        rule: RULE,
      },
      { headers: session.headers },
    );
  } catch {
    return NextResponse.json(errorBody('store.unavailable', '投递状态写入失败，请重试'), { status: 503, headers: session.headers });
  }
}
