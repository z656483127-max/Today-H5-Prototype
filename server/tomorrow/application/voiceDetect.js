// 方式：本轮原话及明确属于本轮的上下文。类型：社会、情绪、觉察、全局四种表达。
// 时间：逐轮判断。权重：原文命中优先，弱证据不定性、不存档。呈现：证据加置信度供回应策略使用。
import { fourVoicePrompt } from '../../../lib/prompts.js';

const voices = ['social', 'emotional', 'aware', 'clear'];
const cues = [
  ['aware', /(?:可能是我自己(?:太较真|太着急|太敏感)了|我(?:反思了一下|回想了一下)[，,]\s*问题(?:可能|也许)出在我身上)|我(?:意识到|注意到|可能是想多了|反思后发现|是不是该(?:再)?(?:忍忍|想想|等等))[^。！？；\n]{0,32}/u],
  ['clear', /我(?:确实)?(?:不知道|没看清|不确定)(?!怎么安慰)[^。！？；\n]{0,32}|两个方案各有利弊[，,]\s*我(?:还得掂量|需要再权衡)|我(?:不干了|辞职了)[，,。；]\s*(?:明天|下周|下个月|周[一二三四五六日天])(?:要|将)?去[^。！？；\n]{1,24}(?:报到|入职)/u],
  ['social', /(?:客户|老板|负责人|同事|场合|经理|领导|家人|父母|孩子|爸妈)[^。！？；\n]{0,24}(?:应该|必须|得)|(?:应该|必须|得)[^。！？；\n]{0,24}(?:客户|老板|负责人|同事|场合|经理|领导|家人|父母|孩子|爸妈)/u],
];
const unavailable = () => ({ ok: false, code: 'voice.model_unavailable', voices: [] });

export function screenVoice({ text, context = '' } = {}) {
  if (typeof text !== 'string' || !text.trim() || text.length > 2000 || typeof context !== 'string' || context.length > 2000) {
    return { ok: false, code: 'invalid_input', voices: [] };
  }
  for (const source of [text, context]) {
    const matches = cues.map(([voice, pattern]) => ({ voice, evidence: pattern.exec(source)?.[0] })).filter(row => row.evidence);
    const short = source.split(/[。！？!?,，；\n]/u).map(part => part.trim()).find(part =>
      part.length <= 8 && /总是|从不|烦死|气死|受够/u.test(part));
    const outburst = /(?:^|[。！？！\n])\s*这破(?:工作|活)我一天都(?:待|干)不下去了/u.exec(source)?.[0].trim();
    if ((short || outburst) && !/因为|所以|原因是|解释一下|比如说|举例/u.test(source)) matches.push({voice:'emotional',evidence:short || outburst});
    if (matches.length === 1) return { ok:true, basis:'rule', voices: [{...matches[0], confidence:0.85}] };
    if (matches.length > 1) break;
  }
  return unavailable();
}

export async function detectVoice(input = {}) {
  const checked = screenVoice(input || {});
  if (checked.ok || checked.code === 'invalid_input') return checked;
  const { text, context = '', llm } = input;
  if (typeof llm?.run !== 'function') return checked;
  try {
    const response = await llm.run({prompt:fourVoicePrompt(),input:{text,context}});
    if (!response?.ok || typeof response.text !== 'string' || response.text.length > 4000) return unavailable();
    const {voices:rows} = JSON.parse(response.text);
    if (!Array.isArray(rows) || rows.length > 4 || new Set(rows.map(row => row?.voice)).size !== rows.length ||
      rows.some(row => !voices.includes(row?.voice) || !Number.isFinite(row.confidence) || row.confidence < 0 || row.confidence > 1 ||
        typeof row.evidence !== 'string' || !row.evidence.trim() || row.evidence.length > 150 ||
        ![text,context].some(source => source.includes(row.evidence)))) return unavailable();
    return {ok:true,basis:'model',voices:rows.map(({voice,confidence,evidence}) => ({voice,confidence,evidence}))};
  } catch { return unavailable(); }
}
