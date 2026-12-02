import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
const source=fs.readFileSync(new URL('../public/video-frames.js',import.meta.url),'utf8');
function fixture(getUserMedia,upload,remove){
 const states=[];const video={videoWidth:100,videoHeight:50,play:async()=>{}};
 const window={isSecureContext:true,addEventListener(){}};
 const document={createElement:()=>({getContext:()=>({drawImage(){}}),toDataURL:()=> 'data:image/jpeg;base64,/9j/2Q=='})};
 vm.runInNewContext(source,{window,document,navigator:{mediaDevices:{getUserMedia}},crypto:{randomUUID:()=> 'fixture'},setTimeout,clearTimeout,Error,Date});
 return {states,capture:window.createTomorrowFrameCapture({video,onStatus:text=>states.push(text),upload,remove})};
}
test('stop keeps stopped status when the pending upload completes later',async()=>{
 let resolveUpload,stops=0;
 const pending=new Promise(resolve=>{resolveUpload=resolve});
 const f=fixture(async()=>({getTracks:()=>[{stop(){stops++;}}]}),()=>pending);
 await f.capture.start();f.capture.stop();resolveUpload({ok:true});await new Promise(resolve=>setImmediate(resolve));
 assert.equal(f.states.at(-1),'已停止');assert.equal(stops,1);
});
test('camera permission rejection reports explicit fallback',async()=>{
 const f=fixture(async()=>{const e=new Error('denied');e.name='NotAllowedError';throw e;},async()=>{throw Error('unexpected upload')});
 await f.capture.start();assert.match(f.states.at(-1),/权限已拒绝/);
});
test('clear waits for pending upload and only then removes saved frames',async()=>{
 let finishUpload,removed=false;
 const pending=new Promise(resolve=>{finishUpload=resolve});
 const f=fixture(async()=>({getTracks:()=>[{stop(){}}]}),()=>pending,async()=>{removed=true;return{ok:true,removed:1}});
 await f.capture.start();const cleaning=f.capture.clear();
 await new Promise(resolve=>setImmediate(resolve));assert.equal(removed,false);
 finishUpload({ok:true});await cleaning;assert.equal(removed,true);assert.match(f.states.at(-1),/已清理1帧/);
});