import {storeForOwner,ownedOperationId} from '@/server/tomorrow/authn/ownerStore';
import {ownerSession} from '@/server/tomorrow/ownerRead';
import {confirmRun,cancelRun} from '@/server/tomorrow/runService';
import {recordPlanConfirmed} from '@/server/tomorrow/events/ingest';
export const dynamic='force-dynamic';
export async function POST(request){
  const session=ownerSession(request);if(!session.ok)return session.response;
  let body;try{body=await request.json();}catch{return Response.json({object:'error',code:'demo.invalid_json',message:'无效JSON'},{status:400});}
  if(!body||typeof body!=='object'||!['approved','rejected'].includes(body.decision))return Response.json({object:'error',code:'demo.invalid_input',message:'decision仅approved/rejected'},{status:400});
  const store=storeForOwner(session.actor);
  const runId=typeof body.runId==='string'?body.runId:(typeof body.operationId==='string'?store.runs.getByOperation(ownedOperationId(session.actor,body.operationId))?.id:null);
  if(!runId)return Response.json({object:'error',code:'demo.not_found',message:'run not found'},{status:404});
  const r=body.decision==='rejected'?cancelRun(store,{runId,actor:session.actor}):await confirmRun(store,{runId,actor:session.actor,draftVersion:body.draftVersion});
  if(!r.ok)return Response.json({object:'error',code:r.code||'run.confirm_failed',message:r.error,
    ...(r.candidateAdmission?{ok:false,reasonCode:r.reasonCode,taskCommitted:!!r.taskCommitted,
      taskId:r.taskId,runId,candidateAdmission:r.candidateAdmission}:{})},{status:r.status||500});
  if(body.decision==='rejected')return Response.json({object:'run',decision:'rejected',executed:false,run:r.run},{headers:session.headers});
  // 期一埋点①：任务建成功 → 深档事件（尽力而为，失败不影响业务）
  if(r.task && r.task.id){ try{ recordPlanConfirmed({ actor: session.actor, run: r.run, task: r.task }); }catch(_){ /* 事件丢失只丢溯源 */ } }
  return Response.json({object:'task',runId,taskId:r.task?.id,task:r.task,run:r.run,draftVersion:r.run.draftVersion,duplicate:!!r.duplicate,auditWarnings:r.auditWarnings||[],mode:r.run.plannerMode,
    ...(r.candidateAdmission?{candidateAdmission:r.candidateAdmission}:{})},{headers:session.headers});
}
