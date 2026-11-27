import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {persistStateAtomic} from './feedback.js';
const validActor = actor => typeof actor === 'string' && !!actor.trim();
const fail=(code,message)=>({ok:false,object:'error',code,message});
export function createMemoryStore({filePath=process.env.TOMORROW_MEMORY_PATH || path.join(process.env.STORE_DATA_DIR || path.join(process.cwd(),'data'),'memory.json'),now=Date.now}={}) {
  function read(){if(!fs.existsSync(filePath))return {version:1,facts:[]};const x=JSON.parse(fs.readFileSync(filePath,'utf8'));if(x.version!==1||!Array.isArray(x.facts)||x.facts.some(f=>!f||typeof f.factId!=='string'||typeof f.actor!=='string'||!Number.isInteger(f.version)))throw Error('invalid memory store');return x;}
  function transaction(fn){let fd;const lock=filePath+'.lock';try{fs.mkdirSync(path.dirname(filePath),{recursive:true});fd=fs.openSync(lock,'wx');const state=read();const r=fn(state);if(!r.ok)return r;const w=persistStateAtomic(filePath,state);return w.ok?r:fail('storage_error',w.message);}catch(e){return fail('storage_error',e.code==='EEXIST'?'memory busy':e.message);}finally{if(fd!==undefined){fs.closeSync(fd);fs.unlinkSync(lock);}}}
  const active=f=>f.expiresAt===null||f.expiresAt>now();
  function validate(b){if(!b || typeof b!=='object' || Array.isArray(b))return false;if(typeof b.text!=='string'||!b.text.trim()||b.text.length>1000)return false;if(!['global','theme','task'].includes(b.scope))return false;if(b.scope==='task'&&(typeof b.taskId!=='string'||!b.taskId.trim()))return false;if(b.scope==='theme'&&(typeof b.theme!=='string'||!b.theme.trim()))return false;if(b.source!=null&&(typeof b.source!=='string'||b.source.length>2000))return false;return b.expiresAt==null||(Number.isFinite(b.expiresAt)&&b.expiresAt>=0);}
  return {
    async withReferences(actor, refs, fn) {
      if (!refs.length) return fn();
      let fd; const lock = filePath + '.lock';
      try {
        fs.mkdirSync(path.dirname(filePath), {recursive:true});
        fd = fs.openSync(lock, 'wx');
        return await fn();
      } catch (e) {
        return {ok:false,status:503,error:e.code === 'EEXIST' ? '参考记忆正在修改，请重试' : '记忆锁失败：' + e.message};
      } finally { if (fd !== undefined) { fs.closeSync(fd); fs.unlinkSync(lock); } }
    },
    get(actor,id){if(!validActor(actor))return fail('invalid_input','actor required');try{const fact=read().facts.find(f=>f.factId===id);if(!fact||!active(fact))return fail('not_found','fact not found');if(fact.actor!==actor)return fail('forbidden','owner mismatch');return {ok:true,fact};}catch(e){return fail('storage_error',e.message);}},
    list({actor,scope,theme,taskId}={}){if(!validActor(actor)||!['global','theme','task'].includes(scope)||(scope==='theme'&&!theme)||(scope==='task'&&!taskId))return fail('invalid_input','actor and explicit scope context required');try{return {ok:true,items:read().facts.filter(f=>f.actor===actor&&f.scope===scope&&active(f)&&(scope!=='theme'||f.theme===theme)&&(scope!=='task'||f.taskId===taskId))};}catch(e){return fail('storage_error',e.message);}},
    save(actor,b){if(!validActor(actor)||!validate(b))return fail('invalid_input','invalid fact');return transaction(s=>{const old=b.factId?s.facts.find(f=>f.factId===b.factId):null;if(b.factId&&!old)return fail('not_found','fact not found');if(old&&old.actor!==actor)return fail('forbidden','owner mismatch');if(old&&b.version!==old.version)return fail('conflict','fact changed; reload');const f={factId:old?.factId||'fact-'+randomUUID(),actor,text:b.text.trim(),source:b.source||null,provenance:'user_statement',scope:b.scope,theme:b.scope==='theme'?b.theme:null,taskId:b.scope==='task'?b.taskId:null,expiresAt:b.expiresAt??null,version:(old?.version||0)+1,createdAt:old?.createdAt||new Date(now()).toISOString(),updatedAt:new Date(now()).toISOString()};if(old)s.facts[s.facts.indexOf(old)]=f;else s.facts.push(f);return {ok:true,fact:f};});},
    remove(actor,id,version){if(!validActor(actor))return fail('invalid_input','actor required');return transaction(s=>{const f=s.facts.find(x=>x.factId===id);if(!f)return fail('not_found','fact not found');if(f.actor!==actor)return fail('forbidden','owner mismatch');if(version!==f.version)return fail('conflict','fact changed; reload');s.facts=s.facts.filter(x=>x!==f);return {ok:true};});}
  };
}
