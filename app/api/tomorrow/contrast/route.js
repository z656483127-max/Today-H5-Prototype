import { store } from '@/server/store';
import { readForOwner } from '@/server/tomorrow/ownerRead';
import { defaultFeedbackStore } from '@/server/tomorrow/feedback';
import { contrastOf } from '@/server/tomorrow/modeContrast';
import { CONTEXTS } from '@/server/tomorrow/contextDecision';

export const dynamic = 'force-dynamic';

// B1a #57 双模式对照读口（GET，只读）：同一批已保存任务 → Today（全量 push）与 Tomorrow（规则版九态+形态）对照。
// 演示口径（规则版，非 user_state）：与 feed 同链同源；情境经 x-tomorrow-context 头显式传入，不推断。
export function GET(request) {
  return readForOwner(request, (actor) => {
    const sceneRaw = String(request.headers.get('x-tomorrow-context') || '').trim().toLowerCase();
    const scene = CONTEXTS.includes(sceneRaw) ? sceneRaw : 'work';
    const prefs = store.explicitPrefs.listByOwner(actor);
    const fb = defaultFeedbackStore();
    const tasks = store.tasks.list({ limit: 50 }).filter((t) => t.taskType === 'plan' && t.result && t.result.title);
    const c = contrastOf({ store, fb, actor, prefs, scene, tasks });
    return {
      object: 'contrast',
      mode: 'rule',
      scene,
      counts: { today: c.today.length, tomorrow: c.tomorrow.length },
      today: c.today,
      tomorrow: c.tomorrow,
    };
  });
}
