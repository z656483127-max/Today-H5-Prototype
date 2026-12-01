// B3 #40 四我卡位（gateway 设计，规则基线，OWN）——诚实红线：真实模型路径默认禁用（llmImplemented:false），
// 规则基线只产 null/低置信候选，绝不静默回退 mock 冒充真实推断。
// 2026-11-30 接真模型（gateway 第 2 个，学 memoryExtract）：fourSelfWithModel/selfProfile，
// env.FOUR_SELF_MODEL==='1' 才走模型；失败显式回落规则基线并如实标注 mode:'rule-fallback'（不静默 mock）。
// 四我（A0 三 四我模型，规则基线用）：自我（具体务实倾向）/ 真我（情绪表达充分）/ 超我（概念与规范倾向）/ 无我（不落框）。
// 规则基线：minObs≥5 才允许产出候选（confidence 恒 'low' + basis 说明），样本不足 null（红线4）；
// 单一模式占比 ≥60% 才给出候选，无主导模式仍 null。用户自述（L1）优先于任何候选。
// 模型路径（B3 #40 Muse 模块 4）：四我为 本体我/社会我/理想我/投射我（白名单 FOUR_SELF_MODEL_VALUES）。
import { complete } from '../../lib/llm.js';
import { anchorAudit, checkModelAnchors } from './anchorCheck.js';
import { fourSelfPrompt } from '../../lib/prompts.js';

export const FOUR_SELF_VALUES = ['自我', '真我', '超我', '无我'];
export const FOUR_SELF_MODEL = { llmImplemented: false };

export const FOUR_SELF_RULE = '四我卡位（规则基线）· 样本不足为 null 不猜测；真实推断未接入（llmImplemented:false）';

// 纯函数：fourSelfOf({observations, selfStatedFourSelf, minObs}) → 快照（不改输入，无副作用）
//   observations: [{date, signals:{tone,abstraction,...}}]（personProfile 观察序列）
//   selfStatedFourSelf: L1 自述（优先；自述非推断，confidence:'self-stated'）
export function fourSelfOf({ observations = [], selfStatedFourSelf = null, minObs = 5 } = {}) {
  const n = Number.isFinite(minObs) && minObs > 0 ? minObs : 5;
  const obs = Array.isArray(observations) ? observations.filter((o) => o && o.signals && typeof o.signals === 'object') : [];

  if (typeof selfStatedFourSelf === 'string' && selfStatedFourSelf.trim()) {
    return {
      object: 'fourSelf',
      rule: FOUR_SELF_RULE,
      llmImplemented: FOUR_SELF_MODEL.llmImplemented,
      fourSelf: { value: selfStatedFourSelf.trim(), confidence: 'self-stated', basis: '用户自述（L1）' },
      sampleCount: obs.length,
      minObs: n,
    };
  }
  if (obs.length < n) {
    return {
      object: 'fourSelf',
      rule: FOUR_SELF_RULE,
      llmImplemented: FOUR_SELF_MODEL.llmImplemented,
      fourSelf: null,
      sampleCount: obs.length,
      minObs: n,
    };
  }
  // 规则基线候选：单一信号模式占比 ≥60% 才产出；恒低置信
  const ratio = (pred) => obs.filter(pred).length / obs.length;
  let value = null;
  let basis = null;
  if (ratio((o) => o.signals.abstraction === 'abstract') >= 0.6) { value = '超我'; basis = '弱先验：表达高度抽象（概念/规范倾向）'; }
  else if (ratio((o) => o.signals.tone === 'strong') >= 0.6) { value = '真我'; basis = '弱先验：情绪表达充分'; }
  else if (ratio((o) => o.signals.abstraction === 'concrete') >= 0.6) { value = '自我'; basis = '弱先验：表达具体务实'; }
  return {
    object: 'fourSelf',
    rule: FOUR_SELF_RULE,
    llmImplemented: FOUR_SELF_MODEL.llmImplemented,
    fourSelf: value ? { value, confidence: 'low', basis } : null,
    sampleCount: obs.length,
    minObs: n,
  };
}

// B3 #40 模型推断白名单（Muse 模块 4 四我）：本体我/社会我/理想我/投射我
export const FOUR_SELF_MODEL_VALUES = ['本体我', '社会我', '理想我', '投射我'];
export const FOUR_SELF_MODEL_NOTE = '四我推断（DeepSeek · fourSelfPrompt）；推断候选不覆盖用户自述（L1）';

// 白名单校验（纯函数）：模型输出 selves → 合法条目（name 白名单、去重、scenes/evidence 清洗与上限）。
export function validSelves(arr) {
  if (!Array.isArray(arr)) return [];
  const seen = new Set();
  const out = [];
  for (const s of arr) {
    if (!s || typeof s !== 'object') continue;
    const name = typeof s.name === 'string' ? s.name.trim() : '';
    if (!FOUR_SELF_MODEL_VALUES.includes(name)) continue;
    if (seen.has(name)) continue;
    seen.add(name);
    const clean = (v) => (Array.isArray(v)
      ? v.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim())
      : []);
    out.push({ name, scenes: clean(s.scenes).slice(0, 5), evidence: clean(s.evidence).slice(0, 5) });
  }
  return out;
}

// 模型推断（异步）：memories/text → 四我候选；mocked/失败 → {ok:false,code}（调用方决定是否回落规则基线，绝不静默伪装）。
export async function fourSelfWithModel({ memories, text, signal } = {}) {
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
      { role: 'system', content: fourSelfPrompt() },
      { role: 'user', content: input },
    ],
    json: true,
    temperature: 0.3,
    signal,
  });
  if (!r || r.ok === false) return { ok: false, code: (r && r.code) || 'provider_error', message: (r && r.message) || 'model failed' };
  if (r.mocked) return { ok: false, code: 'model_not_enabled', message: '真实模型未启用（mock 结果不作为四我推断）' };
  let parsed = null;
  try { parsed = JSON.parse(r.content || '{}'); } catch (_) { return { ok: false, code: 'bad_json', message: '模型输出不是合法 JSON' }; }
  if (!Array.isArray(parsed?.selves)) return { ok: false, code: 'bad_shape', message: '模型输出缺少候选清单' };
  const selves = validSelves(parsed.selves);
  const checked = checkModelAnchors(selves, input, 'evidence');
  if (!checked.ok) return checked;
  return { ok: true, selves: checked.items, anchorCount: checked.anchorCount, llmImplemented: true };
}

// gateway 入口：env.FOUR_SELF_MODEL==='1' 走模型（失败显式回落规则基线并如实标注 mode:'rule-fallback'）；
// 否则规则基线（空 selves 不猜测，红线4）。
export async function selfProfile({ memories, text, env = process.env, signal } = {}) {
  const modelOn = env && env.FOUR_SELF_MODEL === '1';
  if (modelOn) {
    const m = await fourSelfWithModel({ memories, text, signal });
    if (m.ok) {
      return {
        ok: true, llmImplemented: true, mode: 'model',
        anchorCount: m.anchorCount,
        rule: FOUR_SELF_MODEL_NOTE,
        selves: m.selves.map((s) => ({
          key: 'fourSelf', name: s.name, scenes: s.scenes, evidence: s.evidence,
          confidence: 'inferred', active: true, note: '模型推断，待确认',
        })),
        note: '四我为模型推断（待确认），不覆盖用户自述（L1）',
      };
    }
    // 模型失败：显式回落规则基线，如实标注原因（不静默 mock、不伪装成功）
    return {
      ok: true, llmImplemented: true, mode: 'rule-fallback',
      fallbackReason: m.message,
      fallbackCode: m.code,
      anchorCount: m.anchorCount || anchorAudit(),
      rule: FOUR_SELF_RULE,
      selves: [],
      note: '模型推断不可用，已回落规则基线（如实标注）；规则基线不猜测 → 空 selves',
    };
  }
  return {
    ok: true, llmImplemented: false, mode: 'rule',
    anchorCount: anchorAudit(),
    rule: FOUR_SELF_RULE,
    selves: [],
    note: '规则基线不猜测（红线4）：空 selves 即无卡位；用户自述以自述接口（fourSelfOf）为准',
  };
}
