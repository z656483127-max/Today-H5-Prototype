import assert from 'node:assert/strict';
import {createPlannerGateway} from '../server/ports/plannerGateway.js';
import {createFakePlannerProvider} from '../server/ports/fakePlanner.js';
import {modelPreview} from '../server/tomorrow/modelPreview.js';
const gateway=createPlannerGateway({provider:createFakePlannerProvider()});
for(const [id,text,expected] of [['clear','明天上午整理方案',true],['missing','提交方案资料',true],['abstain','整理一下',false]]){
  const r=await modelPreview({text,actor:'offline-check',requestId:id,gateway});
  assert.equal(r.ok,expected);
  if(r.ok){assert.equal(r.canExecute,false);assert.equal(r.mode,'fake');}
  console.log(JSON.stringify({scenario:id,ok:r.ok,mode:r.mode,canExecute:r.canExecute??false,items:r.draft?.items.length??0,error:r.error??null}));
}
console.log('OFFLINE PREVIEW PASS: no Run/Task writer and no real transport is configured');
