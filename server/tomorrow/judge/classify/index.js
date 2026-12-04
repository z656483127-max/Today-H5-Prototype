// L2 offline classification. Method: evidence labels; type: categorical; time: caller supplied;
// weight: no numeric scores; presentation: explainable proposals, never execution.
export const AXES = Object.freeze(Object.fromEntries(Object.entries({
 domain:['work','life','health','projects','people'],
 kind:['weather','brief','news','market','health','task','memory','insight'],
 intent:['inform','act','decide','record'], urgency:['now','today','week','later']
}).map(([key,values])=>[key,Object.freeze(values)])));
const own=(value,key)=>Object.prototype.hasOwnProperty.call(value??{},key);
// No inferred conversion from a priority grade to a time horizon.
export const P5_URGENCY_MAP=Object.freeze({low:'unknown',normal:'unknown',high:'unknown',now:'now'});
const P5_DOMAIN_MAP=Object.freeze({work:'work',personal:'life',health:'health',finance:'unknown',social:'people',news:'unknown',device:'unknown',other:'unknown'});
export function mapP5(tags={}) {
 tags=tags&&typeof tags==='object'?Object.fromEntries(Object.keys(AXES).filter(axis=>own(tags,axis)).map(axis=>[axis,tags[axis]])):{};
 const mapped={domain:(own(P5_DOMAIN_MAP,tags.domain)?P5_DOMAIN_MAP[tags.domain]:'unknown'),kind:'unknown',intent:AXES.intent.includes(tags.intent)?tags.intent:'unknown',urgency:(own(P5_URGENCY_MAP,tags.urgency)?P5_URGENCY_MAP[tags.urgency]:'unknown')};
 return {labels:mapped,sources:Object.fromEntries(Object.keys(AXES).map(axis=>[axis,{source:'p5_mapping',basis:axis==='urgency'&&mapped[axis]==='unknown'?'priority_has_no_time_evidence':'explicit_enum_mapping',input:tags[axis]??null}]))};
}
export function classifyItem(input={}) {
 input=input&&typeof input==='object'?input:{};
 const out={version:'classify.v1',unknownFlags:[],sources:{}};
 const mapped=input.p5?mapP5(input.p5):null;
 for(const [axis,values] of Object.entries(AXES)) {
  const explicit=own(input.labels,axis),value=explicit?input.labels[axis]:mapped?.labels[axis];
  out[axis]=values.includes(value)?value:'unknown';
  out.sources[axis]=explicit?{source:'structured_input',basis:out[axis]==='unknown'?'invalid_or_unknown_label':'explicit_label',input:value??null}:mapped?.sources[axis]??{source:'none',basis:'missing_evidence'};
  if(out[axis]==='unknown')out.unknownFlags.push(axis);
 }
 return out;
}
const proposal=(status,route,actions,reason)=>({status,route,actions,reason,executed:false,evidenceLevel:'B'});
export function routeClassification(labels,{gates={},feedback=null,nThreshold=null}={}) {
 // Absolute gates win even over known tags/cooldown. No state is persisted here.
 for(const gate of ['taboo','suppressed','deferred'])if(gates?.[gate]===true)return proposal('blocked',null,[],'gate:'+gate);
 if(Object.entries(AXES).some(([axis,values])=>!values.includes(labels?.[axis])))return proposal('pending_confirmation',null,[],'unknown_axis');
 if(Number.isSafeInteger(nThreshold)&&nThreshold>0&&feedback?.kind===labels.kind&&Number.isSafeInteger(feedback.dislikes)&&feedback.dislikes>=nThreshold)return proposal('proposed','cooldown',['reduce_quota','cooldown'],'same_kind_negative_feedback');
 if(labels.intent==='inform'&&['news','weather'].includes(labels.kind))return proposal('proposed','batch_card',['card'],'inform_batch_no_interrupt');
 if(labels.intent==='act')return labels.urgency==='now'?proposal('proposed','act_now',['card','notify','todo'],'act_now'):proposal('proposed','act_non_now',['card'],'act_without_notification');
 if(labels.intent==='decide')return proposal('proposed','question',['ask'],'decision_needs_options');
 if(labels.intent==='record')return proposal('proposed','record',['memory','diary'],'record_targets_require_adoption');
 return proposal('pending_confirmation',null,[],'undefined_combination');
}
export function runClassifyBypass(input,{env=process.env,...routingOptions}={}) {
 if(env.CLASSIFY_BYPASS!=='1')return {enabled:false};
 const classification=classifyItem(input);
 return {enabled:true,classification,routing:routeClassification(classification,routingOptions)};
}
