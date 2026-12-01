import { storeForOwner } from '@/server/tomorrow/authn/ownerStore';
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
    const tasks = storeForOwner(actor).tasks.list({ limit: 50 }).filter((t) => t.taskType === 'plan' && t.result && t.result.title);
    const pendingCount = tasks.filter((t) => (t.disposition || 'pending') === 'pending').length;
    const todayDoneCount = tasks.filter((t) => t.disposition === 'done').length;
    const cap = inferCapacity({ pendingCount, todayDoneCount, scene, hour: null });
    const capacity = cap.ok ? cap.capacity : 'enough';
    const prefs = storeForOwner(actor).explicitPrefs.listByOwner(actor);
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
    // B3 批3 契约映射：Muse 模块 3 简报档位 → {grade,label,text,grades:{s,m,l}}（由真实阶梯条目派生，规则版）。
    const titles = items.filter((x) => x.title).map((x) => x.title);
    const withNotes = items.filter((x) => x.note).map((x) => x.title + '——' + x.note);
    const gradeByCapacity = (cap.capacity === 'enough') ? 'm' : 's'; // 容量 够→中档；紧/满→短档
    const muse = {
      grade: gradeByCapacity,
      label: gradeByCapacity === 's' ? '一句话' : (gradeByCapacity === 'l' ? '展开' : '三句'),
      text: titles.length ? titles.slice(0, 3).join('；') : '',
      grades: {
        s: titles[0] || '',
        m: titles.slice(0, 3).join('；'),
        l: withNotes.slice(0, 5).join('；') || titles.slice(0, 5).join('；'),
      },
    };
    return {
      object: 'brief-ladder',
      mode: 'rule',
      capacity: cap.ok ? { capacity: cap.capacity, label: cap.label, reason: cap.reason } : { capacity: 'enough', label: '够', reason: '容量推断失败，按够处理' },
      items,
      muse,
      note: '长度阶梯（规则版）',
    };
  });
}
