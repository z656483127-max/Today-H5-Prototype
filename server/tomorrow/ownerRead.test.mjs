import {test} from 'node:test';
import assert from 'node:assert/strict';
import {issueSession} from '../p5/auth.js';
import {readForOwner} from './ownerRead.js';
process.env.P5_SESSION_SECRET='owner-read-test-only';
process.env.TOMORROW_DEMO_ACTOR='owner-read-alice';
delete process.env.P5_SESSION_ALLOW_INSECURE;
function request(token){return new Request('http://localhost/api/tasks',{headers:token?{'x-p5-session':token}:{}});}
test('missing/forged session returns 401 without invoking data provider',async()=>{for(const token of [null,'forged.token']){let calls=0;const r=readForOwner(request(token),()=>{calls++;return {private:'secret'};});assert.equal(r.status,401);assert.equal(calls,0);assert.equal((await r.text()).includes('secret'),false);assert.equal(r.headers.get('cache-control'),'private, no-store');}});
test('valid signature with wrong actor is 403 without data access',()=>{let calls=0;const r=readForOwner(request(issueSession('someone-else')),()=>{calls++;});assert.equal(r.status,403);assert.equal(calls,0);});
test('expired token and missing secret both deny access',()=>{const token=issueSession('owner-read-alice',{now:1,ttlMs:1});assert.equal(readForOwner(request(token),()=>assert.fail()).status,401);const saved=process.env.P5_SESSION_SECRET;try{delete process.env.P5_SESSION_SECRET;assert.equal(readForOwner(request(issueSession('owner-read-alice',{secret:saved})),()=>assert.fail()).status,401);}finally{process.env.P5_SESSION_SECRET=saved;}});
test('owner reads retain payload and private cache policy including 404',async()=>{const req=request(issueSession('owner-read-alice'));const r=readForOwner(req,actor=>({object:'list',data:[{id:'task',actor}]}));assert.equal(r.status,200);assert.equal((await r.json()).data[0].actor,'owner-read-alice');assert.equal(r.headers.get('vary'),'x-p5-session');const missing=readForOwner(req,()=>Response.json({object:'error'},{status:404}));assert.equal(missing.status,404);assert.equal(missing.headers.get('cache-control'),'private, no-store');});
test('provider failure returns 503 without leaking storage error details',async()=>{const r=readForOwner(request(issueSession('owner-read-alice')),()=>{throw Error('private path and contents');});assert.equal(r.status,503);assert.equal((await r.text()).includes('private path'),false);});

test('shared streaming gate rejects before body is parsed',async()=>{const {ownerSession}=await import('./ownerRead.js');let parsed=0;const r=ownerSession({headers:new Headers(),json(){parsed++;throw Error('must not parse');}});assert.equal(r.ok,false);assert.equal(r.response.status,401);assert.equal(parsed,0);});
