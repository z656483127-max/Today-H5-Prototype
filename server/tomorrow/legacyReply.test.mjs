import {test} from 'node:test';
import assert from 'node:assert/strict';
process.env.REAL_MODEL_ENABLED='0';process.env.DEEPSEEK_API_KEY='sk-synthetic-test';
const {complete,streamText}=await import('../../lib/llm.js');
test('disabled real-model gate keeps remembered claim honest and makes no network requests',async t=>{let calls=0;t.mock.method(globalThis,'fetch',async()=>{calls++;throw Error('must not call');});const messages=[{role:'user',content:'记住：合成声明'}];const reply=await complete({messages});assert.equal(reply.mocked,true);assert.match(reply.content,/尚未保存/);let text='';for await(const chunk of streamText({messages}))text+=chunk;assert.match(text,/尚未保存/);assert.equal(calls,0);});
