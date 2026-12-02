import { anchorAudit } from '../anchorCheck.js';
import { layoutWithModel } from '../judge/layoutSuggestions.js';
export { layoutWithModel };

export const LAYOUT_MODEL = { llmImplemented: false };
export const LAYOUT_RULE_NOTE = '布局调整建议（规则基线）· 不猜测：无依据即空建议；真实模型未启用（llmImplemented:false）';
export const LAYOUT_MODEL_NOTE = '布局调整建议（DeepSeek · LAYOUT_PROMPT）；仅依据使用习惯输出，无依据不编造';

// gateway 入口：env.DYNAMIC_LAYOUT_MODEL==='1' 走模型（失败显式回落规则基线并如实标注 mode:'rule-fallback'，空建议）；
// 否则规则基线（空建议不猜测，不编造布局调整）。
export async function layoutProfile({ usageText, text, env = process.env, signal } = {}, request) {
  const modelOn = env && env.DYNAMIC_LAYOUT_MODEL === '1';
  if (modelOn) {
    const m = await layoutWithModel({ usageText, text, signal }, request);
    if (m.ok) {
      return {
        ok: true, llmImplemented: true, mode: 'model',
        anchorCount: m.anchorCount,
        rule: LAYOUT_MODEL_NOTE,
        suggestions: m.suggestions.map((item) => ({ ...item, note: '模型推断，待确认' })),
        note: '布局调整为模型推断（待确认）；仅依据使用习惯，不覆盖用户显式设置',
      };
    }
    return {
      ok: true, llmImplemented: true, mode: 'rule-fallback',
      fallbackReason: m.message,
      fallbackCode: m.code,
      anchorCount: m.anchorCount || anchorAudit(),
      rule: LAYOUT_RULE_NOTE,
      suggestions: [],
      note: '模型推断不可用，已回落规则基线（如实标注）；规则基线不猜测 → 空建议',
    };
  }
  return {
    ok: true, llmImplemented: false, mode: 'rule',
    anchorCount: anchorAudit(),
    rule: LAYOUT_RULE_NOTE,
    suggestions: [],
    note: '规则基线不猜测：无模型依据即空建议（不编造布局调整）',
  };
}
