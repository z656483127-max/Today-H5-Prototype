import {store} from '@/server/store';
import {ownerSession} from '@/server/tomorrow/ownerRead';
import {cancelRun,retryRun,resumeRun,readbackRun,clarifyRun,acceptRun,questionsOf} from '@/server/tomorrow/runService';
export const dynamic='force-dynamic';
function reply(r,headers){if(!r.ok)return Response.json({ok:false,object:'error',code:r.code||'run.unavailable',message:r.error},{status:r.status||500,headers});return Response.json({object:'run',...r,questions:questionsOf(r.draft)},{headers});}
export async function GET(request,{params}){
  const session=ownerSession(request);if(!session.ok)return session.response;
  return reply(readbackRun(store,{runId:(await params).runId,actor:session.actor}),session.headers);
}
export async function POST(request,{params}){
  const session=ownerSession(request);if(!session.ok)return session.response;
  const runId=(await params).runId;let body;
  try{body=await request.json();}catch{return Response.json({object:'error',message:'无效JSON'},{status:400});}
  if(!body||!['cancel','retry','clarify','freeze','recover'].includes(body.action))return Response.json({object:'error',message:'不支持的action'},{status:400});
  if(body.action==='recover')return reply(await resumeRun(store,{runId,actor:session.actor}),session.headers);
  if(body.action==='clarify')return reply(await clarifyRun(store,{runId,actor:session.actor,draftVersion:body.draftVersion,itemIndex:body.itemIndex,when:body.when,note:body.note,revisionId:body.revisionId}),session.headers);
  if(body.action==='freeze'){
    const run=store.runs.get(runId);if(!run)return reply({ok:false,status:404,error:'run not found'},session.headers);
    if(run.actor!==session.actor)return reply({ok:false,status:403,error:'not run owner'},session.headers);
    if(run.draftVersion!==0||run.plannerMode!=='rule')return reply({ok:false,status:409,error:'只可升级旧规则预览'},session.headers);
    return reply(acceptRun(store,{text:run.text,operationId:run.operationId,actor:session.actor,memoryRefs:run.memoryRefs}),session.headers);
  }
  return reply(body.action==='retry'?retryRun(store,{runId,actor:session.actor}):cancelRun(store,{runId,actor:session.actor}),session.headers);
}
