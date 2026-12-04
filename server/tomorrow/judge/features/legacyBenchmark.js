// Preserve the old benchmark verbatim; report, never relabel, approved contract differences.
import {evaluateFeatures,clock} from './semantics.js';
export const APPROVED_LEGACY_DIFFERENCES=Object.freeze([
 Object.freeze({id:'ho-017',field:'novelty',expected:'duplicate',actual:'unknown',reason:'current contentHash absent: cannot establish duplicate'}),
 Object.freeze({id:'ho-019',field:'novelty',expected:'first_seen',actual:'unknown',reason:'history coverage not established: cannot establish first_seen'})
]);
export function evaluateLegacyBenchmark(benchmark) {
 const now=clock(typeof benchmark.fixedNowMs==='number'?benchmark.fixedNowMs:Date.parse(benchmark.fixedNowMs));
 const rows=benchmark.cases.map(c=>{
  const features=evaluateFeatures({...c.input,nowMs:now}).features;
  const assertions=Object.entries(c.expected).map(([field,expected])=>({field,expected,actual:features[field]?.value??null}));
  return {id:c.id,assertions,exact:assertions.every(a=>a.expected===a.actual)};
 });
 const differences=rows.flatMap(r=>r.assertions.filter(a=>a.expected!==a.actual).map(a=>({id:r.id,...a})));
 const known= d=>APPROVED_LEGACY_DIFFERENCES.some(k=>k.id===d.id&&k.field===d.field&&k.expected===d.expected&&k.actual===d.actual);
 return {kind:'legacy_regression_benchmark_not_independent_holdout',cases:rows.length,assertions:rows.reduce((n,r)=>n+r.assertions.length,0),exactCases:rows.filter(r=>r.exact).length,
  contractDifferences:differences.filter(known),unexpectedDifferences:differences.filter(d=>!known(d)),rows};
}
