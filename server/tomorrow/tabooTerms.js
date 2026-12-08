// 禁忌词展开（共享契约，cc 2026-12-06）：判断层（选题硬闸 / 选题复核）与生成层（写卡核对 / 模板卡）同一口径。
// 此前同义词表只在生成层：硬闸只认字面"体检"，"去医院抽血"的素材在模型不可用时经规则兜底标题原样上卡。
// 禁忌文本 ≥2 字才生效；命中 = 规整后的文本包含禁忌词或其同义/相关说法。
export const TABOO_SYNONYMS = Object.freeze({ 体检: ['复查', '抽血', '化验', '验血', '医院', '空腹', '门诊', '看病'], 失眠: ['睡不好', '睡不着'] });
const normText = (s) => String(s ?? '').replace(/\s+/g, '').toLowerCase();
export function tabooTerms(taboos = []) {
  const out = new Set();
  for (const x of Array.isArray(taboos) ? taboos : []) {
    const k = normText(typeof x === 'string' ? x : x?.text);
    if (k.length < 2) continue;
    out.add(k);
    for (const [key, syn] of Object.entries(TABOO_SYNONYMS)) if (k.includes(key)) for (const w of syn) out.add(w);
  }
  return [...out];
}
export function tabooHitsIn(text, taboos = []) { const t = normText(text); return tabooTerms(taboos).filter((k) => t.includes(k)); }
