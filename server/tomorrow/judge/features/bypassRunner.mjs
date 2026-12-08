// Explicit offline CLI. Never reads a production store or invokes a model.
import {evaluateFeatures,clock} from './semantics.js';
import {adaptTask} from './snapshot.js';
import {buildComparison,computeMetrics} from './compare.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
export function runBypass(tasks=[],{enabled=false,owner,nowMs,baseline,candidate,labels=[],baselinePolicyVersion='supplied-baseline',candidatePolicyVersion='supplied-candidate',timeZone}={}) {
  if(enabled!==true)return {enabled:false,mode:'offline',total:0,rows:[]};
  if(typeof owner!=='string'||!owner.trim())throw new TypeError('snapshot owner required');
  const now=clock(nowMs),runtimeTimeZone=Intl.DateTimeFormat().resolvedOptions().timeZone;
  if(timeZone!==undefined&&timeZone!==runtimeTimeZone)throw new TypeError('snapshot timeZone must match runtime; use absolute deadlines or rerun in recorded TZ');
  if(!Array.isArray(tasks))throw new TypeError('tasks must be an array');
  const ids=new Set();const rows=tasks.map(t=>{if(ids.has(t.id))throw new TypeError('duplicate task id');ids.add(t.id);const input=adaptTask(t,{owner,nowMs:now}),evaluated=evaluateFeatures(input);return {id:t.id,title:String(t.name||t.title||'').slice(0,60),dueAt:input.dueAt,disposition:input.disposition,...evaluated};});
  const count=field=>Object.fromEntries([...new Set(rows.map(r=>r.features[field].value))].sort().map(value=>[value,rows.filter(r=>r.features[field].value===value).length]));
  const comparison=baseline!==undefined&&candidate!==undefined?buildComparison({baseline,candidate,snapshotMeta:{owner,nowMs:now,baselinePolicyVersion,candidatePolicyVersion}}):null;
  return {enabled:true,mode:'offline',timeZone:runtimeTimeZone,generatedAt:new Date(now).toISOString(),fixedNowMs:now,total:rows.length,distribution:Object.fromEntries(['importance','urgency','novelty','actionability','evidenceStatus'].map(k=>[k,count(k)])),rows,comparison,metrics:comparison?computeMetrics(comparison,labels):null,comparisonStatus:comparison?'supplied_policy_outputs':'features_only_no_adoption_claim'};
}
export function writeEvaluationReport(out,inputFile,report) {
  const root=path.resolve(os.tmpdir(),'tomorrow-feature-eval'),target=path.resolve(out),input=path.resolve(inputFile);
  const relative=path.relative(root,target);
  if(!relative||relative.startsWith('..')||path.isAbsolute(relative)||target===input)throw new Error('output must be inside dedicated temporary evaluation root and differ from input');
  // Reject junctions/symlinks before creating missing directories; publish only new files.
  const segments=path.relative(path.parse(root).root,path.dirname(target)).split(path.sep);let cursor=path.parse(root).root;
  for(const segment of segments){cursor=path.join(cursor,segment);if(fs.existsSync(cursor)){if(fs.lstatSync(cursor).isSymbolicLink()||!fs.statSync(cursor).isDirectory())throw new Error('unsafe evaluation directory');}else fs.mkdirSync(cursor);}
  const temporary=target+'.'+randomUUID()+'.tmp';let fd;
  try{
    fd=fs.openSync(temporary,'wx',0o600);fs.writeFileSync(fd,JSON.stringify(report,null,2)+'\n');fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
    fs.linkSync(temporary,target); // exclusive atomic publication: never replace an existing report
  }finally{if(fd!==undefined)fs.closeSync(fd);try{fs.unlinkSync(temporary);}catch{}}
}
export function main(args=process.argv.slice(2),env=process.env) {
  if(env.FEATURE_BYPASS!=='1'){console.log(JSON.stringify({enabled:false,reason:'FEATURE_BYPASS defaults off'}));return;}
  if(args.length%2)throw new Error('arguments require values');
  const options={};for(let i=0;i<args.length;i+=2){if(!['--tasks','--out','--owner','--now-ms'].includes(args[i])||options[args[i]]!==undefined)throw new Error('invalid or duplicate argument');options[args[i]]=args[i+1];}
  if(!options['--tasks']||!options['--out'])throw new Error('usage: FEATURE_BYPASS=1 node bypassRunner.mjs --tasks snapshot.json --out <TEMP>/tomorrow-feature-eval/run/report.json --owner fixture --now-ms <milliseconds>');
  const input=JSON.parse(fs.readFileSync(options['--tasks'],'utf8').replace(/^\uFEFF/,'')),snapshot=Array.isArray(input)?{tasks:input}:input;
  const report=runBypass(snapshot.tasks??snapshot.items??[],{...snapshot,enabled:true,owner:options['--owner']??snapshot.owner,nowMs:options['--now-ms']===undefined?snapshot.nowMs:Number(options['--now-ms'])});
  writeEvaluationReport(options['--out'],options['--tasks'],report);console.log(JSON.stringify({written:options['--out'],total:report.total,mode:report.mode}));
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{main();}catch(error){console.error(error.message);process.exitCode=1;}
}
