import { store } from '@/server/store';
import { readForOwner } from '@/server/tomorrow/ownerRead';
import { defaultFeedbackStore } from '@/server/tomorrow/feedback';
import { tomorrowRowOf } from '@/server/tomorrow/modeContrast';
import { inferCapacity } from '@/server/tomorrow/capacityInfer';
import { ladderOf } from '@/server/tomorrow/briefLadder';
import { CONTEXTS } from '@/server/tomorrow/contextDecision';
import { createSceneStore } from '@/server/tomorrow/sceneContext';

export const dynamic = 'force-dynamic';

// B2.5 #56 长度阶梯读口（GET，只读）：对 feed 同链条目输出三档阶梯 + 当前档 + 容量联动。
// 容量按 #49 规则版从任务计数派生（pending/disposition done + 情境），非真实精力感知（诚实标注）。
export function GET(request) {
  return readForOwner(request, (actor) => {
    const sceneVal = createSceneStore().get(actor).scene;
    const scene = CONTEXTS.includes(sceneVal) ? sceneVal : 'work';
    const tasks = store.tasks.list({ limit: 50 }).filter((t) => t.taskType === 'plan' && t.result && t.result.title);
    const pendingCount = tasks.filter((t) => (t.disposition || 'pending') === 'pending').length;
    const todayDoneCount = tasks.filter((t) => t.disposition === 'done').length;
    const cap = inferCapacity({ pendingCount, todayDoneCount, scene, hour: null });
    const capacity = cap.ok ? cap.capacity : 'enough';
    const prefs = store.explicitPrefs.listByOwner(actor);
    const fb = defaultFeedbackStore();
    const items = tasks.map((t) => {
      const row = tomorrowRowOf({ task: t, actor, prefs, fb, scene });
      if (!row.form) {
        return { id: t.id, title: row.title, deliveryState: row.deliveryState, tier: null, note: '不投（' + row.deliveryState + '）', ladder: null };
      }
      const l = ladderOf({ form: row.form, capacity, text: row.brief });
      return {
        id: t.id,
        title: row.title,
        deliveryState: row.deliveryState,
        form: row.form,
        tier: l.ok ? l.tier : null,
        label: l.ok ? l.label : null,
        ladder: l.ok ? l.ladder : null,
        capacity: l.ok ? l.capacity : null,
        note: l.ok ? row.formReason + ((l.capacity && l.capacity.reasonSuffix) || '') : 'ladder 计算失败',
      };
    });
    return {
      object: 'brief-ladder',
      mode: 'rule',
      capacity: cap.ok ? { capacity: cap.capacity, label: cap.label, reason: cap.reason } : { capacity: 'enough', label: '够', reason: '容量推断失败，按够处理' },
      items,
      note: '长度阶梯（规则版）',
    };
  });
}
