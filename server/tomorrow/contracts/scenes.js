export const SCENES = ['work', 'commute', 'home', 'rest'];
export const SCENE_LABEL = { work: '工作', commute: '通勤', home: '居家', rest: '休息' };


// 场景呈现变换（纯函数，零依赖，归 shared-contract）：B1a #38 规则版
//   work/home → 不变；commute + give_now → give_brief（只能读短）；rest + give_now → later（稍后再给）
//   give_brief/later/skip 不被任何场景覆盖；非法/缺省 scene 不改变。
export function applyScene({ scene, decision, reason } = {}) {
  const base = typeof reason === 'string' ? reason : '';
  if (!SCENES.includes(scene)) return { decision, reason: base };
  if (scene === 'work' || scene === 'home') return { decision, reason: base };
  if (decision !== 'give_now') return { decision, reason: base };
  if (scene === 'commute') return { decision: 'give_brief', reason: base + '；情境=通勤，只能读短' };
  return { decision: 'later', reason: base + '；情境=休息，稍后再给' };
}
