// M06：质量签与原反馈 kind 正交。仅接收明确标注，保留旧客户端兼容的理由映射。
export const QUALITY_TAG_FEEDBACK_KIND = Object.freeze({
  irrelevant: 'not_interested',
  duplicate: 'rating',
  stale: 'rating',
  wrong_urgency: 'rating',
  over_selected: 'rating',
  under_selected: 'rating',
  incoherent: 'rating',
  unsupported_fact: 'rating',
  poor_wording: 'rating',
});
export const QUALITY_TAGS = Object.freeze(Object.keys(QUALITY_TAG_FEEDBACK_KIND));

export function normalizeQualityTags({ kind, rating, reasons, qualityTags } = {}) {
  const failed = { ok: false, code: 'invalid_input', message: '质量签必须来自预定义列表，且只能用于负向反馈' };
  if (qualityTags !== undefined && (!Array.isArray(qualityTags)
    || qualityTags.length > QUALITY_TAGS.length || !qualityTags.every((tag) => QUALITY_TAGS.includes(tag)))) return failed;
  const explicit = qualityTags ?? [];
  if (explicit.length && !(kind === 'not_interested' || kind === 'dismiss' || (kind === 'rating' && rating === 'down'))) return failed;
  const legacy = kind === 'rating' && rating === 'down' && Array.isArray(reasons)
    ? reasons.flatMap((reason) => reason === 'too_verbose' ? ['poor_wording'] : QUALITY_TAGS.includes(reason) ? [reason] : [])
    : [];
  return { ok: true, tags: [...new Set([...explicit, ...legacy])] };
}
