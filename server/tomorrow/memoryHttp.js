import {NextResponse} from 'next/server';
import {verifyOwnerRequest,gateOwnerRequest} from './ownerRead.js';
import {authnEnabled} from './authn/index.js';
import {storeForOwner} from './authn/ownerStore.js';
import {createMemoryStore} from './memory.js';
import {recordMemorySaved, recordMemoryVersion} from './events/ingest.js';
import {cascadeDelete} from './events/record.js';
const codes={invalid_input:400,not_found:404,forbidden:403,conflict:409,storage_error:503};
export async function memoryRequest(request, method, id) {
  const v=verifyOwnerRequest(request), g=gateOwnerRequest(v);
  if(!g.ok)return NextResponse.json({object:'error',message:g.error,...(g.code ? {code:g.code} : {})},{status:g.status});
  const s=createMemoryStore(); let r;
  if(method==='GET') {
    const q=new URL(request.url).searchParams;
    r=id?s.get(v.actor,id):s.list({actor:v.actor,scope:q.get('scope'),theme:q.get('theme'),taskId:q.get('taskId')});
  } else {
    let b;try{b=await request.json();if(!b||typeof b!=='object'||Array.isArray(b))throw Error();}
    catch{return NextResponse.json({object:'error',code:'invalid_input'},{status:400});}
    if(authnEnabled() && b.taskId && !storeForOwner(v.actor).tasks.get(b.taskId))return NextResponse.json({object:'error',code:'not_found'},{status:404});
    if(method==='POST'&&(b.factId!==undefined||b.version!==undefined))return NextResponse.json({object:'error',code:'invalid_input',message:'use PATCH for corrections'},{status:400});
    if(method==='PATCH'){
      // G5 记忆版本链：改记忆前读旧版，写成功后把旧版本原文写事件（supersedes 链上溯）
      const old=s.get(v.actor,id);
      r=s.save(v.actor,{...b,factId:id});
      if(r.ok&&r.fact&&old&&old.ok&&old.fact){ try{ recordMemoryVersion({actor:v.actor,oldFact:old.fact,newFact:r.fact}); }catch(_){ /* 事件丢失只丢溯源 */ } }
    } else {
      r=method==='DELETE'?s.remove(v.actor,id,b.version):s.save(v.actor,{...b,factId:id});
      // 期一埋点②：记忆写成功 → 深档事件（尽力而为）
      if(method==='POST' && r.ok && r.fact){ try{ recordMemorySaved({ actor: v.actor, fact: r.fact }); }catch(_){ /* 事件丢失只丢溯源 */ } }
      // 期三真删级联：删记忆 → 反查投影 → 墓碑 + 级联 + system 事件
      if(method==='DELETE' && r.ok){ try{ cascadeDelete({ actor: v.actor, target: 'memory', targetId: id }); }catch(_){ /* 级联失败不影响删除本身 */ } }
    }
  }
  return NextResponse.json(r,{status:r.ok?200:codes[r.code]||500});
}
