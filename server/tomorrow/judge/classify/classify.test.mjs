import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyItem, routeClassification, runClassifyBypass, mapP5, AXES } from './index.js';
const item = (extra={}) => ({ labels:{domain:'work',kind:'task',intent:'act',urgency:'today'}, ...extra });
const classify = value => classifyItem(value);
test('four axes require evidence, validated structured labels retain provenance',()=>{
 const c=classify(item()); for(const axis of Object.keys(AXES)){assert.equal(c[axis],item().labels[axis]);assert.ok(c.sources[axis].basis);}
 assert.deepEqual(c.unknownFlags,[]);
 const absent=classify({text:'something'}); assert.equal(absent.unknownFlags.length,4);
});
test('counterexample 1: every single unknown axis fails closed',()=>{
 for(const axis of Object.keys(AXES)){const x=item();delete x.labels[axis];const r=routeClassification(classify(x));assert.equal(r.status,'pending_confirmation');assert.deepEqual(r.actions,[]);}
});
test('all six B routing groups produce proposals only',()=>{
 for(const kind of ['news','weather'])assert.deepEqual(routeClassification(classify(item({labels:{domain:'life',kind,intent:'inform',urgency:'today'}}))).actions,['card']);
 const now=item();now.labels.urgency='now';assert.deepEqual(routeClassification(classify(now)).actions,['card','notify','todo']);
 assert.deepEqual(routeClassification(classify(item())).actions,['card']);
 for(const [intent,expected] of [['decide',['ask']],['record',['memory','diary']]]){const x=item();x.labels.intent=intent;assert.deepEqual(routeClassification(classify(x)).actions,expected);}
 const cooled=routeClassification(classify(item()),{feedback:{kind:'task',dislikes:3},nThreshold:3});assert.deepEqual(cooled.actions,['reduce_quota','cooldown']);assert.equal(cooled.evidenceLevel,'B');assert.equal(cooled.executed,false);
});
test('counterexamples 3/4: combinations matter, undefined does not default card',()=>{
 const x=item();x.labels.intent='inform';assert.equal(routeClassification(classify(x)).status,'pending_confirmation');
 x.labels.kind='news';assert.deepEqual(routeClassification(classify(x)).actions,['card']);
});
test('counterexample 5: gates precede relationship or route enhancement',()=>{
 for(const flag of ['taboo','suppressed','deferred']){const r=routeClassification(classify(item()),{gates:{[flag]:true},feedback:{kind:'task',dislikes:9},nThreshold:3});assert.equal(r.status,'blocked');assert.deepEqual(r.actions,[]);}
});
test('counterexample 6: stable, pure and idempotent without clock or state',()=>{
 const x=item();const before=JSON.stringify(x);assert.deepEqual(classify(x),classify(x));assert.equal(JSON.stringify(x),before);
});
test('off by default: no classification or input access',()=>{
 const poison=new Proxy({},{get(){throw new Error('input accessed');}});
 for(const env of [{},{CLASSIFY_BYPASS:'0'},{CLASSIFY_BYPASS:'true'}])assert.deepEqual(runClassifyBypass(poison,{env}),{enabled:false});
 assert.equal(runClassifyBypass(item(),{env:{CLASSIFY_BYPASS:'1'}}).enabled,true);
});
test('invalid explicit values never fall through to guessed labels',()=>{
 const x=item();x.labels.urgency='high';assert.equal(classify(x).urgency,'unknown');
 assert.equal(classify({labels:{domain:'finance'}}).domain,'unknown');
});

test('P5 adapter never leaks priority grades or invents time horizons',()=>{
 for(const urgency of ['low','normal','high'])assert.equal(mapP5({urgency}).labels.urgency,'unknown');
 assert.equal(mapP5({urgency:'now'}).labels.urgency,'now');
 assert.equal(mapP5({urgency:'later'}).labels.urgency,'unknown');
 assert.equal(mapP5({domain:'personal'}).labels.domain,'life');
 assert.equal(mapP5({domain:'finance'}).labels.domain,'unknown');
 assert.equal(mapP5({kind:'task'}).labels.kind,'unknown');
});
test('P5 is explicitly scoped and explicit unknown cannot be swallowed',()=>{
 assert.equal(classify({urgency:'now'}).urgency,'unknown');
 const c=classify({p5:{domain:'work',intent:'act',urgency:'now'},labels:{kind:'task',urgency:'unknown'}});
 assert.equal(c.urgency,'unknown');assert.equal(c.sources.domain.source,'p5_mapping');assert.equal(routeClassification(c).status,'pending_confirmation');
});
test('unknown still fails closed above cooldown and urgency later does not notify',()=>{
 assert.deepEqual(routeClassification(classify({}),{feedback:{kind:'task',dislikes:10},nThreshold:2}).actions,[]);
 for(const urgency of ['today','week','later']){const x=item();x.labels.urgency=urgency;assert.deepEqual(routeClassification(classify(x)).actions,['card']);}
});
test('cooldown requires same kind and explicit positive integer threshold',()=>{
 assert.equal(routeClassification(classify(item()),{feedback:{kind:'task',dislikes:20}}).route,'act_non_now');
 for(const nThreshold of [null,0,-1,NaN,1.5])assert.equal(routeClassification(classify(item()),{feedback:{kind:'task',dislikes:20},nThreshold}).route,'act_non_now');
 assert.equal(routeClassification(classify(item()),{feedback:{kind:'news',dislikes:20},nThreshold:2}).route,'act_non_now');
});
test('Cartesian routing: all four axes validated, no implicit fallback',()=>{
 for(const domain of AXES.domain)for(const kind of AXES.kind)for(const intent of AXES.intent)for(const urgency of AXES.urgency){
 const c=classify({labels:{domain,kind,intent,urgency}});const r=routeClassification(c);
 assert.equal(r.executed,false);assert.equal(r.status,intent==='inform'&&!['news','weather'].includes(kind)?'pending_confirmation':'proposed');
 }
});

test('malformed inputs and inherited map keys are unknown, not valid evidence',()=>{
 assert.equal(classify(null).unknownFlags.length,4);
 assert.equal(mapP5(null).labels.domain,'unknown');
 assert.equal(mapP5(Object.create({domain:'work',urgency:'now',intent:'act'})).labels.domain,'unknown');
 assert.equal(mapP5(Object.create({urgency:'now'})).labels.urgency,'unknown');
 assert.equal(mapP5({domain:'toString',urgency:'constructor'}).labels.domain,'unknown');
 assert.equal(mapP5({domain:'toString',urgency:'constructor'}).labels.urgency,'unknown');
 assert.equal(routeClassification(null).status,'pending_confirmation');
});
