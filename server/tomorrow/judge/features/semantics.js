// Offline feature authority. No storage/model access; every time-dependent feature receives one clock.
import {createHash} from 'node:crypto';
export const RULE_VERSION = 'features.v2';
export const IMPORTANCE_STATES = Object.freeze(['important','not_important','unknown']);
export const URGENCY_STATES = Object.freeze(['overdue','due_soon','scheduled','no_deadline','unknown']);
export const NOVELTY_STATES = Object.freeze(['first_seen','updated','duplicate','unknown']);
export const ACTION_STATES = Object.freeze(['actionable','needs_info','unavailable','unknown']);
export const EVIDENCE_STATES = Object.freeze(['provided','to_verify','missing','conflicting']);
export function timestamp(value) {
  if(typeof value==='number')return Number.isFinite(value)&&Math.abs(value)<=8.64e15?value:NaN;
  if(typeof value!=='string'||!value.trim())return NaN;
  return Date.parse(value);
}
export function clock(value) {
  if(typeof value!=='number'||!Number.isFinite(value)||Math.abs(value)>8.64e15)throw new TypeError('invalid nowMs clock');
  return value;
}
function canonical(value) {
  if(value===undefined)return {$undefined:true};
  if(typeof value==='number'&&!Number.isFinite(value))return {$number:String(value)};
  if(Array.isArray(value))return value.map(canonical);
  if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]));
  return value;
}
export const inputFingerprint=value=>createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
const result=(value,reasons=[],basis='rule')=>({value,basis,reasons,evidenceRef:[]});
export function importanceFeature({text='',explicitStance=null,relAdvice=null}={}) {
  if(IMPORTANCE_STATES.includes(explicitStance))return result(explicitStance,['explicit_stance'],'user');
  if(explicitStance!==null&&explicitStance!==undefined)return result('unknown',['invalid_explicit_stance']);
  const t=String(text??'');
  if(/(?:不是|并非|不太)(?:很)?重要/u.test(t))return result('unknown',['negated_importance']);
  // Unresolved attribution/quotation is insufficient to call something the user's own stance.
  if(/他说|她说|对方说|[“”「」]/u.test(t))return result('unknown',['attribution_unresolved']);
  const positive=/(很重要|重要|必须|务必|一定(?:要|得)|关键)/u.exec(t);
  const negative=/(不重要|无所谓|随便|不用管|小事)/u.exec(t);
  const negatedSmall=/不是(?:什么)?小事|不算小事|并非小事/u.test(t);
  const meaningfulNegative=negative&&!negatedSmall;
  // Negated positive expressions are not positive evidence.
  const meaningfulPositive=/(很重要|重要|必须|务必|一定(?:要|得)|关键)/u.test(t.replace(/不重要|不必|不用|无需|不一定/gu,''));
  if(meaningfulPositive&&meaningfulNegative)return result('unknown',['conflicting_text_stances']);
  if(meaningfulPositive||negatedSmall)return {...result('important',['explicit_positive'],'user'),matchedQuote:positive?.[0]||'不是小事'};
  if(meaningfulNegative)return {...result('not_important',['explicit_negative'],'user'),matchedQuote:negative[0]};
  if(/不急|不需要|无需|不用|没有|不是|并非/u.test(t))return result('unknown',['negated_or_ambiguous']);
  const hit=/(报价|合同|评审|截止|月底|报销|付款|面试|医院|考试|客户|上线|封版|交付|签约|急)/u.exec(t);
  if(hit)return {...result('important',['rule_keyword:'+hit[0]]),matchedQuote:hit[0]};
  // Core relation alone does not establish importance; business relations may need restraint.
  return result('unknown',[relAdvice?'relation_without_importance_evidence':'no_importance_evidence']);
}
// v2 explicitly uses absolute deadlines/rolling 24h, not the calendar policy windowOf.
// Snapshot adapter supplies dueOfTask precision/grace; this does not change production ordering.
export function urgencyFeature({dueAt,graceUntil=null,nowMs=Date.now()}={}) {
  const now=clock(nowMs);
  if(dueAt===null)return result('no_deadline',['explicit_no_deadline']);
  const due=timestamp(dueAt);if(!Number.isFinite(due))return result('unknown',['missing_or_invalid_deadline']);
  const grace=timestamp(graceUntil),effective=Number.isFinite(grace)?Math.max(due,grace):due;
  if(now>=effective)return {...result('overdue',['deadline_reached']),deltaMs:due-now};
  if(due-now<=86400000)return {...result('due_soon',['within_24h_or_grace']),deltaMs:due-now};
  return {...result('scheduled',['future_deadline']),deltaMs:due-now};
}
export function noveltyFeature({owner=null,identityKey=null,history=[],contentHash=null,windowMs=604800000,nowMs=Date.now(),historyCoverage=null,observationId=null}={}) {
  const now=clock(nowMs);
  if(!owner||!identityKey||typeof contentHash!=='string'||!contentHash)return result('unknown',['missing_scope_or_comparison_hash']);
  if(!Array.isArray(history)||!Number.isFinite(windowMs)||windowMs<=0)return result('unknown',['invalid_history']);
  const comparable=history.filter(h=>h&&h.owner===owner&&h.identityKey===identityKey&&(!observationId||h.id!==observationId)).map(h=>({...h,time:timestamp(h.observedAt)}))
    .filter(h=>Number.isFinite(h.time)&&h.time>=now-windowMs&&h.time<=now)
    .sort((a,b)=>b.time-a.time||String(a.id??'').localeCompare(String(b.id??'')));
  if(!comparable.length){
    const c=historyCoverage;
    const covered=c?.complete===true&&c.owner===owner&&timestamp(c.fromMs)<=now-windowMs&&timestamp(c.throughMs)>=now;
    return result(covered?'first_seen':'unknown',[covered?'complete_window_no_match':'incomplete_history_coverage']);
  }
  const latest=comparable[0];
  if(typeof latest.contentHash!=='string'||!latest.contentHash)return result('unknown',['missing_historical_hash']);
  const tied=comparable.filter(h=>h.time===latest.time);
  if(new Set(tied.map(h=>h.contentHash)).size>1)return result('unknown',['ambiguous_latest_revision']);
  return result(contentHash===latest.contentHash?'duplicate':'updated',[contentHash===latest.contentHash?'same_content':'content_changed']);
}
export function actionabilityFeature({gaps=null,toolsAvailable=null}={}) {
  if(!Array.isArray(gaps)||typeof toolsAvailable!=='boolean'||gaps.some(g=>!g||typeof g.missing!=='boolean'))return result('unknown',['missing_or_invalid_action_inputs']);
  const missing=gaps.filter(g=>g.missing).length;
  if(missing)return result('needs_info',['pending_gaps:'+missing]);
  return result(toolsAvailable?'actionable':'unavailable',[toolsAvailable?'gaps_satisfied_and_tool_available':'tool_unavailable']);
}
export function evidenceStatusFeature({evidence=[],nowMs=Date.now()}={}) {
  const now=clock(nowMs);
  if(!Array.isArray(evidence))return result('missing',['invalid_evidence_container']);
  const rows=evidence.filter(e=>e&&typeof e==='object'&&!Array.isArray(e)&&(typeof e.quote==='string'&&e.quote.trim()||typeof e.claimKey==='string'&&e.claimKey.trim()));
  if(!rows.length)return result('missing',['no_valid_evidence']);
  const claims=new Map();let conflict=false;
  for(const e of rows){
    if(typeof e.claimKey!=='string'||e.claimValue===undefined)continue;
    const key=JSON.stringify([e.claimKey,e.claimScope??null]);
    const value=JSON.stringify(canonical(e.claimValue));
    if(claims.has(key)&&claims.get(key)!==value)conflict=true;
    claims.set(key,value);
  }
  if(rows.length!==evidence.length||rows.some(e=>!Number.isFinite(timestamp(e.freshUntil))||now>=timestamp(e.freshUntil)))return result('to_verify',['invalid_or_expired_freshness']);
  if(conflict)return result('conflicting',['explicit_claim_conflict']);
  // Provided means evidence records exist; it is not a calibrated truth probability.
  return result('provided',['fresh_evidence_records']);
}
function references(input,matchedQuote) {
  if(!input.owner||!input.objectId||typeof input.sourceText!=='string')return [];
  const refs=[];
  for(const e of Array.isArray(input.evidence)?input.evidence:[]){
    if(!e||e.owner&&e.owner!==input.owner||typeof e.quote!=='string'||!e.quote||!input.sourceText.includes(e.quote))continue;
    if(matchedQuote&&!e.quote.includes(matchedQuote)&&!matchedQuote.includes(e.quote))continue;
    refs.push({owner:input.owner,objectType:input.objectType||'task',objectId:input.objectId,quote:e.quote,itemRef:e.itemRef??null,occurredAt:e.occurredAt??null});
  }
  return refs;
}
export function evaluateFeatures(input={}) {
  if(!input||typeof input!=='object'||Array.isArray(input))throw new TypeError('feature input must be an object');
  const now=clock(input.nowMs??Date.now()),{nowMs:ignored,...dependencies}=input;
  const fp=inputFingerprint(dependencies);
  const features={importance:importanceFeature(input),urgency:urgencyFeature({...input,nowMs:now}),novelty:noveltyFeature({...input,nowMs:now}),actionability:actionabilityFeature(input),evidenceStatus:evidenceStatusFeature({...input,nowMs:now})};
  for(const f of Object.values(features)){
    f.evidenceRef=references(input,f.matchedQuote);f.inputFingerprint=fp;f.ruleVersion=RULE_VERSION;f.evaluatedAt=new Date(now).toISOString();
    const expiries=(Array.isArray(input.evidence)?input.evidence:[]).map(e=>timestamp(e?.freshUntil)).filter(Number.isFinite);
    f.validUntil=expiries.length?new Date(Math.min(...expiries)).toISOString():null;
  }
  return {features,bindings:{basis:'rule',inputFingerprint:fp,ruleVersion:RULE_VERSION,evaluatedAt:new Date(now).toISOString(),validUntil:null}};
}
