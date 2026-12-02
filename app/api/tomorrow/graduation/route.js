import { readForOwner } from '@/server/tomorrow/ownerRead';
import { storeForOwner } from '@/server/tomorrow/application/persistence';
import { graduationOf, GRADUATION_RULE, GRADUATION_NOTE, GRADUATION_MIN_GROW_DEFAULT } from '@/server/tomorrow/graduation';

export const dynamic = 'force-dynamic';

// B4 #59 毕业机制端点（规则版，只读，非 user_state）：
// GET readForOwner：cling（近 7 天主动打开/提问/采纳频次计数）+ grow（growthSignals.mutual 互相成长计数）
//   → 双态定性 phase（accompaniment|graduation），note 诚实标注「毕业=把能力还给用户，不是挽留指标」。
//   红线：无评分/无连续天数/无完成率/无进度条/无排名/无挽留指标（输出经 assertNoScoring 自检）。
function db(actor) {
  storeForOwner(actor).tasks.list({ limit: 0 }); // 触发 sqlite 初始化（迁移 024 长表/030 快照表随之执行）
  return globalThis.__todaySqlite;
}

export function GET(request) {
  return readForOwner(request, (actor) => {
    const nowMs = Date.now();
    const weekAgo = new Date(nowMs - 7 * 24 * 3600 * 1000).toISOString();
    // 主动打开/提问（规则版代理：近 7 天新建任务数 / 新建整理 Run 数——无客户端埋点，如实注明）
    const tasks = storeForOwner(actor).tasks.list({ limit: 500 }).filter((t) => t && t.taskType === 'plan');
    const weekOpens = tasks.filter((t) => {
      const at = new Date(t.createdAt || t.created_at).getTime();
      return Number.isFinite(at) && at >= new Date(weekAgo).getTime();
    }).length;
    let weekQuestions = 0;
    try {
      const runs = storeForOwner(actor).runs.listRecent(500) || [];
      weekQuestions = runs.filter((r) => r && r.actor === actor && Number.isFinite(new Date(r.createdAt || r.created_at).getTime()) && new Date(r.createdAt || r.created_at).getTime() >= new Date(weekAgo).getTime()).length;
    } catch {
      weekQuestions = 0;
    }
    // grow：growthSignals.mutual —— 从 growth_events 事件表读（B2 #58 已落库口径）
    let weekAdoptions = 0;
    let mutual = { adopted: 0, corrected: 0, retracted: 0 };
    let weekEvents = 0;
    try {
      const d = db(actor);
      const week = d.prepare('SELECT kind FROM growth_events WHERE actor=? AND at>=?').all(actor, weekAgo);
      const all = d.prepare('SELECT kind FROM growth_events WHERE actor=?').all(actor);
      weekEvents = week.length;
      weekAdoptions = week.filter((e) => e.kind === 'adopted').length;
      const al = (k) => all.filter((e) => e.kind === k).length;
      mutual = { adopted: al('adopted'), corrected: al('corrected'), retracted: al('retracted') };
    } catch {
      // 事件表不可用时不伪造：保持 0，并在 basis 标注
      mutual = { adopted: 0, corrected: 0, retracted: 0, unavailable: true };
    }
    const g = graduationOf({ weekOpens, weekQuestions, weekAdoptions, mutual });
    return {
      object: 'graduation',
      mode: 'rule',
      rule: GRADUATION_RULE,
      phase: g.phase,
      phaseLabel: g.phaseLabel,
      cling: g.cling,
      grow: g.grow,
      note: GRADUATION_NOTE,
      thresholds: { ...g.thresholds, minGrow: g.thresholds && g.thresholds.minGrow ? g.thresholds.minGrow : GRADUATION_MIN_GROW_DEFAULT },
      honesty: g.honesty,
      basis: {
        weekOpens: '近 7 天新建 plan 任务数（规则版代理：主动打开/发起；无客户端埋点）',
        weekQuestions: '近 7 天该 actor 新建整理 Run 数（规则版代理：主动提问）',
        weekAdoptions: '近 7 天 growth_events 中 adopted 数（系统判断被采纳）',
        mutual: 'growthSignals.mutual：adopted/corrected/retracted 全量互相成长计数（全透明）',
        weekEvents,
      },
      empty: g.cling.total === 0 && g.grow.total === 0,
      l4: { supported: false, attempted: false, note: '成长域不替他决策：只给计数与双态定性（B1 27b）' },
    };
  });
}
