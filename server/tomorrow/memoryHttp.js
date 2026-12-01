import {NextResponse} from 'next/server';
import {parseJsonObject} from './parseJsonObject.js';
import {verifyOwnerRequest,gateOwnerRequest} from './ownerRead.js';
import {authnEnabled} from './authn/index.js';
import {storeForOwner} from './authn/ownerStore.js';
import {createMemoryStore} from './memory.js';
import {recordMemorySaved, recordMemoryVersion} from './events/ingest.js';
import {deleteMemory} from './memory/delete.js';
import {projectCurrentMemory} from './memory/projection.js';
import {confirmExtracted} from './memory/extractConfirmation.js';
import {candidatePipelineEnabled} from './candidatePipeline.js';
const codes={invalid_input:400,not_found:404,forbidden:403,conflict:409,storage_error:503};
function withProjectionReceipt(result, projection) {
  if (!candidatePipelineEnabled()) return result;
  // Saving the memory and deriving a candidate are distinct outcomes. Never suggest
  // that an already-written fact was rolled back when only the projection failed.
  if (!projection.ok) return {...result,memoryCommitted:true,candidateAdmission:{
    ok:false,code:projection.code || 'candidate_queue.storage_error',message:projection.message || projection.error,
  }};
  return projection.candidateAdmission ? {...result,candidateAdmission:projection.candidateAdmission} : result;
}
export async function memoryRequest(request, method, id, parsedBody) {
  const v=verifyOwnerRequest(request), g=gateOwnerRequest(v);
  if(!g.ok)return NextResponse.json({object:'error',message:g.error,...(g.code ? {code:g.code} : {})},{status:g.status});
  const s=createMemoryStore(); let r;
  if(method==='GET') {
    const q=new URL(request.url).searchParams;
    r=id?(q.get('view')==='history' ? s.getMemoryHistory({actor:v.actor,factId:id}) : s.get(v.actor,id))
      :s.list({actor:v.actor,scope:q.get('scope'),theme:q.get('theme'),taskId:q.get('taskId')});
  } else {
    const parsed = parsedBody ?? await parseJsonObject(request);
    if (!parsed.ok) return NextResponse.json(parsed.error, {status:parsed.status});
    const b = parsed.body;
    if(authnEnabled() && b.taskId && !storeForOwner(v.actor).tasks.get(b.taskId))return NextResponse.json({object:'error',code:'not_found'},{status:404});
    if(method==='POST'&&(b.factId!==undefined||b.version!==undefined))return NextResponse.json({object:'error',code:'invalid_input',message:'use PATCH for corrections'},{status:400});
    if(method==='PATCH'){
      // G5 记忆版本链：改记忆前读旧版，写成功后把旧版本原文写事件（supersedes 链上溯）
      const command=b.mode==='insert'||b.mode==='rename';
      if(command && (!Number.isSafeInteger(b.version)||b.version<1))return NextResponse.json({ok:false,object:'error',code:'invalid_input',message:'insert/rename 需要当前 version（CAS）'},{status:400});
      const old=s.get(v.actor,id);
      if(!old.ok) r=old;
      else if(old.fact.version!==b.version) r={ok:false,object:'error',code:'conflict',message:'fact changed; reload'};
      else if(command){
        r=b.mode==='insert'
          ? s.insertIntoMemory({actor:v.actor,factId:id,text:b.text,position:b.position,version:b.version})
          : s.renameMemory({actor:v.actor,factId:id,title:b.title,version:b.version});
      }else r=s.save(v.actor,{...b,factId:id});
      if (r.ok) {
        const projection = projectCurrentMemory(s,v.actor,r.fact, live => recordMemoryVersion({actor:v.actor,oldFact:old.fact,newFact:live}));
        r = withProjectionReceipt(r,projection);
      }
    } else {
      if (method === 'DELETE') r = deleteMemory(s,v.actor,id,{version:b.version});
      else r = confirmExtracted(v.actor,b) || s.save(v.actor,{...b,factId:id});
      // 期一埋点②：记忆写成功 → 深档事件（尽力而为）
      if (method === 'POST' && r.ok && r.fact && !r.duplicate) {
        const projection = projectCurrentMemory(s,v.actor,r.fact, live => recordMemorySaved({actor:v.actor,fact:live}));
        r = withProjectionReceipt(r,projection);
      }
    }
  }
  return NextResponse.json(r,{status:r.ok?200:codes[r.code]||500});
}
