// dayStateInput.js —— judge4 读 day_state 的输入增量（判断链接全局状态的关键一环）。
// 纯函数、零 IO、零模型调用。输入 readDayState({fields:['relationRecent','mood','bodyState','interrupted']}) 的 values，
// 输出合并后的 judge 输入增量（existing 打底 + 增量覆盖）。只做「补充/倾向」：已有显式值一律不覆盖（显式 > day_state 增量）。
//   G4 relationRecent.persons → relationPersons[]：关系参数的补充证据（今天说过话的人；层级 core/mid/low 由调用方按关系库定）
//   G6 bodyState（累/没睡好） → capacity:'tight'（倾向：capacity 未设时才补）
//   G5 mood（仅亲口说）       → soft:true（语气放柔信号）
//   G7 interrupted ≥ 2        → timing:'later' + timingWhy:'今天少打扰'（时机「可延后」= 先给一句，少打扰）
// 本模块不改 judge4.js 内部，只产增量；接线由调用方决定。

// 累/没睡好系身体自述（与 events/state.js BODY_SELF 同源口径，本层只取「累」族；头疼/生病等自述暂不倾向容量）
const TIRED_RE = /(没睡好|睡眠不足|失眠|累死|好累|太累|疲惫|浑身没劲)/;

export function dayStateToJudge({ dayStateValues = {}, existing = {} } = {}) {
  const v = dayStateValues || {};
  const inc = {};

  // G4：今天说过话的人 → 关系参数补充（合并去重，不覆盖已有）
  const persons = Array.isArray(v.relationRecent && v.relationRecent.persons)
    ? v.relationRecent.persons.filter((p) => typeof p === 'string' && p.trim() !== '')
    : [];
  if (persons.length) {
    const prev = Array.isArray(existing.relationPersons) ? existing.relationPersons : [];
    inc.relationPersons = [...new Set([...prev, ...persons])];
  }

  // G6：累/没睡好 → 容量倾向紧（capacity 未设 null/undefined 时才补）
  const body = v.bodyState && typeof v.bodyState.value === 'string' ? v.bodyState.value : '';
  if (TIRED_RE.test(body) && existing.capacity == null) inc.capacity = 'tight';

  // G5：亲口说的情绪 → 语气放柔信号（无情绪自述不产信号）
  const mood = v.mood && typeof v.mood.value === 'string' ? v.mood.value.trim() : '';
  if (mood) inc.soft = true;

  // G7：今天被打断 ≥2 次 → 今天少打扰（时机未设时才补）
  const interrupted = Number(v.interrupted && v.interrupted.count) || 0;
  if (interrupted >= 2 && existing.timing == null) {
    inc.timing = 'later';
    inc.timingWhy = '今天少打扰';
  }

  return { ...existing, ...inc };
}
