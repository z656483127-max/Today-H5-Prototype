// B3 #41 权力-鼓励-压力八格（gateway 设计，仅自述映射，OWN）——诚实红线：推断路径默认 null
// （llmImplemented:false，绝不静默回退 mock），只有 L0 用户自述才映射八格标注。
// 八格 = 权力(高/低) × 鼓励(高/低) × 压力(高/低) 的 8 种配比；自述值为自由文本，
// 高/低判定规则：含 高|强|主导|重|大 → 高；含 低|弱|少|轻|淡 → 低；两者皆无 → 该维 unclear（无法标注）。
import { complete } from '../../lib/llm.js';
import { anchorAudit, checkModelAnchors } from './anchorCheck.js';
export const EIGHT_CELLS = {
  '高-高-低': '健康整合',
  '低-高-低': '讨好型',
  '高-低-低': '成就驱动',
  '低-低-低': '自由',
  '高-高-高': '高压服从',
  '低-低-高': '放养',
  '高-低-高': '孤立',
  '低-高-高': '忽视',
};
export const POWER_PRESSURE_MODEL = { llmImplemented: false };
export const POWER_PRESSURE_RULE = '权力-鼓励-压力八格（仅自述映射）· 推断未接入（llmImplemented:false），绝不静默 mock';

// 纯函数：classifyAxis(text) → 'high'|'low'|null（unclear）
export function classifyAxis(text) {
  const t = typeof text === 'string' ? text.trim() : '';
  if (!t) return null;
  if (/高|强|主导|重|大|多/.test(t)) return 'high';
  if (/低|弱|少|轻|淡/.test(t)) return 'low';
  return null;
}

// 纯函数：powerPressureOf({cause}) → 快照（不改输入）
//   cause: L0 自述 {power, encouragement, pressure}（自由文本，可 null）
// 三轴全部可判 → cell 标注；任一轴 unclear 或缺失 → cell null（note 说明待补全）。
export function powerPressureOf(input = {}) {
  const c = (input && typeof input === 'object' && !Array.isArray(input)) ? (input.cause || {}) : {};
  const cause = (c && typeof c === 'object') ? c : {};
  const power = classifyAxis(cause.power);
  const encouragement = classifyAxis(cause.encouragement);
  const pressure = classifyAxis(cause.pressure);
  const anyStated = power !== null || encouragement !== null || pressure !== null;

  if (!anyStated) {
    return {
      object: 'powerPressure',
      rule: POWER_PRESSURE_RULE,
      llmImplemented: POWER_PRESSURE_MODEL.llmImplemented,
      axes: { power, encouragement, pressure },
      cell: null,
      note: '无自述：推断未接入，不为空态编造标注',
    };
  }
  if (power === null || encouragement === null || pressure === null) {
    return {
      object: 'powerPressure',
      rule: POWER_PRESSURE_RULE,
      llmImplemented: POWER_PRESSURE_MODEL.llmImplemented,
      axes: { power, encouragement, pressure },
      cell: null,
      note: '自述不完整（存在未判维度），八格标注待补全',
    };
  }
  const key = (power === 'high' ? '高' : '低') + '-' + (encouragement === 'high' ? '高' : '低') + '-' + (pressure === 'high' ? '高' : '低');
  const label = EIGHT_CELLS[key];
  return {
    object: 'powerPressure',
    rule: POWER_PRESSURE_RULE,
    llmImplemented: POWER_PRESSURE_MODEL.llmImplemented,
    axes: { power, encouragement, pressure },
    cell: { label, basis: '用户自述（L0 三力配比）' },
  };
}

// —— 追加（2026-11-30 接真模型，学 fourSelf；不改上方既有导出与行为）——
// 内联 PP_PROMPT（不碰 lib/prompts.js，避免与其他 agent 写冲突）。
// env.POWER_PRESSURE_MODEL==='1' 才走模型；失败显式回落规则基线并如实标注 mode:'rule-fallback'（不静默 mock）。
export const PP_PROMPT = `你是「Tomorrow」的权力-鼓励-压力八格推断器。基于下面的输入材料（记忆与对话摘要），推断用户的权力-鼓励-压力八格分布。
三轴定义：
- power 权力：用户在关系与情境中自主决定、主导局面的程度（主导=掌控局面，高=主动决定，低=顺从让渡，均衡=视情境而定）。
- encouragement 鼓励：用户受到外界鼓励与支持的强度（高=支持充分，低=支持不足，均衡=一般）。
- pressure 压力：用户承受的要求与压力强度（高=压力大，低=压力小，均衡=一般）。

规则：
1. 只依据材料中有依据的部分输出；没有依据的轴不输出，绝不编造。
2. 每轴最多 1 条；axis 取值 power|encouragement|pressure；value 取值 主导|高|低|均衡；evidence 逐字引用材料中的一段原文，不改写，不跨行拼接。
3. 只输出 JSON，不要 markdown、不要解释：
{"cells":[{"axis":"power|encouragement|pressure","value":"主导|高|低|均衡","evidence":"依据"}]}
4. 没有任何依据时输出 {"cells":[]}。`;

// 模型输出白名单：axis 三值 / value 四值
export const PP_AXES = ['power', 'encouragement', 'pressure'];
export const PP_VALUES = ['主导', '高', '低', '均衡'];
export const PP_MODEL_NOTE = '权力-鼓励-压力八格推断（DeepSeek · PP_PROMPT）；推断候选不覆盖用户自述（L0）';

// 白名单校验（纯函数）：模型输出 cells → 合法条目（axis/value 白名单、每轴去重保留首条、evidence 清洗与上限）。
export function validPpCells(arr) {
  if (!Array.isArray(arr)) return [];
  const seen = new Set();
  const out = [];
  for (const c of arr) {
    if (!c || typeof c !== 'object') continue;
    const axis = typeof c.axis === 'string' ? c.axis.trim() : '';
    const value = typeof c.value === 'string' ? c.value.trim() : '';
    if (!PP_AXES.includes(axis)) continue;
    if (!PP_VALUES.includes(value)) continue;
    if (seen.has(axis)) continue;
    seen.add(axis);
    const evidence = typeof c.evidence === 'string' ? c.evidence.trim() : '';
    out.push({ axis, value, evidence: evidence.slice(0, 300) });
  }
  return out;
}

// 模型推断（异步）：memories/text → 八格候选；mocked/失败 → {ok:false,code}（调用方决定是否回落规则基线，绝不静默伪装）。
export async function ppWithModel({ memories, text, signal } = {}) {
  const memText = Array.isArray(memories)
    ? memories.filter((m) => m?.certainty !== 'denied' && m?.type !== 'taboo').slice(0, 20).map((m) => {
        const v = m && (m.content || m.text) != null ? (m.content || m.text) : m;
        const s = String(v || '').trim().slice(0, 300);
        return s ? '- ' + s : '';
      }).filter(Boolean).join('\n')
    : '';
  const parts = [];
  if (memText) parts.push(memText);
  if (typeof text === 'string' && text.trim()) parts.push(text.trim());
  const input = parts.join('\n\n').trim().slice(0, 4000);
  if (!input) return { ok: false, code: 'empty_input', message: 'memories/text required' };
  const r = await complete({
    messages: [
      { role: 'system', content: PP_PROMPT },
      { role: 'user', content: input },
    ],
    json: true,
    temperature: 0.3,
    signal,
  });
  if (!r || r.ok === false) return { ok: false, code: (r && r.code) || 'provider_error', message: (r && r.message) || 'model failed' };
  if (r.mocked) return { ok: false, code: 'model_not_enabled', message: '真实模型未启用（mock 结果不作为八格推断）' };
  let parsed = null;
  try { parsed = JSON.parse(r.content || '{}'); } catch (_) { return { ok: false, code: 'bad_json', message: '模型输出不是合法 JSON' }; }
  if (!Array.isArray(parsed?.cells)) return { ok: false, code: 'bad_shape', message: '模型输出缺少候选清单' };
  const cells = validPpCells(parsed.cells);
  const checked = checkModelAnchors(cells, input, 'evidence');
  if (!checked.ok) return checked;
  return { ok: true, cells: checked.items, anchorCount: checked.anchorCount, llmImplemented: true };
}

// gateway 入口：env.POWER_PRESSURE_MODEL==='1' 走模型（失败显式回落规则基线并如实标注 mode:'rule-fallback'）；
// 否则规则基线（空 cells 不猜测，红线）。
export async function ppProfile({ memories, text, env = process.env, signal } = {}) {
  const modelOn = env && env.POWER_PRESSURE_MODEL === '1';
  if (modelOn) {
    const m = await ppWithModel({ memories, text, signal });
    if (m.ok) {
      return {
        ok: true, llmImplemented: true, mode: 'model',
        anchorCount: m.anchorCount,
        rule: PP_MODEL_NOTE,
        cells: m.cells.map((item) => ({ ...item, note: '模型推断，待确认' })),
        note: '八格为模型推断（待确认），不覆盖用户自述（L0）',
      };
    }
    // 模型失败：显式回落规则基线，如实标注原因（不静默 mock、不伪装成功）
    return {
      ok: true, llmImplemented: true, mode: 'rule-fallback',
      fallbackReason: m.message,
      fallbackCode: m.code,
      anchorCount: m.anchorCount || anchorAudit(),
      rule: POWER_PRESSURE_RULE,
      cells: [],
      note: '模型推断不可用，已回落规则基线（如实标注）；规则基线不猜测 → 空 cells',
    };
  }
  return {
    ok: true, llmImplemented: false, mode: 'rule',
    anchorCount: anchorAudit(),
    rule: POWER_PRESSURE_RULE,
    cells: [],
    note: '规则基线不猜测（红线）：空 cells 即无八格标注；用户自述以自述接口（powerPressureOf）为准',
  };
}
