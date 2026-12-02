import { createHash } from 'node:crypto';
import { normalizeMemoryRefs, resolveMemoryRefs, withMemoryDraft } from '../tomorrow/memoryContext.js';
import { configuredModelPreview } from '../tomorrow/modelPreview.js';
import { rulePlanDraft } from '../tomorrow/plannerDraft.js';

// Persist detached JSON and the original evidence. Referenced memory is revalidated on read.
function snapshot(draft) {
  if (!draft || typeof draft.title !== 'string' || !draft.title.trim() ||
      !Array.isArray(draft.items) || !draft.items.length || draft.items.length > 20 ||
      !Array.isArray(draft.uncertainties) || draft.uncertainties.some(u => typeof u !== 'string') ||
      typeof draft.evidence?.sourceText !== 'string' || !Array.isArray(draft.evidence.quotes) ||
      draft.evidence.quotes.some(q => typeof q !== 'string')) return null;

  // Historical drafts may predate the optional evidence fields.
  const evidence = draft.evidence;
  if (evidence.refs !== undefined && (!Array.isArray(evidence.refs) || evidence.refs.some(r => typeof r !== 'string'))) return null;
  for (const field of ['url', 'occurredAt', 'freshUntil']) {
    if (evidence[field] != null && typeof evidence[field] !== 'string') return null;
  }
  if (draft.items.some(item => !item || typeof item.what !== 'string' || !item.what.trim() ||
      (item.when !== null && typeof item.when !== 'string') || typeof item.sourceQuote !== 'string' ||
      typeof item.confirmNeeded !== 'boolean')) return null;
  const { memoryContext, ...base } = draft;
  return JSON.parse(JSON.stringify({ ...base, schemaVersion: base.schemaVersion || 'run-draft-v1' }));
}

export function prepareRulePlan(text, { historicalRecord, freeze = false } = {}) {
  const generated = rulePlanDraft(text, historicalRecord);
  return generated.ok && freeze ? { ...generated, draft: snapshot(generated.draft) } : generated;
}

export async function prepareModelRunDraft(request) {
  const generated = await configuredModelPreview(request);
  return generated.ok ? { ...generated, draft: snapshot(generated.draft) } : generated;
}

export function readFrozenPlan(run) {
  const draft = snapshot(run.draft);
  if (!Number.isInteger(run.draftVersion) || run.draftVersion < 1 || !draft) {
    return { ok: false, status: 409, error: '缺少有效草案快照，请重新预览', code: 'legacy_preview_required' };
  }
  if (draft.mode !== (run.plannerMode === 'fake' ? 'fake-model' : 'rule')) {
    return { ok: false, status: 409, error: '草案模式不一致，请重新整理', code: 'invalid_snapshot' };
  }
  return { ok: true, draft };
}

export function payloadHashOf(text, refs = [], mode = 'rule') {
  const payload = 'payload|' + String(text).trim() + (refs.length ? '|memory:' + JSON.stringify(refs) : '') + (mode === 'rule' ? '' : '|mode:' + mode);
  return createHash('sha256').update(payload).digest('hex');
}

// The normalized references and mode are part of the persisted operation fingerprint.
export function prepareRunPayload(text, memoryRefs, mode) {
  let refs;
  try {
    refs = normalizeMemoryRefs(memoryRefs);
  } catch (error) {
    return {ok:false,status:400,error:error.message,code:undefined};
  }
  return {ok:true, text, refs, payloadHash:payloadHashOf(text,refs,mode)};
}

// Retrieve the explicitly referenced versions before letting a mutable draft use them.
export function resolveRunDraft(actor, refs, memoryStore, draft) {
  const context = resolveMemoryRefs(actor, refs, memoryStore);
  return context.ok ? {ok:true, draft:withMemoryDraft(draft,context.facts)} : context;
}
