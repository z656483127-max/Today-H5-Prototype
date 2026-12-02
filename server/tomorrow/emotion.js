// Presentation cues from explicit wording, without persisted mood or user profiling.
export const EMOTION_PILLARS = Object.freeze([
  '好奇', '开心', '期待', '平静', '满足', '感激', '喜爱', '焦虑', '难过',
  '生气', '疲惫', '压力', '困惑', '犹豫', '警惕', '无聊', '失望', '自豪',
]);
const MARKERS = [
  ['好奇', /好奇|想了解/u], ['开心', /开心|高兴|快乐/u],
  ['期待', /期待|盼望/u], ['平静', /平静|安心/u], ['满足', /满足|知足/u],
  ['感激', /感谢|感激|谢谢/u], ['喜爱', /喜欢|喜爱|热爱/u],
  ['焦虑', /焦虑|担心|紧张/u], ['难过', /难过|伤心|悲伤/u],
  ['生气', /生气|气死|愤怒/u], ['疲惫', /疲惫|好累|很累|累坏/u],
  ['压力', /压力|喘不过气/u], ['困惑', /困惑|不明白|搞不懂/u],
  ['犹豫', /犹豫|拿不定主意/u], ['警惕', /警惕|提防/u],
  ['无聊', /无聊|没意思/u], ['失望', /失望|心灰意冷/u], ['自豪', /自豪|骄傲/u],
];
export function deriveEmotion(args) {
  try {
    const { actor, text } = args ?? {};
    if (typeof actor !== 'string' || !actor.trim() || typeof text !== 'string' || !text.trim()) {
      return { ok: false, code: 'invalid_input' };
    }
    const matches = [];
    for (const [pillar, pattern] of MARKERS) {
      const match = pattern.exec(text);
      if (!match) continue;
      // Suppress a directly negated cue. This vector reflects wording, not diagnosis.
      const prefix = text.slice(Math.max(0, match.index - 5), match.index);
      if (/(?:不|没|没有|并非|不是|不再|一点也不)$/u.test(prefix)) continue;
      matches.push(pillar);
    }
    if (/不开心/u.test(text) && !matches.includes('难过')) matches.push('难过');
    const emotion = { primary: matches[0] ?? '平静', intensity: matches.length ? 0.7 : 0.2 };
    if (matches.length > 1) emotion.secondary = matches[1];
    return { ok: true, emotion, basis: 'rule' };
  } catch { return { ok: false, code: 'invalid_input' }; }
}
