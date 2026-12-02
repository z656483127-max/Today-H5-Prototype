// B1a #57 双模式对照渲染（规则版，非 user_state）：同一批任务数据 → Today 模式 / Tomorrow 模式两套视图。
// Today 模式 = 材料行为（简化口径）：全部 push、无理由、无形态选择（B2 概念口径：Today 无差别全推）。
// Tomorrow 模式 = OWN 决策链（与 feed route 同链同源：muted > feedback(dismiss/not_interested) >
//   disposition > preference > context）+ 九态映射 + 形态选择。
import { briefOf, tomorrowRowOf } from './application/taskBriefs.js';
export { tomorrowRowOf };

export function todayRowOf(task) {
  return {
    id: task.id,
    title: task.name,
    decision: 'push',
    deliveryState: 'push',
    form: 'full',
    formReason: '原版模式（材料行为）：全部推送、无形态选择',
    reason: '原版模式（材料行为）：全部推送、无理由',
    brief: briefOf(task),
  };
}

export function contrastOf({ store: _store, fb, actor, prefs = [], scene = 'work', tasks = [] }) {
  return {
    mode: 'rule',
    today: tasks.map(todayRowOf),
    tomorrow: tasks.map((t) => tomorrowRowOf({ task: t, actor, prefs, fb, scene })),
  };
}
