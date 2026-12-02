// 今日页 Stage B：把 Stage A 选定场景和已准入候选编排为呈现配方。
// 纯规则、零 IO；不再判断准入/投递，不读时钟、不生成候选、不改写输入。
import { SCENES } from './contracts/scenes.js';
import { selectForm } from './briefForm.js';

export function rewriteRecipe(input = {}) {
  const { actor, scene, candidates, now } = input || {};
  // actor / now 是调用方上下文；当前规则仅需场景，不猜用户状态或候选时效。
  if (!SCENES.includes(scene)) {
    return { ok: false, code: 'recipe.invalid_scene', message: '呈现配方需要已选定的工作、通勤、居家或休息场景' };
  }
  const recipe = { scene, slots: [] };
  if (candidates == null || (Array.isArray(candidates) && candidates.length === 0)) {
    return { ok: true, recipe: { ...recipe, fallback: { code: 'no_candidates' } } };
  }
  if (!Array.isArray(candidates)) {
    return { ok: true, recipe: { ...recipe, fallback: { code: 'invalid_candidates', reason: '候选必须是数组，无法编排呈现槽位' } } };
  }

  const { form } = selectForm({ scene });
  const seen = new Set();
  let invalidCount = 0;
  let duplicateCount = 0;
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)
        || typeof candidate.id !== 'string' || !candidate.id.trim()) {
      invalidCount += 1;
      continue;
    }
    // 保持原 id，避免 trim 等规范化生成输入集合中不存在的新 id。
    if (seen.has(candidate.id)) {
      duplicateCount += 1;
      continue;
    }
    seen.add(candidate.id);
    const slot = { candidateId: candidate.id, form, order: recipe.slots.length };
    // 仅复用已有事实；无 fact 的最小候选照常出槽，不补造事实。
    if (typeof candidate.fact === 'string' && candidate.fact.trim()) slot.text = candidate.fact.trim();
    recipe.slots.push(slot);
  }
  if (invalidCount || duplicateCount) {
    const reasons = [];
    if (invalidCount) reasons.push(invalidCount + ' 条候选缺少合法 id，已跳过');
    if (duplicateCount) reasons.push(duplicateCount + ' 条候选 id 重复，仅保留各 id 首次出现的候选');
    recipe.fallback = { code: 'candidates_filtered', reason: reasons.join('；') };
  }
  return { ok: true, recipe };
}
