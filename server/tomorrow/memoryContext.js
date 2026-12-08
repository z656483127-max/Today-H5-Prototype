import {createMemoryStore, withoutDeniedMemories} from './memory.js';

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
  if (!refs.length) return {ok:true, facts:[]};
  // Evaluate every selected version and its denials against the same owner snapshot.
  const snapshot = memoryStore.list({actor, scope:'global'});
  if (!snapshot.ok) return {ok:false,status:503,error:'参考记忆存储不可用'};
  const eligible = new Map(withoutDeniedMemories(snapshot.items).map(f => [f.factId, f]));
  const facts = [];
  for (const ref of refs) {
    const fact = eligible.get(ref.factId);
    if (!fact) {
      // Preserve the existing ownership and storage error contracts without reviving a rejected reference.
      const lookup = memoryStore.get(actor, ref.factId);
      if (lookup.code === 'forbidden') return {ok:false,status:403,error:'参考记忆不可用'};
      if (lookup.code === 'storage_error') return {ok:false,status:503,error:'参考记忆存储不可用'};
      return {ok:false,status:409,code:'memory.reference_unavailable',error:'参考记忆已失效，请重新选择'};
    }
    if (fact.version !== ref.version) return {ok:false,status:409,error:'参考记忆版本已变化，请重新选择'};
    facts.push(fact);
  }
  return {ok:true,facts};
}

// Context is advisory user testimony: never turn it into an extra task or verified evidence.
export function withMemoryDraft(draft, facts) {
  if (!draft) return draft;
  const selected = withoutDeniedMemories(facts);
  const { memoryContext: previous, ...base } = draft;
  if (!selected.length) return previous === undefined ? draft : base;
  return {...base,
    items:draft.items.map(item=>({...item,confirmNeeded:true})),
    uncertainties:[...new Set([...draft.uncertainties, '本次参考了用户声明；请核对这些声明是否仍适用，规则不会据此自动补全时间或联系人。'])],
    memoryContext:selected.map(f=>({factId:f.factId,version:f.version,text:f.text,source:f.source,provenance:'user_statement'}))
  };
}
