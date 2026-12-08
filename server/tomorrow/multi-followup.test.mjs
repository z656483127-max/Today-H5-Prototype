import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createECDH} from 'node:crypto';
import {createPushService} from './pushService.js';
import {saveVideoFrame,clearVideoFrames,listVideoFrames} from './application/videoFrames.js';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'multi-followup-'));
test.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:5}));
test('hung push transport times out and preserves unknown dedup reservation',async()=>{
 const key=createECDH('prime256v1');key.generateKeys();let calls=0;
 const env={STORE_DATA_DIR:dir,PUSH_VAPID_PRIVATE:Buffer.alloc(32,7).toString('base64url'),PUSH_TRANSPORT_TIMEOUT_MS:'20'};
 const service=createPushService({env,fetchImpl:async()=>{calls++;return new Promise(()=>{})}});
 service.upsertSubscription({actor:'push-a',subscription:{endpoint:'https://push.fixture/timeout',keys:{p256dh:key.getPublicKey('base64url'),auth:Buffer.alloc(16).toString('base64url')}}});
 const vapid=service.ensureConfigured();const input={actor:'push-a',payload:{title:'fixture'},dedupKey:'fixture-timeout',vapid};
 const before=Date.now();const first=await service.deliver(input);
 assert.equal(first.reason,'delivery_unconfirmed');assert.ok(Date.now()-before<2000);
 assert.match(first.failures[0].error,/transport_timeout/);
 const second=await service.deliver(input);assert.equal(second.sent,0);assert.equal(calls,1);
});
test('clear at capacity permits a new capture and preserves other owner frames',()=>{
 const env={STORE_DATA_DIR:path.join(dir,'frames')};const base=Date.now();const jpeg=Buffer.from([255,216,0,255,217]).toString('base64');
 for(let i=0;i<120;i++)assert.equal(saveVideoFrame({actor:'a',frameId:'f'+i,capturedAt:base+i*1000,now:base+i*1000,jpeg,env}).ok,true);
 assert.equal(saveVideoFrame({actor:'b',frameId:'b',capturedAt:base,now:base,jpeg,env}).ok,true);
 assert.equal(clearVideoFrames('a',env).removed,120);assert.equal(listVideoFrames('b',env).items.length,1);
 assert.equal(saveVideoFrame({actor:'a',frameId:'fresh',capturedAt:base,now:base,jpeg,env}).ok,true);
});