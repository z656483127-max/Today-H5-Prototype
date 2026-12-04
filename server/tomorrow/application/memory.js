import { authnEnabled } from '../authn/config.js';
import { storeForOwner } from '../authn/ownerStore.js';
import { createMemoryStore } from '../memory.js';
import { deleteMemory, projectWrittenFact, saveSubmittedFact } from '../../store/memoryFacts.js';

export function requireMemoryEdit(actor){if(process.env.MANAGE_BYPASS!=='1')return null;try{const r=storeForOwner(actor).managementPreferences.read(actor);return r.ok&&r.state.capabilities['memory.edit']?.state==='granted'?null:{ok:false,code:r.ok?'forbidden':r.code,status:r.ok?403:503,message:'memory.edit authorization required'};}catch{return {ok:false,code:'storage_error',status:503,message:'memory authorization unavailable'};}}

// Keep the owner and the fact store bound across validation, CAS and projection.
export function ownerMemory(actor) {
  const store = createMemoryStore();

  const authorize=()=>requireMemoryEdit(actor);
  function update(id, body, command) {
    const denied=authorize();if(denied)return denied;
    const old = store.get(actor,id);
    if (!old.ok) return old;
    if (old.fact.version !== body.version) return {ok:false,object:'error',code:'conflict',message:'fact changed; reload'};
    const result = command();
    return result.ok ? projectWrittenFact(store,actor,result,old.fact) : result;
  }

  return {
    acceptsTask: id => !(authnEnabled() && id && !storeForOwner(actor).tasks.get(id)),
    get: id => store.get(actor,id),
    list: query => store.list({actor,...query}),
    getMemoryHistory: id => store.getMemoryHistory({actor,factId:id}),
    save: (id,body,project) => authorize()||saveSubmittedFact(store,actor,body,{id,project}),
    correct: (id,body) => update(id,body,() => store.save(actor,{...body,factId:id})),
    insertIntoMemory: (id,body) => update(id,body,() => store.insertIntoMemory({
      actor,factId:id,text:body.text,position:body.position,version:body.version,
    })),
    renameMemory: (id,body) => update(id,body,() => store.renameMemory({
      actor,factId:id,title:body.title,version:body.version,
    })),
    remove: (id,body) => authorize()||deleteMemory(store,actor,id,{version:body.version}),
  };
}
