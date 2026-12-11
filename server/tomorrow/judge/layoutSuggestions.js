import { requestModelJson } from '../../ports/structuredModel.js';
import { checkModelAnchors } from '../anchorCheck.js';
import { validLayoutSugs } from '../contracts/layoutSuggestions.js';
import { LAYOUT_PROMPT } from '../prompts/portrait.js';

// LAYOUT_PROMPT 已集中到 prompts/portrait.js（文本逐字未改，本文件只 import 使用）。

// 模型推断（异步）：使用习惯文本 → 布局建议；mocked/失败 → {ok:false,code}（调用方决定是否回落规则，绝不静默伪装）。
export async function layoutWithModel({ usageText, text, signal } = {}, request = requestModelJson) {
  const usage = typeof usageText === 'string' ? usageText.trim() : '';
  const extra = typeof text === 'string' ? text.trim() : '';
  const parts = [];
  if (usage) parts.push(usage);
  if (extra) parts.push(extra);
  const input = parts.join('\n\n').trim().slice(0, 4000);
  if (!input) return { ok: false, code: 'empty_input', message: 'usageText/text required' };
  const r = await request({
    messages: [
      { role: 'system', content: LAYOUT_PROMPT },
      { role: 'user', content: input },
    ],
    mockMessage: '真实模型未启用（mock 结果不作为布局建议）',
    temperature: 0.3,
    signal,
  });
  if (!r.ok) return r;
  const parsed = r.value;
  if (!Array.isArray(parsed?.suggestions)) return { ok: false, code: 'bad_shape', message: '模型输出缺少候选清单' };
  const suggestions = validLayoutSugs(parsed.suggestions).filter((item) => item.change);
  const checked = checkModelAnchors(suggestions, input, 'reason');
  if (!checked.ok) return checked;
  return { ok: true, suggestions: checked.items, anchorCount: checked.anchorCount, llmImplemented: true };
}
