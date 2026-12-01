// B1a 记住域：#46 遗忘衰减 + #47 记忆三档删除（type/lastRefreshedAt/decay 字段扩展）。
// 语义（规则版）：type='fact'|'taboo'（默认 fact）；lastRefreshedAt=最近刷新时间戳（ms）；decay=弱记忆衰减系数（null=不衰减，taboo 永不衰减）。
// 既有 CAS 语义不变：save 仍按 (factId, version) 乐观锁；remove 仍按 (id, version)；仅新增 removeForce（显式真删，无版本）。
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {persistStateAtomic} from './feedback.js';
const validActor = actor => typeof actor === 'string' && !!actor.trim();
const fail=(code,message)=>({ok:false,object:'error',code,message});
function sameBinding(fact, input) {
  return fact.scope === input.scope &&
    (input.scope !== 'task' || fact.taskId === input.taskId) &&
    (input.scope !== 'theme' || fact.theme === input.theme);
}

// A denial is retained for correction. Equal text in another scope or about
// another person has a different meaning and stays eligible.
export function currentAffirmedFacts(facts) {
  const key = f => JSON.stringify([f.actor, f.scope, f.theme ?? null, f.taskId ?? null, f.subject || 'self', f.text]);
  const denied = new Set(facts.filter(f => (f.type || 'fact') === 'fact' && f.certainty === 'denied').map(key));
  return facts.filter(f => (f.type || 'fact') === 'fact' && !denied.has(key(f)));
}
export function createMemoryStore({filePath=process.env.TOMORROW_MEMORY_PATH || path.join(process.env.STORE_DATA_DIR || path.join(process.cwd(),'data'),'memory.json'),now=Date.now}={}) {
  function read(){if(!fs.existsSync(filePath))return {version:1,facts:[]};const x=JSON.parse(fs.readFileSync(filePath,'utf8'));if(x.version!==1||!Array.isArray(x.facts)||x.facts.some(f=>!f||typeof f.factId!=='string'||typeof f.actor!=='string'||!Number.isInteger(f.version)))throw Error('invalid memory store');return x;}
  function transaction(fn){let fd;const lock=filePath+'.lock';try{fs.mkdirSync(path.dirname(filePath),{recursive:true});fd=fs.openSync(lock,'wx');const state=read();const r=fn(state);if(!r.ok)return r;const w=persistStateAtomic(filePath,state);return w.ok?r:fail('storage_error',w.message);}catch(e){return fail('storage_error',e.code==='EEXIST'?'memory busy':e.message);}finally{if(fd!==undefined){fs.closeSync(fd);fs.unlinkSync(lock);}}}
  const active=f=>f.expiresAt===null||f.expiresAt>now();
  function validate(b){if(!b || typeof b!=='object' || Array.isArray(b))return false;if(typeof b.text!=='string'||!b.text.trim()||b.text.length>1000)return false;if(!['global','theme','task'].includes(b.scope))return false;if(b.scope==='task'&&(typeof b.taskId!=='string'||!b.taskId.trim()))return false;if(b.scope==='theme'&&(typeof b.theme!=='string'||!b.theme.trim()))return false;if(b.source!=null&&(typeof b.source!=='string'||b.source.length>2000))return false;if(b.type!==undefined&&b.type!==null&&!['fact','taboo'].includes(b.type))return false;if(b.lastRefreshedAt!==undefined&&b.lastRefreshedAt!==null&&(!Number.isFinite(b.lastRefreshedAt)||b.lastRefreshedAt<0))return false;if(b.decay!==undefined&&b.decay!==null&&(!Number.isFinite(b.decay)||b.decay<0))return false;return b.expiresAt==null||(Number.isFinite(b.expiresAt)&&b.expiresAt>=0);}
  return {
    selfReports(actor, start, end) {
      // The current version is authoritative after a correction, denial, expiry or deletion.
      const owned = read().facts.filter(f => f.actor === actor && active(f) && (f.subject || 'self') === 'self');
      return currentAffirmedFacts(owned).filter(f => {
        const at = Date.parse(f.updatedAt || f.createdAt);
        return ['stated', 'confirmed'].includes(f.certainty || 'stated') &&
          at >= start && at < end;
      });
    },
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
    list({actor,scope,theme,taskId,type}={}){if(!validActor(actor)||!['global','theme','task'].includes(scope)||(scope==='theme'&&!theme)||(scope==='task'&&!taskId))return fail('invalid_input','actor and explicit scope context required');try{return {ok:true,items:read().facts.filter(f=>f.actor===actor&&f.scope===scope&&active(f)&&(scope!=='theme'||f.theme===theme)&&(scope!=='task'||f.taskId===taskId)&&(type===undefined||type===null||(f.type||'fact')===type))};}catch(e){return fail('storage_error',e.message);}},
    save(actor, b) {
      if (!validActor(actor) || !validate(b)) return fail('invalid_input','invalid fact');
      return transaction(s => {
        const old = b.factId ? s.facts.find(f => f.factId === b.factId) : null;
        if (b.factId && !old) return fail('not_found','fact not found');
        if (old && old.actor !== actor) return fail('forbidden','owner mismatch');
        if (old && b.version !== old.version) return fail('conflict','fact changed; reload');
        const text = b.text.trim();
        const type = b.type || old?.type || 'fact';
        const subject = ['self','agent','other'].includes(b.subject) ? b.subject : old?.subject || 'self';
        const certainty = ['stated','confirmed','inferred','denied'].includes(b.certainty) ? b.certainty : old?.certainty || 'stated';
        if (!old) {
          const duplicate = s.facts.find(f => f.actor === actor && sameBinding(f,b) && active(f) &&
            (f.type || 'fact') === type && f.text === text && (f.subject || 'self') === subject &&
            (f.certainty || 'stated') === certainty);
          if (duplicate) return {ok:true, fact:duplicate, duplicate:true};
        }
        const stamp = now();
        const f = {
          factId: old?.factId || 'fact-' + randomUUID(), actor, text, scope: b.scope,
          theme: b.scope === 'theme' ? b.theme : null, taskId: b.scope === 'task' ? b.taskId : null,
          source: b.source || null, provenance: 'user_statement', subject, certainty, type,
          expiresAt: b.expiresAt ?? null, lastRefreshedAt: b.lastRefreshedAt ?? old?.lastRefreshedAt ?? stamp,
          decay: b.decay !== undefined ? b.decay : old?.decay ?? null, version: (old?.version || 0) + 1,
          createdAt: old?.createdAt || new Date(stamp).toISOString(), updatedAt: new Date(stamp).toISOString(),
        };
        if (old) s.facts[s.facts.indexOf(old)] = f;
        else s.facts.push(f);
        return {ok:true,fact:f};
      });
    },
    remove(actor,id,version){if(!validActor(actor))return fail('invalid_input','actor required');return transaction(s=>{const f=s.facts.find(x=>x.factId===id);if(!f)return fail('not_found','fact not found');if(f.actor!==actor)return fail('forbidden','owner mismatch');if(version!==f.version)return fail('conflict','fact changed; reload');s.facts=s.facts.filter(x=>x!==f);return {ok:true};});},
    // B1a #47：显式真删（removeForce）——不校验版本，仅供「mode:clear」等显式入口使用；路由层负责防误删门禁。
    removeForce(actor,id){if(!validActor(actor))return fail('invalid_input','actor required');return transaction(s=>{const f=s.facts.find(x=>x.factId===id);if(!f)return fail('not_found','fact not found');if(f.actor!==actor)return fail('forbidden','owner mismatch');s.facts=s.facts.filter(x=>x!==f);return {ok:true,removed:id};});}
  };
}
