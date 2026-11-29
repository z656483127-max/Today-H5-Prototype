// costModel.js — B4 #64 成本模型（规则版预算常量表，OWN）
//
// 概念依据：B1 §28.2 ⑤「成本模型」：云电脑/连接器托管/模型调用三项成本全都需要自己算，
//   Today 的成本结构不公开——所以本模块只给「预算估计」常量表，**不做实际计费/不声称真实价格**。
//   任务口径：单操作成本估计表（plan/confirm/chat/voice-asr/voice-tts 各档 token/时间预算常量，可 env 覆盖）
//   → estimateRun({steps}) 汇总；标注「预算模型·非实际计费」。
//
// 设计：
//   COST_TABLE 冻结常量表：{op: {label, tokensIn, tokensOut, timeMs, note}}；
//   env 覆盖（只影响本次读取，不改常量）：TOMORROW_COST_<OP>_IN_TOKENS / _OUT_TOKENS / _TIME_MS
//     （OP 大写、连字符→下划线：plan/confirm/chat/voice-asr→VOICE_ASR/voice-tts→VOICE_TTS）；
//     覆盖值必须是 ≥0 的整数（timeMs 可 0），非法覆盖被忽略并列入 warnings（不静默改预算）；
//   estimateRun({steps})：steps 为 op 字符串数组或 [{op,count}]，count 默认 1；非法输入 fail-closed；
//     汇总 tokensIn/tokensOut/tokens/timeMs，按 op 拆分。
//   输出无「实际费用/USD/账单」字段（测试断言），rule 固定「预算模型·非实际计费」。
//
// 迁移 030_graduation.sql 为生长域快照表预留；本模块纯函数无副作用。

export const COST_VERSION = 1;
export const COST_OPS = Object.freeze(['plan', 'confirm', 'chat', 'voice-asr', 'voice-tts']);
export const COST_RULE = '预算模型·非实际计费（规则版常量表，env 可覆盖；不代表真实价格/账单）';
export const COST_ENV_PREFIX = 'TOMORROW_COST_';

export const COST_TABLE = Object.freeze({
  plan: Object.freeze({ label: '文字整理（plan）', tokensIn: 1200, tokensOut: 600, timeMs: 2500, note: '规则版草案生成预算（非实测）' }),
  confirm: Object.freeze({ label: '确认与执行（confirm）', tokensIn: 800, tokensOut: 400, timeMs: 1800, note: '规则版确认+执行预算（非实测）' }),
  chat: Object.freeze({ label: '对话单轮（chat）', tokensIn: 2400, tokensOut: 800, timeMs: 6000, note: '规则版单轮对话预算（非实测）' }),
  'voice-asr': Object.freeze({ label: '语音转写（voice-asr）', tokensIn: 0, tokensOut: 0, timeMs: 1500, note: '规则版只估时间预算；ASR 若按音频时长计费需另接真实计费（未实现）' }),
  'voice-tts': Object.freeze({ label: '语音合成（voice-tts）', tokensIn: 0, tokensOut: 0, timeMs: 2000, note: '规则版只估时间预算；TTS 若按字符/时长计费需另接真实计费（未实现）' }),
});

// 红线：预算模型不得输出「实际费用/账单」类字段
export const COST_FORBIDDEN_FIELDS = Object.freeze(['usd', 'price', 'pricing', 'costUsd', 'billing', 'actualCost', 'invoice', 'charge']);

function fail(code, message, extra = {}) {
  return { ok: false, error: { code, message, ...extra } };
}
function envKey(op, field) {
  return COST_ENV_PREFIX + op.replace(/-/g, '_').toUpperCase() + '_' + field;
}
function parseOverride(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) return { invalid: true, raw: String(raw) };
  return { value: n };
}
function assertNoPricing(obj, path = '$') {
  if (!obj || typeof obj !== 'object') return true;
  for (const [k, v] of Object.entries(obj)) {
    if (COST_FORBIDDEN_FIELDS.includes(k)) throw new Error('成本模型输出出现计费字段：' + path + '.' + k);
    assertNoPricing(v, path + '.' + k);
  }
  return true;
}

/**
 * 读取生效预算表（env 覆盖；非法覆盖忽略并告警，不静默修改）。
 * @returns {ok:true, table:{op:{label,tokensIn,tokensOut,timeMs,note,overridden:[]}}, overrides:[], warnings:[], rule}
 */
export function costTable(env = process.env) {
  const e = env && typeof env === 'object' ? env : {};
  const overrides = [];
  const warnings = [];
  const table = {};
  for (const op of COST_OPS) {
    const base = COST_TABLE[op];
    const out = { ...base, overridden: [] };
    for (const [field, envField] of [['tokensIn', 'IN_TOKENS'], ['tokensOut', 'OUT_TOKENS'], ['timeMs', 'TIME_MS']]) {
      const key = envKey(op, envField);
      const parsed = parseOverride(e[key]);
      if (!parsed) continue;
      if (parsed.invalid) {
        warnings.push({ op, field, key, reason: '覆盖值非法（需 ≥0 整数），已忽略', value: parsed.raw });
        continue;
      }
      out[field] = parsed.value;
      out.overridden.push(field);
      overrides.push({ op, field, envKey: key, from: base[field], to: parsed.value });
    }
    table[op] = out;
  }
  return { ok: true, version: COST_VERSION, rule: COST_RULE, table, overrides, warnings };
}

/**
 * 汇总一次/一批操作的预算估计（纯函数）。
 * @param {{steps?:Array<string|{op:string,count?:number}>, env?:object}} [input]
 * @returns {ok:true, steps, byOp, totals, table, overrides, warnings, rule, note} | {ok:false,error}
 */
export function estimateRun(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('cost.invalid_input', '输入必须是对象');
  const rawSteps = input.steps === undefined ? [] : input.steps;
  if (!Array.isArray(rawSteps)) return fail('cost.invalid_input', 'steps 必须是数组');
  const tableRes = costTable(input.env);
  const table = tableRes.table;
  const steps = [];
  let tokensIn = 0;
  let tokensOut = 0;
  let timeMs = 0;
  for (let i = 0; i < rawSteps.length; i += 1) {
    const raw = rawSteps[i];
    let op;
    let count = 1;
    if (typeof raw === 'string') {
      op = raw.trim();
    } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      op = typeof raw.op === 'string' ? raw.op.trim() : '';
      count = raw.count === undefined ? 1 : raw.count;
    } else {
      return fail('cost.invalid_input', 'steps[' + i + '] 必须是 op 字符串或 {op,count}');
    }
    if (!COST_OPS.includes(op)) return fail('cost.invalid_input', '未知操作：' + String(op) + '（支持 ' + COST_OPS.join('/') + '）', { index: i });
    if (!Number.isInteger(count) || count < 1) return fail('cost.invalid_input', 'steps[' + i + '].count 必须是 ≥1 的整数');
    const c = table[op];
    const st = {
      op,
      label: c.label,
      count,
      tokensIn: c.tokensIn * count,
      tokensOut: c.tokensOut * count,
      timeMs: c.timeMs * count,
    };
    steps.push(st);
    tokensIn += st.tokensIn;
    tokensOut += st.tokensOut;
    timeMs += st.timeMs;
  }
  const byOp = {};
  for (const op of COST_OPS) {
    const list = steps.filter((s) => s.op === op);
    if (!list.length) continue;
    byOp[op] = {
      count: list.reduce((n, s) => n + s.count, 0),
      tokensIn: list.reduce((n, s) => n + s.tokensIn, 0),
      tokensOut: list.reduce((n, s) => n + s.tokensOut, 0),
      timeMs: list.reduce((n, s) => n + s.timeMs, 0),
    };
  }
  const result = {
    version: COST_VERSION,
    mode: 'budget',
    rule: COST_RULE,
    steps,
    byOp,
    totals: { tokensIn, tokensOut, tokens: tokensIn + tokensOut, timeMs, steps: steps.length },
    table,
    overrides: tableRes.overrides,
    warnings: tableRes.warnings,
    note: '预算模型·非实际计费：常量来自规则版档位（非实测、非账单）；voice-asr/voice-tts 只估时间预算',
  };
  assertNoPricing(result);
  return { ok: true, ...result };
}

/** 默认演示链（plan→confirm→chat）便于端点做汇总。 */
export function defaultChainSteps() {
  return ['plan', 'confirm', 'chat'];
}

export const COST = Object.freeze({
  COST_OPS,
  COST_TABLE,
  COST_RULE,
  COST_FORBIDDEN_FIELDS,
  costTable,
  estimateRun,
  defaultChainSteps,
});
