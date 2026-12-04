import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import * as S from './semantics.js';
import {buildComparison,computeMetrics,simulateWithFeature} from './compare.js';
import {runBypass} from './bypassRunner.mjs';
const ROOT=fileURLToPath(new URL('../../../../',import.meta.url));
const fixture=JSON.parse(fs.readFileSync(new URL('./review-regressions.json',import.meta.url),'utf8'));
const NOW=fixture.nowMs,meta={owner:'a',nowMs:NOW,baselinePolicyVersion:'baseline.v1',candidatePolicyVersion:'candidate.v2'};
const comparison=(baseline,candidate)=>buildComparison({baseline,candidate,snapshotMeta:meta});
for(const c of fixture.cases)test('review regression '+c.id,()=>assert.equal(S.evaluateFeatures({...c.input,nowMs:NOW}).features[c.field].value,c.expected));
test('all features use one explicit clock including epoch zero and expiry equality',()=>{
 const evidence=[{quote:'fictional',freshUntil:'2001-01-01T00:00:00Z'}];
 const r=S.evaluateFeatures({text:'fictional',nowMs:Date.parse('2000-01-01T00:00:00Z'),evidence});assert.equal(r.features.evidenceStatus.value,'provided');
 assert.equal(S.evaluateFeatures({nowMs:0}).bindings.evaluatedAt,'1970-01-01T00:00:00.000Z');
 assert.equal(S.evidenceStatusFeature({evidence:[{quote:'x',freshUntil:NOW}],nowMs:NOW}).value,'to_verify');
 assert.throws(()=>S.evaluateFeatures({nowMs:NaN}),/clock|nowMs/i);
});
test('identical snapshot ignores wall clock completely',()=>{
 const input={owner:'a',identityKey:'x',contentHash:'h',history:[],historyCoverage:{owner:'a',fromMs:NOW-604800000,throughMs:NOW,complete:true},nowMs:NOW,evidence:[{quote:'x',freshUntil:NOW+1000}]};
 const original=Date.now;try{Date.now=()=>0;const one=S.evaluateFeatures(input);Date.now=()=>NOW+99999999;assert.deepEqual(S.evaluateFeatures(input),one);}finally{Date.now=original;}
});
test('evidence validates records and freshness; identical assertions do not conflict',()=>{
 const e={claimKey:'a',claimValue:'v',freshUntil:NOW+1000};assert.equal(S.evidenceStatusFeature({evidence:[e,{...e}],nowMs:NOW}).value,'provided');
 assert.equal(S.evidenceStatusFeature({evidence:[{...e,claimValue:'w'},e],nowMs:NOW}).value,'conflicting');
 assert.equal(S.evidenceStatusFeature({evidence:[{quote:'x',freshUntil:'bad'}],nowMs:NOW}).value,'to_verify');
});
test('stance conflicts and quoted third-party opinion remain unknown',()=>{
 assert.equal(S.importanceFeature({text:'重要，也不重要'}).value,'unknown');
 assert.equal(S.importanceFeature({text:'他说“无所谓”，我还没决定'}).value,'unknown');
});
test('novelty sorts ISO timestamps, validates coverage and requires comparison hashes',()=>{
 const history=[{owner:'a',identityKey:'k',observedAt:new Date(NOW-1000).toISOString(),contentHash:'new'},{owner:'a',identityKey:'k',observedAt:new Date(NOW-2000).toISOString(),contentHash:'old'}];
 assert.equal(S.noveltyFeature({owner:'a',identityKey:'k',contentHash:'new',history,nowMs:NOW}).value,'duplicate');
 assert.equal(S.noveltyFeature({owner:'a',identityKey:'new-key',contentHash:'x',history,nowMs:NOW,historyCoverage:{owner:'a',fromMs:NOW-604800000,throughMs:NOW,complete:true}}).value,'first_seen');
 assert.equal(S.noveltyFeature({owner:'b',identityKey:'new-key',contentHash:'x',history,nowMs:NOW,historyCoverage:{owner:'a',fromMs:NOW-604800000,throughMs:NOW,complete:true}}).value,'unknown');
});
test('fingerprint binds feature dependencies and canonical key ordering',()=>{
 const base={text:'same',owner:'a',nowMs:NOW};const first=S.evaluateFeatures({...base,explicitStance:'important'});
 assert.notEqual(first.bindings.inputFingerprint,S.evaluateFeatures({...base,explicitStance:'not_important'}).bindings.inputFingerprint);
 assert.notEqual(S.evaluateFeatures(base).bindings.inputFingerprint,S.evaluateFeatures({...base,evidence:[{quote:'same',freshUntil:NOW+1000}]}).bindings.inputFingerprint);
 assert.equal(S.evaluateFeatures({...base,toolsAvailable:true,gaps:[]}).bindings.inputFingerprint,S.evaluateFeatures({gaps:[],toolsAvailable:true,...base}).bindings.inputFingerprint);
 assert.equal(first.bindings.inputFingerprint.length,64);
});
test('real task adapter reads saved evidence and rejects cross-owner records',()=>{
 const task={id:'task',ownerId:'a',name:'name',result:{title:'very important',evidence:{sourceText:'very important',quotes:['very important'],refs:['item:0'],occurredAt:new Date(NOW-1000).toISOString(),freshUntil:new Date(NOW+1000).toISOString()}}};
 const r=runBypass([task],{enabled:true,owner:'a',nowMs:NOW});assert.equal(r.rows[0].features.evidenceStatus.value,'provided');assert.ok(r.rows[0].features.evidenceStatus.evidenceRef.length);
 assert.throws(()=>runBypass([{...task,ownerId:'b'}],{enabled:true,owner:'a',nowMs:NOW}),/owner/i);
 assert.equal(runBypass([task],{owner:'a',nowMs:NOW}).enabled,false);
});
test('bad gap records never authorize actionability',()=>{
 assert.equal(S.actionabilityFeature({gaps:[{}],toolsAvailable:true}).value,'unknown');
 assert.equal(S.actionabilityFeature({gaps:[{missing:true}],toolsAvailable:true}).value,'needs_info');
});
test('metrics report both-wrong, improvements, regressions and form changes independently',()=>{
 const b=[{id:'wrong',decision:'keep'},{id:'better',decision:'skip'},{id:'worse',decision:'give_now'},{id:'form',decision:'give_now',form:'full'}];
 const c=[{id:'wrong',decision:'give_now'},{id:'better',decision:'give_now'},{id:'worse',decision:'skip'},{id:'form',decision:'give_brief',form:'one'}];
 const m=computeMetrics(comparison(b,c),[{id:'wrong',expected:'hide'},{id:'better',expected:'show'},{id:'worse',expected:'show'},{id:'form',expected:'show'}]);
 assert.equal(m.baseline.errors,2);assert.equal(m.candidate.errors,2);assert.equal(m.changes.bothWrong,1);assert.equal(m.changes.improvements,1);assert.equal(m.changes.regressions,1);assert.equal(m.changes.formChanges,1);assert.equal(m.errorRate,0.5);
});
test('metrics retain new, missing, unlabeled and label-only samples without silent hiding',()=>{
 const m=computeMetrics(comparison([{id:'removed',decision:'keep'}],[{id:'added',decision:'give_now'},{id:'unknown-label',decision:'skip'}]),[{id:'removed',expected:'show'},{id:'added',expected:'hide'},{id:'unknown-label',expected:'unknown'},{id:'label-only',expected:'show'}]);
 assert.equal(m.changes.added,2);assert.equal(m.changes.removed,1);assert.equal(m.coverage.totalRows,4);assert.equal(m.coverage.unknownLabels,1);assert.equal(m.candidate.fp,1);assert.equal(m.candidate.missing,2);assert.equal(m.complete,false);
 assert.throws(()=>comparison([{id:'x',decision:'mystery'}],[]),/decision/i);
 assert.throws(()=>comparison([{id:'x',decision:'keep'},{id:'x',decision:'keep'}],[]),/duplicate/i);
});
test('simulator supports form-only changes but respects snapshot gates and unknown',()=>{
 const full={id:'x',decision:'keep',form:'full'};
 assert.equal(simulateWithFeature(full,{},'urgency',()=>({decision:'keep',form:'one'})).form,'one');
 assert.equal(simulateWithFeature({...full,muted:true,decision:'skip'},{},'importance',()=>({decision:'keep',form:'full'})).decision,'skip');
 assert.equal(simulateWithFeature(full,{importance:{value:'unknown'}},'importance',()=>({decision:'skip'})).decision,'keep');
});
test('legacy 31 cases and expected labels remain byte-frozen',()=>{
 const sha=createHash('sha256').update(fs.readFileSync(new URL('./holdout.json',import.meta.url),'utf8').replace(/\r\n/g,'\n')).digest('hex');assert.equal(sha,'df90cef492aa64dfbf974a355561bda01ded3d75df2e9c0789e946df53076478');
});
test('actual CLI creates deterministic report, defaults off, rejects unsafe output/overwrite',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'feature-cli-case-')),input=path.join(dir,'input.json'),safe=path.join(os.tmpdir(),'tomorrow-feature-eval',path.basename(dir)),out=path.join(safe,'report.json');
 fs.writeFileSync(input,JSON.stringify({owner:'a',nowMs:NOW,tasks:[{id:'t',name:'fictional'}],baseline:[{id:'t',decision:'keep'}],candidate:[{id:'t',decision:'keep'}],labels:[{id:'t',expected:'hide'}]}));
 const run=(args,enabled='1')=>spawnSync(process.execPath,['server/tomorrow/judge/features/bypassRunner.mjs','--tasks',input,'--now-ms',String(NOW),'--owner','a',...args],{cwd:ROOT,env:{...process.env,FEATURE_BYPASS:enabled},encoding:'utf8'});
 try{
  const disabled=run(['--out',out],'0');assert.equal(disabled.status,0,disabled.stderr);assert.equal(fs.existsSync(out),false);
  const active=run(['--out',out]);assert.equal(active.status,0,active.stderr);assert.ok(fs.existsSync(out));const report=JSON.parse(fs.readFileSync(out,'utf8'));assert.equal(report.total,1);assert.equal(report.metrics.candidate.fp,1);assert.equal(report.fixedNowMs,NOW);
  assert.notEqual(run(['--out',out]).status,0);assert.notEqual(run(['--out',input]).status,0);
  const again=path.join(safe,'again.json');assert.equal(run(['--out',again]).status,0);assert.deepEqual(JSON.parse(fs.readFileSync(again,'utf8')),report);
 }finally{fs.rmSync(dir,{recursive:true,force:true});if(path.resolve(safe).startsWith(path.join(os.tmpdir(),'tomorrow-feature-eval')+path.sep))fs.rmSync(safe,{recursive:true,force:true});}
});

test('missing comparison clock is rejected instead of borrowing wall time',()=>{
 assert.throws(()=>buildComparison({baseline:[],candidate:[],snapshotMeta:{owner:'a'}}),/clock|nowMs/i);
});
test('snapshot rejects evidence explicitly attributed to another owner',()=>{
 const task={id:'x',ownerId:'a',result:{evidence:{owner:'b',sourceText:'secret',quotes:['secret'],freshUntil:new Date(NOW+1000).toISOString()}}};
 assert.throws(()=>runBypass([task],{enabled:true,owner:'a',nowMs:NOW}),/owner/i);
});
test('negative importance wording and explicit conflicts do not become positive',()=>{
 assert.equal(S.importanceFeature({text:'这不是很重要，先看看'}).value,'unknown');
 assert.equal(S.importanceFeature({text:'不太重要，但可以看看'}).value,'unknown');
});
test('real snapshot report is independent of wall time even with relative saved items',()=>{
 const task={id:'relative',createdAt:'1970-01-01T00:00:00.000Z',result:{items:[{what:'fictional',when:'明天下午'}]}};
 const original=Date.now;try{Date.now=()=>NOW;const first=runBypass([task],{enabled:true,owner:'a',nowMs:0});Date.now=()=>NOW+864000000;assert.deepEqual(runBypass([task],{enabled:true,owner:'a',nowMs:0}),first);}finally{Date.now=original;}
});

test('adapter preserves original quote/ref alignment when earlier quote entries are invalid',()=>{
 const task={id:'align',name:'good',result:{evidence:{sourceText:'good',quotes:[null,'good'],refs:['item:0','item:1'],occurredAt:new Date(NOW-1).toISOString(),freshUntil:new Date(NOW+1000).toISOString()}}};
 const r=runBypass([task],{enabled:true,owner:'a',nowMs:NOW});assert.equal(r.rows[0].features.evidenceStatus.evidenceRef[0].itemRef,'item:1');
});
test('simulation cannot mutate caller snapshot or features through callback arguments',()=>{
 const base={id:'isolated',decision:'keep',form:'full',nested:{value:'original'}},features={importance:{value:'important'}};
 simulateWithFeature(base,features,'importance',(b,f)=>{b.nested.value='changed';f.importance.value='unknown';return 'keep';});
 assert.equal(base.nested.value,'original');assert.equal(features.importance.value,'important');
});
test('explicit snapshot timezone mismatch is rejected rather than silently changing relative-time semantics',()=>{
 assert.throws(()=>runBypass([],{enabled:true,owner:'a',nowMs:NOW,timeZone:'Different/Zone'}),/timeZone/);
 assert.throws(()=>runBypass([],{enabled:true,nowMs:NOW}),/owner/);
});

test('expired conflicting claims are not consumed as a current conflict judgment',()=>{
 const evidence=[{claimKey:'same',claimValue:'old',freshUntil:NOW-1},{claimKey:'same',claimValue:'new',freshUntil:NOW+1}];
 assert.equal(S.evidenceStatusFeature({evidence,nowMs:NOW}).value,'to_verify');
});
