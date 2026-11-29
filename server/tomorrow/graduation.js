// graduation.js — B4 #59 毕业机制（规则版，红线内）
//
// 概念依据：B1 §27b.4「毕业机制：最终让你不需要它」（B1:1352-1366）：
//   离不开 vs 不想走 —— 性质：成瘾 vs 关系；随时间：衰减 vs 加深；监管与口碑：死路 vs 可持续。
//   A0:753-756 同表：「设计成离开就活不了」vs「让你能离开，但你不想走」。
//   判断口径（B1:1356「这三个月，你自己发现的问题有 11 个，我发现的只有 4 个」）：
//     毕业 = 用户自己发现/成长的记录 ≥ 系统被依赖的使用计数。
// 本模块只做双态定性（phase），**不评分、不打分、无连续天数、无完成率、无进度条、无排名、无挽留指标**：
//   cling（离不开侧）= 近 7 天「主动打开/提问/采纳」频次计数（使用拉力）；
//   grow（不想走侧）= growthSignals.mutual（被采纳/被更正/被撤回的互相成长记录数，全透明）；
//   graduationOf 输出 {phase:'accompaniment'|'graduation', phaseLabel, cling, grow, note, thresholds, rule}；
//   规则版阈值：grow.total ≥ minGrow(默认 5) 且 grow.total ≥ cling.total → 'graduation'，否则 'accompaniment'。
//   note 诚实标注「毕业=把能力还给用户，不是挽留指标」。
//
// 迁移 030_graduation.sql 为 SQLite 快照表预留；端点 GET 只读计算，不写库。

export const GRADUATION_VERSION = 1;
export const GRADUATION_PHASES = Object.freeze(['accompaniment', 'graduation']);
export const GRADUATION_PHASE_LABEL = Object.freeze({ accompaniment: '陪伴期', graduation: '毕业期' });
export const GRADUATION_MIN_GROW_DEFAULT = 5;
export const GRADUATION_RULE = '毕业机制（规则版）· 双态定性：离不开 vs 不想走；无评分/无连续天数/无完成率/无排名';
export const GRADUATION_NOTE = '毕业=把能力还给用户，不是挽留指标（B1 27b.4：离不开=成瘾/衰减；不想走=关系/加深）';
// 红线：下列字段/文案永不出现在输出中（测试与端点自检用）
export const GRADUATION_FORBIDDEN_FIELDS = Object.freeze(['score', 'scores', 'rating', 'rank', 'ranking', 'level', 'streak', 'streakDays', 'completionRate', 'progress', 'progressBar', 'retention', 'retentionScore', 'grade', 'points', 'badge']);
export const GRADUATION_FORBIDDEN_TEXT = Object.freeze(['评分', '打分', '分数', '连续天数', '完成率', '进度条', '排名', '排行榜', '留存率', '等级分']);

import { mutualOf } from './growthSignals.js';

function fail(code, message, extra = {}) {
  return { ok: false, error: { code, message, ...extra } };
}
function countOf(v, name) {
  if (v === undefined || v === null) return 0;
  if (!Number.isInteger(v) || v < 0) return null;
  return v;
}

/** 递归扫描输出对象是否含红线字段（端点/测试共用；发现即抛错 fail-closed）。 */
export function assertNoScoring(obj, path = '$') {
  if (!obj || typeof obj !== 'object') return true;
  for (const [k, v] of Object.entries(obj)) {
    const p = path + '.' + k;
    if (GRADUATION_FORBIDDEN_FIELDS.includes(k)) throw new Error('毕业机制输出出现红线字段：' + p);
    assertNoScoring(v, p);
  }
  return true;
}

/**
 * 双态评估（纯函数，无副作用）。
 * @param {{weekOpens?:number, weekQuestions?:number, weekAdoptions?:number, mutual?:{adopted?:number,corrected?:number,retracted?:number}, minGrow?:number, phaseHint?:string}} input
 * @returns {ok:true, phase, phaseLabel, cling, grow, note, thresholds, rule, version, honesty} | {ok:false,error}
 */
export function graduationOf(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('graduation.invalid_input', '输入必须是对象');
  const weekOpens = countOf(input.weekOpens, 'weekOpens');
  const weekQuestions = countOf(input.weekQuestions, 'weekQuestions');
  const weekAdoptions = countOf(input.weekAdoptions, 'weekAdoptions');
  if (weekOpens === null || weekQuestions === null || weekAdoptions === null) {
    return fail('graduation.invalid_input', '周计数必须是 ≥0 的整数（不允许负数/小数/非数字）');
  }
  const minGrow = input.minGrow === undefined ? GRADUATION_MIN_GROW_DEFAULT : Number(input.minGrow);
  if (!Number.isInteger(minGrow) || minGrow < 1) return fail('graduation.invalid_input', 'minGrow 必须是 ≥1 的整数');
  const mutualInput = input.mutual === undefined ? {} : input.mutual;
  if (!mutualInput || typeof mutualInput !== 'object' || Array.isArray(mutualInput)) return fail('graduation.invalid_input', 'mutual 必须是对象');
  const mut = mutualInput;
  const adopted = countOf(mut.adopted, 'adopted');
  const corrected = countOf(mut.corrected, 'corrected');
  const retracted = countOf(mut.retracted, 'retracted');
  if (adopted === null || corrected === null || retracted === null) {
    return fail('graduation.invalid_input', 'mutual 三个计数必须是 ≥0 的整数');
  }
  const mutual = mutualOf({ adopted, corrected, retracted });
  const cling = { weekOpens, weekQuestions, weekAdoptions, total: weekOpens + weekQuestions + weekAdoptions };
  const grow = { ...mutual };
  const phase = grow.total >= minGrow && grow.total >= cling.total ? 'graduation' : 'accompaniment';
  const result = {
    version: GRADUATION_VERSION,
    phase,
    phaseLabel: GRADUATION_PHASE_LABEL[phase],
    cling,
    grow,
    note: GRADUATION_NOTE,
    thresholds: { minGrow, compare: 'grow.total ≥ minGrow 且 grow.total ≥ cling.total' },
    rule: GRADUATION_RULE,
    honesty: '双态只做定性：phase 由计数比较得出，不是评分/不是留存指标；毕业=把能力还给用户',
  };
  assertNoScoring(result);
  return { ok: true, ...result };
}

export const GRADUATION = Object.freeze({
  GRADUATION_PHASES,
  GRADUATION_PHASE_LABEL,
  GRADUATION_MIN_GROW_DEFAULT,
  GRADUATION_RULE,
  GRADUATION_NOTE,
  GRADUATION_FORBIDDEN_FIELDS,
  GRADUATION_FORBIDDEN_TEXT,
  graduationOf,
  assertNoScoring,
});
