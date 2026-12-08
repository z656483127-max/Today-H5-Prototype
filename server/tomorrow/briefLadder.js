// B2.5 #56 长度阶梯（规则版）——纯函数：五形态 → 三档长度（一句/三段/全文）。
// 与 #49 容量衔接（本轮接上 integration）：capacityNoteOf 的「满→one」建议在 ladderOf 生效并注明
//   （capacityInfer.js 的 integration.status 原为 'pending'；本模块不改 capacityInfer，只在 ladder 层挂接并标注 applied）。
// 三档定义（任务规格）：
//   one   一句话：conclusion 截到 ≤40 字
//   brief 三段：结论/依据/不确定 各一句（各 ≤80 字，按句切不截词；缺依据/不确定显式 null，不编造）
//   full  完整四层：conclusion + 全部 evidence + 全部 uncertainties 原文
// 形态映射：one→one；conclusion→brief；full/card/voice→full（card/voice 由通道渲染，内容按全文给）。
// 诚实标注：阶梯只裁剪已有 brief 文本，不生成新文案（无模型）。

import { CAPACITY_LEVELS, CAPACITY_LABEL, CAPACITY_COPY, CAPACITY_NOTE_TARGET, CAPACITY_NOTE_HOOK } from './contracts/capacity.js';

export const LADDERS = ['one', 'brief', 'full'];
export const LADDER_LABEL = { one: '一句话', brief: '三段', full: '完整四层' };
export const ONE_MAX = 40; // 一句话 ≤40 字（规则版常量，可调）
export const PART_MAX = 80; // 三段中每句 ≤80 字（规则版常量，可调）

const FORM_TIER = { one: 'one', conclusion: 'brief', full: 'full', card: 'full', voice: 'full' };
const VALID_FORMS = Object.keys(FORM_TIER);

function fail(code, message) {
  return { ok: false, error: { code, message } };
}

// 按句切不截词：优先在句末标点处截断；否则退到词边界（空格/逗号）；实在没有才硬截。
// 始终 ≤ maxLen；不加省略号（不编造内容）。
export function truncate(text, maxLen) {
  const s = String(text == null ? '' : text);
  if (!Number.isInteger(maxLen) || maxLen < 1) return s.slice(0, Math.max(0, 40));
  if (s.length <= maxLen) return s;
  const cut = s.slice(0, maxLen);
  const breaks = ['。', '！', '？', '!', '?', '；', ';', '\n'];
  let best = -1;
  for (const b of breaks) best = Math.max(best, cut.lastIndexOf(b));
  if (best >= Math.floor(maxLen * 0.5)) return s.slice(0, best + 1);
  const wordBreaks = [' ', '，', ',', '、'];
  for (const b of wordBreaks) best = Math.max(best, cut.lastIndexOf(b));
  if (best >= 2) return s.slice(0, best);
  return cut;
}

export function ladderOf({ form = 'full', capacity = null, text = null } = {}) {
  if (!VALID_FORMS.includes(form)) return fail('ladder.invalid_form', 'form 必须是 ' + VALID_FORMS.join('/'));
  if (capacity !== null && capacity !== undefined && !CAPACITY_LEVELS.includes(capacity)) {
    return fail('ladder.invalid_capacity', 'capacity 仅支持 ' + CAPACITY_LEVELS.join('/') + ' 或 null');
  }
  if (!text || typeof text !== 'object') {
    return fail('ladder.invalid_input', 'text 必须为 {conclusion, evidence[], uncertainties[]}');
  }
  const conclusion = typeof text.conclusion === 'string' ? text.conclusion : '';
  const evidence = Array.isArray(text.evidence) ? text.evidence.filter((x) => typeof x === 'string') : [];
  const uncertainties = Array.isArray(text.uncertainties) ? text.uncertainties.filter((x) => typeof x === 'string') : [];
  const ladder = {
    one: truncate(conclusion, ONE_MAX),
    brief: {
      conclusion: truncate(conclusion, PART_MAX),
      evidence: evidence[0] ? truncate(evidence[0], PART_MAX) : null, // 缺依据显式 null，不编造
      uncertainty: uncertainties[0] ? truncate(uncertainties[0], PART_MAX) : null,
    },
    full: { conclusion, evidence, uncertainties },
  };
  let tier = FORM_TIER[form];
  let cap = null;
  if (capacity === 'full') {
    // integration 挂接：capacityNoteOf 的「满→one」建议在此生效
    tier = 'one';
    cap = {
      capacity: 'full',
      label: CAPACITY_LABEL.full,
      forced: true,
      note: CAPACITY_COPY.fullPrefix + CAPACITY_COPY.originalFormPrefix + form + '；' + CAPACITY_COPY.fullSuffix,
      reasonSuffix: CAPACITY_COPY.fullReason,
      integration: { target: CAPACITY_NOTE_TARGET, hook: CAPACITY_NOTE_HOOK, status: 'applied-in-ladder', note: '#56 ladderOf 已接上：容量=满 → 强制一句话' },
    };
  } else if (capacity === 'tight') {
    cap = { capacity: 'tight', label: CAPACITY_LABEL.tight, forced: false, note: CAPACITY_COPY.tightNote, reasonSuffix: CAPACITY_COPY.tightReason };
  } else if (capacity === 'enough') {
    cap = { capacity: 'enough', label: CAPACITY_LABEL.enough, forced: false, note: null, reasonSuffix: '' };
  }
  return { ok: true, tier, label: LADDER_LABEL[tier], ladder, capacity: cap, note: '长度阶梯（规则版）' };
}
