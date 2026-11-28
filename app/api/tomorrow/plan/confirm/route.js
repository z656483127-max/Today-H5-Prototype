import {store} from '@/server/store';
import {ownerSession} from '@/server/tomorrow/ownerRead';
import {confirmRun,cancelRun} from '@/server/tomorrow/runService';
export const dynamic='force-dynamic';
export async function POST(request){
  const session=ownerSession(request);if(!session.ok)return session.response;
  let body;try{body=await request.json();}catch{return Response.json({object:'error',code:'demo.invalid_json',message:'无效JSON'},{status:400});}
  if(!body||typeof body!=='object'||!['approved','rejected'].includes(body.decision))return Response.json({object:'error',code:'demo.invalid_input',message:'decision仅approved/rejected'},{status:400});
  const runId=typeof body.runId==='string'?body.runId:(typeof body.operationId==='string'?store.runs.getByOperation(body.operationId)?.id:null);
  if(!runId)return Response.json({object:'error',code:'demo.not_found',message:'run not found'},{status:404});
  const r=body.decision==='rejected'?cancelRun(store,{runId,actor:session.actor}):await confirmRun(store,{runId,actor:session.actor,draftVersion:body.draftVersion});
  if(!r.ok)return Response.json({object:'error',code:r.code||'run.confirm_failed',message:r.error},{status:r.status||500});
  if(body.decision==='rejected')return Response.json({object:'run',decision:'rejected',executed:false,run:r.run},{headers:session.headers});
  return Response.json({object:'task',runId,taskId:r.task?.id,task:r.task,run:r.run,draftVersion:r.run.draftVersion,duplicate:!!r.duplicate,auditWarnings:r.auditWarnings||[],mode:r.run.plannerMode},{headers:session.headers});
}
