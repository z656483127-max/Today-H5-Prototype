import {test} from 'node:test';
import assert from 'node:assert/strict';
import {applyFeedbackDecision} from './feedbackDecision.js';
const active={downgraded:true,matchedFeedbackIds:['feedback-1'],expiresAt:'2026-12-01T00:00:00Z'};
test('active scoped feedback reduces give_now and exposes provenance',()=>{
 const result=applyFeedbackDecision('give_now',active);
 assert.equal(result.decision,'give_brief');
 assert.equal(result.policy.applied,true);
 assert.deepEqual(result.policy.feedbackIds,['feedback-1']);
 assert.equal(result.policy.previousDecision,'give_now');
});
test('explicit skip, later and existing brief retain priority',()=>{
 for(const decision of ['skip','later','give_brief']){
  const result=applyFeedbackDecision(decision,active);
  assert.equal(result.decision,decision);
  assert.equal(result.policy.applied,false);
 }
});
test('revoked, expired and unmatched feedback leave decision unchanged',()=>{
 for(const shadow of [null,{downgraded:false,matchedFeedbackIds:[],expiresAt:null}])assert.equal(applyFeedbackDecision('give_now',shadow).decision,'give_now');
});
