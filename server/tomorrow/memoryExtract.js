// B3 #45 记忆抽取（gateway 设计）：真实模型路径默认禁用（llmImplemented:false）；
// 规则基线只抽取显式模板句（记住/提醒我/以后…/别再提…）→ 候选 fact **待确认**，绝不自动落库。
// 诚实红线：不静默 mock——启用标志打开但真实路径未接线时返回显式错误，不回退 mock。
export const EXTRACT_RULE_NOTE = '规则基线抽取（真实模型路径默认禁用）；候选需用户确认后落库（POST /api/tomorrow/memory）';

const TEMPLATES = [
  { re: /记住[:：]?\s*([^。！!？?\n]+)/, type: 'fact', label: '记住' },
  { re: /提醒我[:：]?\s*([^。！!？?\n]+)/, type: 'fact', label: '提醒我' },
  { re: /以后([^。！!？?\n]+)/, type: 'fact', label: '以后' },
  { re: /别再提\s*([^。！!？?\n]+)/, type: 'taboo', label: '别再提（转禁忌候选）' },
  { re: /不要(?:再)?提\s*([^。！!？?\n]+)/, type: 'taboo', label: '不要再提（转禁忌候选）' },
];

// 规则基线模板抽取（纯函数）：文本 → 候选 facts（confirmed:false，不落库）。
export function extractTemplateFacts(text = '') {
  const s = String(text || '').trim();
  const out = [];
  for (const t of TEMPLATES) {
    const m = s.match(t.re);
    if (!m) continue;
    const body = m[1].trim().replace(/[，。！!？?\s]+$/, '');
    if (!body || body.length > 1000) continue;
    out.push({
      text: body,
      scope: 'global',
      type: t.type,
      source: '对话抽取（待确认）· 模板「' + t.label + '」',
      confirmed: false,
    });
  }
  return out;
}

// gateway 入口：modelPath 默认禁用；启用标志打开但未接线 → 显式错误（不静默 mock）。
export function extractFacts({ text, turn, env = process.env } = {}) {
  if (env.TOMORROW_EXTRACT_MODEL === '1') {
    return {
      ok: false,
      object: 'error',
      code: 'capability_disabled',
      message: '真实模型抽取路径默认禁用（llmImplemented:false），规则基线不接受静默 mock',
      llmImplemented: false,
    };
  }
  const facts = extractTemplateFacts(text);
  const turnId = turn && typeof turn === 'object' && typeof turn.requestId === 'string' ? turn.requestId : null;
  return {
    ok: true,
    llmImplemented: false,
    rule: EXTRACT_RULE_NOTE,
    facts: facts.map((f) => ({ ...f, turnId })),
    note: '候选不自动落库：需用户确认后经 POST /api/tomorrow/memory 写入',
  };
}
