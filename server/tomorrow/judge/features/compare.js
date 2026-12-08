// Deterministic evaluation accounting, not a production decision authority.
import {clock,evaluateFeatures} from './semantics.js';
const decisions=new Map([['keep','keep'],['give_now','keep'],['reform','reform'],['give_brief','reform'],['defer','defer'],['later','defer'],['drop','drop'],['skip','drop']]);
function normalize(row,owner) {
  if(!row||typeof row.id!=='string'||!row.id)throw new TypeError('sample id required');
  if(owner&&row.owner&&row.owner!==owner)throw new TypeError('sample owner mismatch');
  if(!decisions.has(row.decision))throw new TypeError('invalid decision '+row.decision);
  const decision=decisions.get(row.decision),form=row.form??(decision==='keep'?'full':decision==='reform'?'one':null);
  if(form!==null&&!['full','one'].includes(form))throw new TypeError('invalid form');
  return {...row,decision,form};
}
function indexed(rows,owner) {
  if(!Array.isArray(rows))throw new TypeError('samples must be arrays');const map=new Map();
  for(const row of rows){const r=normalize(row,owner);if(map.has(r.id))throw new TypeError('duplicate sample id '+r.id);map.set(r.id,r);}return map;
}
export function buildComparison({baseline,candidate,snapshotMeta}) {
  const now=clock(snapshotMeta?.nowMs),b=indexed(baseline,snapshotMeta.owner),c=indexed(candidate,snapshotMeta.owner);
  const ids=[...new Set([...b.keys(),...c.keys()])].sort();
  return {snapshotMeta:{...snapshotMeta},generatedAt:new Date(now).toISOString(),rows:ids.map(id=>({id,baselinePresent:b.has(id),candidatePresent:c.has(id),baselineDecision:b.get(id)?.decision??null,candidateDecision:c.get(id)?.decision??null,baselineForm:b.get(id)?.form??null,candidateForm:c.get(id)?.form??null,attribution:c.get(id)?.attribution??[]}))};
}
const visible=d=>d==='keep'||d==='reform';
const counts=()=>({tp:0,tn:0,fp:0,fn:0,correct:0,errors:0,evaluated:0,missing:0,errorRate:null,coverage:0});
export function computeMetrics(comparison,labels=[]) {
  if(!Array.isArray(labels))throw new TypeError('labels must be an array');
  const byLabel=new Map();for(const label of labels){if(!label||typeof label.id!=='string'||!['show','hide','unknown'].includes(label.expected))throw new TypeError('invalid label');if(byLabel.has(label.id))throw new TypeError('duplicate label');byLabel.set(label.id,label);}
  const rows=new Map(comparison.rows.map(r=>[r.id,r]));for(const id of byLabel.keys())if(!rows.has(id))rows.set(id,{id,baselinePresent:false,candidatePresent:false,baselineDecision:null,candidateDecision:null});
  const baseline=counts(),candidate=counts(),changes={improvements:0,regressions:0,bothWrong:0,bothCorrect:0,formChanges:0,added:0,removed:0};
  const coverage={totalRows:rows.size,labeled:0,unlabeled:0,unknownLabels:0,labelOnly:0},errors=[];
  for(const row of rows.values()){
    const bp=row.baselinePresent,cp=row.candidatePresent;
    if(!bp&&cp)changes.added++;if(bp&&!cp)changes.removed++;if(!bp&&!cp)coverage.labelOnly++;
    if(bp&&cp&&visible(row.baselineDecision)&&visible(row.candidateDecision)&&row.baselineForm!==row.candidateForm)changes.formChanges++;
    const label=byLabel.get(row.id);if(!label){coverage.unlabeled++;continue;}if(label.expected==='unknown'||label.unlabeled){coverage.unknownLabels++;continue;}
    coverage.labeled++;const expected=label.expected==='show';
    const record=(stats,present,decision,policy)=>{
      if(!present){stats.missing++;errors.push({id:row.id,policy,kind:'missing_prediction'});return null;}
      if(!['keep','reform','defer','drop'].includes(decision))throw new TypeError('invalid normalized decision');
      const prediction=visible(decision),correct=prediction===expected;stats.evaluated++;stats[correct?'correct':'errors']++;
      stats[prediction?(expected?'tp':'fp'):(expected?'fn':'tn')]++;
      if(!correct)errors.push({id:row.id,policy,kind:prediction?'false_positive':'false_negative',attribution:row.attribution??[]});return correct;
    };
    const b=record(baseline,bp,row.baselineDecision,'baseline'),c=record(candidate,cp,row.candidateDecision,'candidate');
    if(b!==null&&c!==null){if(b&&c)changes.bothCorrect++;else if(!b&&!c)changes.bothWrong++;else if(c)changes.improvements++;else changes.regressions++;}
  }
  for(const stats of [baseline,candidate]){stats.errorRate=stats.evaluated?stats.errors/stats.evaluated:null;stats.coverage=coverage.labeled?stats.evaluated/coverage.labeled:0;}
  return {baseline,candidate,changes,coverage,complete:coverage.labeled>0&&!coverage.unlabeled&&!coverage.unknownLabels&&!baseline.missing&&!candidate.missing,
    matched:changes.bothCorrect,falsePos:candidate.fp,falseNeg:candidate.fn,formDiffs:changes.formChanges,unlabeled:coverage.unlabeled,unknownSamples:coverage.unknownLabels,labeledDenominator:coverage.labeled,errorRate:candidate.errorRate,errors};
}
export function simulateWithFeature(baselineRow,features,featureName,rule) {
  const original=normalize(baselineRow),blocked=baselineRow.muted||baselineRow.suppressed||baselineRow.taboo||baselineRow.disposition==='deferred'||baselineRow.status&&baselineRow.status!=='succeeded';
  if(blocked||featureName==='importance'&&features.importance?.value==='unknown')return {...baselineRow,attribution:[],simulationGuard:blocked?'snapshot_gate':'unknown_no_priority_effect'};
  const proposed=rule?rule(structuredClone(baselineRow),structuredClone(features)):original.decision;
  const next=normalize({...baselineRow,...(proposed&&typeof proposed==='object'?proposed:{decision:proposed}),id:baselineRow.id});
  const changed=next.decision!==original.decision||next.form!==original.form;
  return {...next,attribution:changed?[featureName]:[]};
}
export {evaluateFeatures};
