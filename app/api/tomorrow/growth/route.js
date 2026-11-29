import { store } from '@/server/store';
import { readForOwner } from '@/server/tomorrow/ownerRead';
import { growthSummaryOf } from '@/server/tomorrow/growthSignals';

export const dynamic = 'force-dynamic';

// B2 #58 养成读口（GET，只读）：惯性（近 7 天计数）+ 互相成长（全透明三计数）+ 关系定性阶段词。
// 输出严禁评分/连续天数/完成率/进度条/排名（红线）——只有计数与定性词，并带诚实标注。
// K2：adopted/corrected/retracted 事件的写入方 = POST /api/tomorrow/insight-board recordOutcome（同库同事务，
//   事件 id=gev-<sha256(actor|recordId|outcome)> 幂等）；completion/feedback 事件的写入方待整合批接线（暂无，UNKNOWN）。
function db() {
  store.tasks.list({ limit: 0 }); // 触发 sqlite 初始化（迁移 024/025 随之执行）
  return globalThis.__todaySqlite;
}

export function GET(request) {
  return readForOwner(request, (actor) => {
    const d = db();
    const weekAgo = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
    const week = d.prepare('SELECT kind FROM growth_events WHERE actor=? AND at>=?').all(actor, weekAgo);
    const all = d.prepare('SELECT kind FROM growth_events WHERE actor=?').all(actor);
    const wk = (k) => week.filter((e) => e.kind === k).length;
    const al = (k) => all.filter((e) => e.kind === k).length;
    const inertiaBreakdown = { completions: wk('completion'), feedbacks: wk('feedback') };
    const inertia = inertiaBreakdown.completions + inertiaBreakdown.feedbacks;
    const mutual = { adopted: al('adopted'), corrected: al('corrected'), retracted: al('retracted') };
    const summary = growthSummaryOf({ inertia, mutual });
    return {
      object: 'growth',
      mode: 'rule',
      inertia,
      inertiaBreakdown,
      mutual: summary.mutual,
      level: summary.level,
      note: summary.note,
      transparency: { weekEvents: week.length, allEvents: all.length },
    };
  });
}
