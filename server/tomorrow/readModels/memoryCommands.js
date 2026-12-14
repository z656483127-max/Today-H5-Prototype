// L3 bridge: manual writes are authorized before calling pure memory transformations.
import {requireMemoryEdit} from './memoryAuthorization.js';
import {tabooize,restoreFact,correctFact,pinFact} from '../memoryTaboo.js';
import {refresh} from '../memoryRefresh.js';
export function setMemoryMode(store,actor,id,body) {
 return requireMemoryEdit(actor) || (body.mode==='taboo'?tabooize(store,actor,id,body.version):body.mode==='fact'?restoreFact(store,actor,id,body.version):body.mode==='pin'?pinFact(store,actor,id,body.version,body.pinned===true):correctFact(store,actor,id,body.version,body.text,{source:body.source}));
}
export function refreshMemory(store,actor,id,body) {
 return requireMemoryEdit(actor) || refresh(store,actor,id,body.version,{evidence:body.evidence});
}
