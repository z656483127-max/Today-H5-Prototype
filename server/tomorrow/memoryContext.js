import {createMemoryStore} from './memory.js';

export function normalizeMemoryRefs(refs = []) {
  if (!Array.isArray(refs) || refs.length > 5) throw new Error('最多选择 5 条参考记忆');
  const ids = new Set();
  return refs.map(ref => {
    if (!ref || typeof ref.factId !== 'string' || !ref.factId || !Number.isInteger(ref.version) || ref.version < 1 || ids.has(ref.factId)) throw new Error('参考记忆 ID/版本非法或重复');
    ids.add(ref.factId);
    return {factId:ref.factId,version:ref.version};
  }).sort((a,b)=>a.factId.localeCompare(b.factId));
}

export function resolveMemoryRefs(actor, refs, memoryStore = createMemoryStore()) {
  const facts = [];
  for (const ref of refs) {
    const r = memoryStore.get(actor, ref.factId);
    if (!r.ok) return {ok:false,status:r.code === 'storage_error' ? 503 : r.code === 'forbidden' ? 403 : 409,error:r.code === 'storage_error' ? '参考记忆存储不可用' : '参考记忆已删除、过期或不可用，请重新选择'};
    if (r.fact.scope !== 'global' || r.fact.version !== ref.version) return {ok:false,status:409,error:'参考记忆版本或作用域已变化，请重新选择'};
    facts.push(r.fact);
  }
  return {ok:true,facts};
}

// Context is advisory user testimony: never turn it into an extra task or verified evidence.
export function withMemoryDraft(draft, facts) {
  if (!draft || !facts.length) return draft;
  return {...draft,
    items:draft.items.map(item=>({...item,confirmNeeded:true})),
    uncertainties:[...new Set([...draft.uncertainties, '本次参考了用户声明；请核对这些声明是否仍适用，规则不会据此自动补全时间或联系人。'])],
    memoryContext:facts.map(f=>({factId:f.factId,version:f.version,text:f.text,source:f.source,provenance:'user_statement'}))
  };
}
