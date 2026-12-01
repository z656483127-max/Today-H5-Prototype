import { storeForOwner } from '@/server/tomorrow/authn/ownerStore';
import { ownerSession } from '@/server/tomorrow/ownerRead';
import { defaultFeedbackStore } from '@/server/tomorrow/feedback';
import { tomorrowRowOf } from '@/server/tomorrow/modeContrast';
import { inferCapacity } from '@/server/tomorrow/capacityInfer';
import { ladderOf } from '@/server/tomorrow/briefLadder';
import { layoutOf, layoutProfile } from '@/server/tomorrow/dynamicLayout';
import { CONTEXTS } from '@/server/tomorrow/contextDecision';
import { normalizeTopicText } from '@/server/tomorrow/feedbackShadow';
import { createSceneStore } from '@/server/tomorrow/sceneContext';

export const dynamic = 'force-dynamic';

// B3 #55 界面动态生成读口（GET，只读）：feed 同链条目 → UI 块清单（规则版，非模型）。
// 回头再看块：L1 事实回溯——任务描述按主题归一后计数，count≥2 才列出（仅事实，不预测）。
export async function GET(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const actor = session.actor;
  {
    const sceneVal = createSceneStore().get(actor).scene;
    const scene = CONTEXTS.includes(sceneVal) ? sceneVal : 'work';
    const tasks = storeForOwner(actor).tasks.list({ limit: 50 }).filter((t) => t.taskType === 'plan' && t.result && t.result.title);
    const pendingCount = tasks.filter((t) => (t.disposition || 'pending') === 'pending').length;
    const todayDoneCount = tasks.filter((t) => t.disposition === 'done').length;
    const cap = inferCapacity({ pendingCount, todayDoneCount, scene, hour: null });
    const capacity = cap.ok ? cap.capacity : 'enough';
    const prefs = storeForOwner(actor).explicitPrefs.listByOwner(actor);
    const fb = defaultFeedbackStore();
    const feedItems = tasks.map((t) => {
      const row = tomorrowRowOf({ task: t, actor, prefs, fb, scene });
      const l = row.form ? ladderOf({ form: row.form, capacity, text: row.brief }) : null;
      return { id: t.id, title: row.title, decision: row.decision, deliveryState: row.deliveryState, tier: l && l.ok ? l.tier : null };
    });
    // L1 事实回溯：同主题任务计数（count≥2 才列，只给事实）
    const topicCounts = new Map();
    for (const t of tasks) {
      const key = normalizeTopicText((t.description || '') + ' ' + ((t.result && t.result.title) || ''));
      if (key && key.length >= 2) topicCounts.set(key, (topicCounts.get(key) || 0) + 1);
    }
    const insightItems = [...topicCounts.entries()]
      .filter(([, n]) => n >= 2)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([topic, count]) => ({ topic, count }));
    const layout = layoutOf({ feedItems, insightItems, scene, capacity });
    // 模型路径：DYNAMIC_LAYOUT_MODEL=1 时推断（附加 modelSuggestions，不动规则版恒定缺省）
    let modelSuggestions = [];
    let modelMode = 'rule';
    if (process.env.DYNAMIC_LAYOUT_MODEL === '1') {
      const usageText = feedItems.map((f) => f.title || '').join('\n').slice(0, 4000);
      const mp = await layoutProfile({ usageText });
      if (mp && mp.ok) {
        modelMode = mp.mode;
        if (mp.suggestions && mp.suggestions.length) modelSuggestions = mp.suggestions;
      }
    }
    // B1C 契约映射（仅返回形状映射层，不动 layoutOf 纯函数）：
    // Muse 批1 形状 {form:'card'|'brief'|'line'|'list'|'trace', len:'s'|'m'|'l'}。
    // 规则版无个性化布局设置 → 恒定缺省 {form:'card', len:'m'}（真实个性化未接入，不静默 mock）。
    return Response.json({ ...layout, form: 'card', len: 'm', modelSuggestions, modelMode }, { headers: session.headers });
  }
}
