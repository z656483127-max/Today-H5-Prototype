// B3 #45 记忆抽取（gateway · 2026-11-30 接线）
// 双路径：① 真模型（TOMORROW_EXTRACT_MODEL=1 + DeepSeek key → memoryExtractionPrompt → JSON 候选）
//         ② 规则模板（默认；显式模板句「记住/提醒我/以后/别再提」）
// 诚实红线：候选 confirmed:false，绝不自动落库；模型失败→显式回落模板并如实标注（不静默、不伪装成功）。
import { complete } from '../../lib/llm.js';
import { anchorAudit, checkModelAnchors } from './anchorCheck.js';
import { memoryExtractionPrompt } from '../../lib/prompts.js';

export const EXTRACT_RULE_NOTE = '规则基线抽取（真实模型路径默认禁用）；候选需用户确认后落库（POST /api/tomorrow/memory）';
export const EXTRACT_MODEL_NOTE = '模型抽取（DeepSeek · memoryExtractionPrompt）；候选需用户确认后落库，不自动写入';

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
      // 模板句是用户亲口说 → stated；主体 self（规则模板抽不出 agent/other）
      subject: 'self',
      certainty: 'stated',
      source: '对话抽取（待确认）· 模板「' + t.label + '」',
      confirmed: false,
    });
  }
  return out;
}

// 模型抽取（异步）：文本 → 候选 facts；失败返回 ok:false（调用方决定是否回落模板，绝不静默伪装成功）。
export async function extractFactsWithModel({ text, signal } = {}) {
  const input = String(text || '').trim().slice(0, 2000);
  if (!input) return { ok: false, code: 'empty_input', message: 'text required' };
  const r = await complete({
    messages: [
      { role: 'system', content: memoryExtractionPrompt({ requireEvidence: true }) },
      { role: 'user', content: input },
    ],
    json: true,
    temperature: 0.2,
    signal,
  });
  if (!r || r.ok === false) return { ok: false, code: (r && r.code) || 'provider_error', message: (r && r.message) || 'model failed' };
  if (r.mocked) return { ok: false, code: 'model_not_enabled', message: '真实模型未启用（mock 结果不作为记忆候选）' };
  let parsed = null;
  try { parsed = JSON.parse(r.content || '{}'); } catch (_) { return { ok: false, code: 'bad_json', message: '模型输出不是合法 JSON' }; }
  if (!Array.isArray(parsed?.memories)) return { ok: false, code: 'bad_shape', message: '模型输出缺少候选清单' };
  const arr = parsed.memories;
  const facts = arr
    .map((m) => ({
      text: typeof m?.content === 'string' ? m.content.trim() : '',
      evidence: typeof m?.evidence === 'string' ? m.evidence : '',
      scope: 'global',
      type: 'fact',
      domain: (m && typeof m.domain === 'string') ? m.domain : null,
      // 新坐标（宪法）：模型抽取都是「推断」，主体从模型输出取（缺省 self）
      subject: ['self', 'agent', 'other'].includes(m && m.subject) ? m.subject : 'self',
      certainty: 'inferred',
      source: '对话抽取（模型 · 待确认）',
      confirmed: false,
    }))
    .filter((f) => f.text && f.text.length <= 1000)
    .slice(0, 5);
  const checked = checkModelAnchors(facts, input, 'evidence');
  if (!checked.ok) return checked;
  return { ok: true, facts: checked.items, anchorCount: checked.anchorCount, llmImplemented: true };
}

// gateway 入口：模型启用则走模型（失败显式回落模板）；未启用走模板。
export async function extractFacts({ text, turn, env = process.env, signal } = {}) {
  const turnId = turn && typeof turn === 'object' && typeof turn.requestId === 'string' ? turn.requestId : null;
  const modelOn = env.TOMORROW_EXTRACT_MODEL === '1';
  if (modelOn) {
    const m = await extractFactsWithModel({ text, signal });
    if (m.ok) {
      return {
        ok: true, llmImplemented: true, mode: 'model',
        anchorCount: m.anchorCount,
        rule: EXTRACT_MODEL_NOTE,
        facts: m.facts.map((f) => ({ ...f, turnId })),
        note: '候选不自动落库：需用户确认后经 POST /api/tomorrow/memory 写入',
      };
    }
    // 模型失败：显式回落规则模板，如实标注原因（不静默 mock、不伪装成功）
    const facts = extractTemplateFacts(text);
    return {
      ok: true, llmImplemented: true, mode: 'rule-fallback',
      fallbackReason: m.message,
      fallbackCode: m.code,
      anchorCount: m.anchorCount || anchorAudit(),
      rule: EXTRACT_RULE_NOTE,
      facts: facts.map((f) => ({ ...f, turnId })),
      note: '模型抽取不可用，已回落规则模板（如实标注）；候选仍需确认才落库',
    };
  }
  const facts = extractTemplateFacts(text);
  return {
    ok: true, llmImplemented: false, mode: 'rule',
    anchorCount: anchorAudit(),
    rule: EXTRACT_RULE_NOTE,
    facts: facts.map((f) => ({ ...f, turnId })),
    note: '候选不自动落库：需用户确认后经 POST /api/tomorrow/memory 写入',
  };
}
