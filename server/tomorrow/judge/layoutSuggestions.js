import { requestModelJson } from '../../ports/structuredModel.js';
import { checkModelAnchors } from '../anchorCheck.js';
import { validLayoutSugs } from '../contracts/layoutSuggestions.js';

const LAYOUT_PROMPT = `你是「Tomorrow」的界面布局顾问。基于输入中的使用习惯（哪些页面常用、哪些很少或从不打开），推断界面布局的调整建议。
可调整范围（area 仅限三种）：
- tab-order：底部导航 tab 的排序调整（常用页面提前、不常用的后移）。
- visibility：页面/入口的显示或隐藏（从不打开的入口可收起或隐藏）。
- emphasis：常用入口的强调层级（首屏突出、加大权重等）。

规则：
1. 只依据输入中有依据的部分输出建议；没有依据就不输出，绝不编造。
2. 每条建议含 area（只能取 "tab-order"|"visibility"|"emphasis"）、change（具体调整内容）、reason（逐字引用输入中一段使用习惯原文，不改写，不跨行拼接）。
3. 只输出 JSON，不要 markdown、不要解释：
{"suggestions":[{"area":"tab-order|visibility|emphasis","change":"建议","reason":"依据"}]}
4. 没有任何依据时输出 {"suggestions":[]}。`;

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
