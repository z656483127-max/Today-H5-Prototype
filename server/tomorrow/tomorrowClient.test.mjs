import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runStream,resetSession} from '../../lib/tomorrowClient.js';
function mockStream(t, wire, options={}) {
  resetSession(); const bytes=new TextEncoder().encode(wire); let cursor=0;
  const response=new Response(new ReadableStream({pull(c){if(cursor===bytes.length)return c.close();c.enqueue(bytes.slice(cursor,cursor+(options.bytewise?1:bytes.length)));cursor+=options.bytewise?1:bytes.length;}}));
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    if(url.endsWith('/session'))return Response.json({token:'test-token'});
    if(options.inspect)options.inspect(opts);
    return response;
  });
}
test('SSE consumes byte-split UTF-8 and CRLF, ignores comments',async t=>{
  mockStream(t,': ping\r\n\r\nevent: run.chunk\r\ndata: {"runId":"r","index":1,"text":"中文"}\r\n\r\nevent: run.done\r\ndata: {"runId":"r"}\r\n\r\n',{bytewise:true});
  const events=[];assert.equal((await runStream('r',{onEvent:(e,d)=>events.push([e,d])})).ok,true);assert.equal(events[0][1].text,'中文');assert.equal(events.length,2);
});
test('SSE rejects server error instead of successful completion',async t=>{
  mockStream(t,'event: run.done\ndata: {"error":{"message":"disk failed"}}\n\n');await assert.rejects(runStream('r'),/disk failed/);
});
test('SSE rejects EOF without terminal event',async t=>{
  mockStream(t,'event: run.chunk\ndata: {"index":1,"text":"partial"}\n\n');await assert.rejects(runStream('r'),/未收到完成/);
});
test('SSE rejects malformed JSON and a different run',async t=>{
  mockStream(t,'event: run.done\ndata: invalid\n\n');await assert.rejects(runStream('r'),SyntaxError);
  t.mock.restoreAll();mockStream(t,'event: run.done\ndata: {"runId":"other"}\n\n');await assert.rejects(runStream('r'),/不匹配/);
});
test('SSE passes abort signal and handles HTTP failure',async t=>{
  resetSession();const controller=new AbortController();t.mock.method(globalThis,'fetch',async(url,opts)=>{if(url.endsWith('/session'))return Response.json({token:'test'});assert.equal(opts.signal,controller.signal);return Response.json({message:'denied'},{status:403});});assert.equal((await runStream('r',{signal:controller.signal})).ok,false);
});
