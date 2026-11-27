import {test} from 'node:test';
import assert from 'node:assert/strict';

import {runOne} from './taskWorker.js';
for(const behavior of ['reject','throw','healthy']){
 test('heartbeat '+behavior+' keeps outcome consistent',async()=>{
  const receipts=[],writes=[];
  const store={tasks:{
   claimQueued:()=>({id:'test',attempt:1,lease_token:'token'}),
   heartbeat:()=>{if(behavior==='throw')throw Error('storage unavailable');return {ok:behavior==='healthy'};},
   finishRun:record=>{writes.push(record);return {ok:true};},
   receipts:{create:record=>receipts.push(record)},
  }};
  let aborted=false;
  const result=await runOne(store,async(task,{signal})=>{
   await new Promise(resolve=>setTimeout(resolve,25));
   aborted=signal.aborted;
   return {saved:true};
  },{heartbeatIntervalMs:2});
  assert.equal(result.ok,behavior==='healthy');
  assert.equal(aborted,behavior!=='healthy');
  assert.equal(writes[0].status,behavior==='healthy'?'succeeded':'needs_reconciliation');
  assert.equal(receipts.at(-1).status,behavior==='healthy'?'succeeded':'unknown');
 });
}
