import {importanceFeature} from './features/semantics.js';
// judge4.js —— 四参数判断 v1 修正版（用户裁决 2026-11-29 #1）。纯函数、零 IO、零模型调用。
// B2 五步：①关系 → ②时机不行 → ③容量超出 → ④情境不符 → ⑤容量减量
// v1 两处修正（性质核查见 CLAUDE-plan-judge4-properties.txt）：
//   修正1：⑤ 容量减量对「紧」与「满了」都生效（B2 原样只对「紧」→「满了」比「紧」更宽松，单调性 22 处违例）
//   修正2：新增 ⑥ 时机「可延后」→ 非高重要度的「现在给」先给一句（B2 原样「可延后」在 36 组合里全无效果）
// 修正后 6 个黄金场景仍 6/6。
// 输出：{ verdict: keep|reform|defer|drop, importance: important|not_important（旧）/unknown（显式tristate模式）, code, ctx, decidedBy, steps[] }

export const ENGINE = Object.freeze({ name: 'judge4', version: 'v1' });
export const VERDICTS = ['keep', 'reform', 'defer', 'drop'];
export const PARAMS = Object.freeze({
  capacity: ['ok', 'tight', 'full'],
  context: ['work', 'commute', 'home', 'rest'],
  relation: ['core', 'mid', 'low'],
  timing: ['yes', 'later', 'no'],
});
export const LABEL = Object.freeze({
  capacity: { ok: '够', tight: '紧', full: '满了' },
  context: { work: '工作', commute: '通勤', home: '居家', rest: '休息' },
  relation: { core: '核心', mid: '周边', low: '外围' },
  timing: { yes: '合适', later: '可延后', no: '不行' },
  level: { low: '低', mid: '中', high: '高' },
});
export const STEP_KEYS = ['relation', 'timing', 'capacity', 'context', 'tight', 'later'];

const CAP_RANK = { low: 1, mid: 2, high: 3 };
const CAP_LEVEL = { ok: 3, tight: 2, full: 1 };
const REL_RANK = { core: 3, mid: 2, low: 1 };
const REL_LEVEL = { core: 3, mid: 2, low: 1 };

function finish(verdict, code, ctx, decidedBy, steps) {
  const seen = new Set(steps.map((s) => s.key));
  for (const k of STEP_KEYS) if (!seen.has(k)) steps.push({ key: k, status: 'skip', text: '未判到（前一步已决定）' });
  return { verdict, code, ctx, decidedBy, steps };
}

// item: { imp, cap, ctx:[中文情境], rel }；P: { capacity, context, relation, timing }
export function importanceOf(item, options = {}) {
  if(options.importanceMode!=='tristate')return item?.imp==='high'?'important':'not_important';
  if(typeof options.text==='string')return importanceFeature({text:options.text}).value;
  return item?.imp==='high'?'important':'unknown';
}

export function judge4(item, P, options = {}) {
  return { ...evaluateVerdict(item, P, options), importance: importanceOf(item, options) };
}

function evaluateVerdict(item, P, options) {
  const meaning=importanceOf(item,options), important=meaning==='important', notImportant=meaning==='not_important';
  const steps = [];
  const L = LABEL;
  if (REL_RANK[item.rel] < REL_LEVEL[P.relation]) {
    steps.push({ key: 'relation', status: 'decide', text: '这条属于' + L.relation[item.rel] + '层，此刻只看' + L.relation[P.relation] + '层' });
    return finish('drop', 'REL_TOO_FAR', { wantRel: L.relation[P.relation], itemRel: L.relation[item.rel] }, 'relation', steps);
  }
  steps.push({ key: 'relation', status: 'pass', text: L.relation[item.rel] + '层，在此刻范围内' });
  if (P.timing === 'no') {
    steps.push({ key: 'timing', status: 'decide', text: '此刻时机：不行' });
    return finish('defer', 'TIMING_NO', {}, 'timing', steps);
  }
  steps.push({ key: 'timing', status: 'pass', text: '此刻时机：' + L.timing[P.timing] });
  if (CAP_RANK[item.cap] > CAP_LEVEL[P.capacity]) {
    steps.push({ key: 'capacity', status: 'decide', text: '需要容量' + L.level[item.cap] + '，此刻容量' + L.capacity[P.capacity] });
    return important
      ? finish('reform', 'CAP_OVER_IMPORTANT', {}, 'capacity', steps)
      : finish('defer', 'CAP_OVER', {}, 'capacity', steps);
  }
  steps.push({ key: 'capacity', status: 'pass', text: '需要容量' + L.level[item.cap] + '，此刻容量' + L.capacity[P.capacity] });
  const here = L.context[P.context];
  const itemCtx = (item.ctx || []).join('/');
  if (!(item.ctx || []).includes(here)) {
    steps.push({ key: 'context', status: 'decide', text: '适合「' + itemCtx + '」，此刻在' + here });
    return important
      ? finish('reform', 'CTX_MISMATCH_IMPORTANT', { itemCtx, here }, 'context', steps)
      : finish('defer', 'CTX_MISMATCH', { itemCtx, here }, 'context', steps);
  }
  steps.push({ key: 'context', status: 'pass', text: '适合「' + itemCtx + '」，此刻在' + here });
  if (P.capacity !== 'ok' && notImportant) { // 修正1
    steps.push({ key: 'tight', status: 'decide', text: '容量' + L.capacity[P.capacity] + '，重要度' + L.level[item.imp] });
    return finish('reform', 'CAP_TIGHT', { capacity: P.capacity }, 'capacity', steps);
  }
  steps.push({ key: 'tight', status: 'pass', text: P.capacity === 'ok' ? '容量够，不减量' : meaning==='unknown'?'重要性未知，不据此增减呈现':'容量' + L.capacity[P.capacity] + '，但重要度高' });
  if (P.timing === 'later' && notImportant) { // 修正2：可延后 = 先给一句
    steps.push({ key: 'later', status: 'decide', text: '时机可延后，重要度' + L.level[item.imp] });
    return finish('reform', 'TIMING_LATER', {}, 'timing', steps);
  }
  steps.push({ key: 'later', status: 'pass', text: P.timing === 'later' ? (meaning==='unknown'?'重要性未知，不据此增减呈现':'时机可延后，但重要度高') : '时机合适，无需延后' });
  /* 理由要具体（不是套话）：把卡片自己的场合/此刻场合/标题带给理由模板，
       让每张卡的「为什么给你」带上它自己的事实。 */
  return finish('keep', 'ALL_FIT', {
    itemCtx,
    here,
    title: (item && (item.title || item.name)) || '',
  }, null, steps);
}

// 形态（A3）：keep → 完整四层；reform → 一句话。结论+依据 / 卡片 / 语音 三种预留。
export const FORMS = ['full', 'one'];
export function formOf(verdict) {
  return verdict === 'reform' ? 'one' : 'full';
}

// 词表分层（J3）：verdict ↔ L3 呈现 decision（四态）。投递九态不在此层（见 deliveryStates）。
export const VERDICT_TO_DECISION = Object.freeze({ keep: 'give_now', reform: 'give_brief', defer: 'later', drop: 'skip' });

export function isValidParams(P) {
  return !!P && Object.keys(PARAMS).every((k) => PARAMS[k].includes(P[k]));
}
