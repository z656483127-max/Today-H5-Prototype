import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCondition as evaluate, CONDITIONS } from './conditionEngine.js';
const at=(h)=>new Date(2026,11,2,h).getTime();
const run=(condition,ctx={},now=at(8))=>evaluate({actor:'fixture',condition,ctx,now});
test('daily and overnight registry windows preserve boundaries',()=>{
 assert.equal(run('nightly.morning',{},at(6)).satisfied,true);
 assert.equal(run('nightly.morning',{},at(12)).satisfied,false);
 assert.equal(run('nightly.night',{},at(23)).satisfied,true);
 assert.equal(run('nightly.night',{},at(5)).satisfied,true);
 assert.equal(run('push.before-nine',{},at(9)).satisfied,false);
 assert.ok(Object.isFrozen(CONDITIONS));
});
test('due windows preserve 60 minute before/after edges',()=>{
 const dueAt=at(12);
 assert.equal(run('proactive.ahead',{dueAt},dueAt-3600000).satisfied,true);
 assert.equal(run('proactive.ahead',{dueAt},dueAt).satisfied,false);
 assert.equal(run('proactive.due',{dueAt},dueAt+3600000).satisfied,true);
 assert.equal(run('proactive.due',{dueAt},dueAt+3600001).satisfied,false);
});
test('declarative all combines scene and task state',()=>{
 const condition={type:'all',conditions:[{type:'scene',values:['home']},{type:'task-state',values:['queued']}]};
 assert.equal(run(condition,{scene:'home',taskStatus:'queued'}).satisfied,true);
 assert.equal(run(condition,{scene:'work',taskStatus:'queued'}).satisfied,false);
});
test('memory signal and any combinations are explicit',()=>{
 assert.equal(run({type:'memory-change'},{memoryChanged:false}).satisfied,false);
 assert.equal(run({type:'any',conditions:[{type:'memory-change'},{type:'scene',values:['home']}]},{memoryChanged:true,scene:'work'}).satisfied,true);
});
test('invalid unknown conditions fail closed',()=>{
 assert.equal(run('missing').ok,false);
 assert.equal(run('proactive.due',{dueAt:null}).ok,false);
 assert.equal(run({type:'all',conditions:[]}).ok,false);
 assert.equal(evaluate({actor:'',condition:'nightly.night'}).ok,false);
});
test('device context remains explicit unavailable',()=>{
 assert.deepEqual(run({type:'device'}),{ok:false,satisfied:false,basis:'device_context_unavailable'});
});
test('cyclic declarations and null context fail closed without throwing',()=>{
 const cycle={type:'all',conditions:[]}; cycle.conditions.push(cycle);
 assert.equal(run(cycle).ok,false);
 assert.equal(evaluate({actor:'fixture',condition:'proactive.due',ctx:null}).ok,false);
 assert.equal(evaluate(null).ok,false);
});
