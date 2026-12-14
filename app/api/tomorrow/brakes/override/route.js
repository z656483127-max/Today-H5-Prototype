import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { createBrakeStore } from '@/server/tomorrow/brake';
import { reviewOwnedTaskBrake } from '@/server/tomorrow/brakePolicy';
import { storeForOwner } from '@/server/tomorrow/application/persistence';
import { errorBody, ERROR_CODE } from '@/server/tomorrow/errorEnvelope';

export const dynamic='force-dynamic';
export async function POST(request) {
  const session=ownerWriteSession(request);if(!session.ok)return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status });
  const { body } = parsed;
  if(typeof body?.taskId!=='string'||!body.taskId.trim())return Response.json(errorBody(ERROR_CODE.INVALID_INPUT,'需要taskId'),{status:400});
  const now=Date.now(),store=createBrakeStore({now:()=>now});
  const current=reviewOwnedTaskBrake({actor:session.actor,taskId:body.taskId,now,store});
  if(!current.ok)return Response.json(current,{status:current.status,headers:session.headers});
  if(!current.gate.hold&&!current.gate.overridden)return Response.json({ok:true,unchanged:true,record:current.gate},{headers:session.headers});
  if(!current.gate.canOverride)return Response.json(errorBody(ERROR_CODE.CONFLICT,'需要先更正来源或执行状态，再重新评估'),{status:409});
  // The explicit exception is task-local, context-bound and expires after one day.
  const result=store.acceptManualOverride({actor:session.actor,taskId:body.taskId,gate:{...current.gate,hold:true},
    expiresAt:new Date(now+24*3600*1000).toISOString()});
  return Response.json({...result,scope:current.gate.overrideScope,note:current.gate.negotiationNote},{status:result.ok?200:503,headers:session.headers});
}

export async function DELETE(request) {
  const session=ownerWriteSession(request);if(!session.ok)return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status });
  const { body } = parsed;
  if(typeof body?.taskId!=='string'||!body.taskId.trim())return Response.json(errorBody(ERROR_CODE.INVALID_INPUT,'需要taskId'),{status:400});
  try {
    if(!storeForOwner(session.actor).tasks.get(body.taskId))return Response.json(errorBody(ERROR_CODE.NOT_FOUND,'任务不存在'),{status:404});
  } catch {return Response.json(errorBody(ERROR_CODE.STORAGE_ERROR,'任务不可读，未撤回纠正'),{status:503});}
  const result=createBrakeStore().revoke({actor:session.actor,taskId:body?.taskId});
  if(!result.ok){
    const status = result.code==='brake.invalid_input' ? 400 : 503;
    const code = result.code==='brake.invalid_input' ? ERROR_CODE.INVALID_INPUT : ERROR_CODE.STORAGE_ERROR;
    return Response.json(errorBody(code, result.message || result.error || '请求不合法'),{status,headers:session.headers});
  }
  return Response.json(result,{status:200,headers:session.headers});
}
