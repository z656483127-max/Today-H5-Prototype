import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {saveVideoFrame,listVideoFrames} from './application/videoFrames.js';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'video-frames-'));
const env={STORE_DATA_DIR:dir};
const jpeg=Buffer.from([255,216,0,255,217]).toString('base64');
const now=Date.now();
test.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:5}));
test('frame events are owner scoped and replayed by stable id',()=>{
 const input={actor:'a',frameId:'one',capturedAt:now,jpeg,env,now};
 const first=saveVideoFrame(input);assert.equal(first.ok,true);assert.equal(first.note.type,'video.frame');
 assert.equal(saveVideoFrame(input).created,false);
 assert.equal(listVideoFrames('b',env).items.length,0);
 assert.equal(listVideoFrames('a',env).items[0].jpeg,undefined);
});
test('timestamp, type, conflicting replay and excessive rate fail explicitly',()=>{
 assert.equal(saveVideoFrame({actor:'a',frameId:'two',capturedAt:now,jpeg,env,now}).code,'frame.rate_limited');
 assert.equal(saveVideoFrame({actor:'a',frameId:'one',capturedAt:now+1,jpeg,env,now}).code,'frame.conflict');
 assert.equal(saveVideoFrame({actor:'b',frameId:'two',capturedAt:now-400000,jpeg,env,now}).code,'frame.invalid_input');
 assert.equal(saveVideoFrame({actor:'b',frameId:'two',capturedAt:now,jpeg:'dGV4dA==',env,now}).code,'frame.invalid_jpeg');
});
test('frame capacity is bounded and corrupt storage fails closed',()=>{
 for(let i=0;i<120;i++) assert.equal(saveVideoFrame({actor:'capacity',frameId:'frame-'+i,capturedAt:now+i*1000,jpeg,env,now:now+i*1000}).ok,true);
 assert.equal(saveVideoFrame({actor:'capacity',frameId:'full',capturedAt:now+120000,jpeg,env,now:now+120000}).code,'frame.capacity');
 fs.writeFileSync(path.join(dir,'video-frames.json'),'broken');
 assert.equal(listVideoFrames('a',env).ok,false);
});