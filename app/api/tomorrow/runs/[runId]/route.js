import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import {storeForOwner} from '@/server/tomorrow/application/persistence';
import {ownerSession} from '@/server/tomorrow/ownerRead';
import {cancelRun,retryRun,resumeRun,readbackRun,clarifyRun,acceptRun,questionsOf} from '@/server/tomorrow/runService';
import {errorBody,ERROR_CODE} from '@/server/tomorrow/errorEnvelope';
export const dynamic='force-dynamic';
// W2-B：错误信封统一。旧 {ok:false,...} 与 run.unavailable 归一为 {object:'error', code, message}；
// r.code 为具体语义时透传（如 task_in_flight/reconciliation_required），缺省按状态映射（404→demo.not_found 等）。状态码不变。
const STATUS_CODE={401:ERROR_CODE.UNAUTHORIZED,403:ERROR_CODE.FORBIDDEN,404:ERROR_CODE.NOT_FOUND,409:ERROR_CODE.CONFLICT,400:ERROR_CODE.INVALID_INPUT,422:ERROR_CODE.INVALID_INPUT};
function reply(r,headers){
  if(!r.ok){
    const code=r.code||STATUS_CODE[r.status]||'demo.error';
    return Response.json(errorBody(code,r.error||'请求失败'),{status:r.status||500,headers});
  }
  return Response.json({object:'run',...r,questions:questionsOf(r.draft)},{headers});
}
export async function GET(request,{params}){
  const session=ownerSession(request);if(!session.ok)return session.response;
  const store=storeForOwner(session.actor);
  return reply(readbackRun(store,{runId:(await params).runId,actor:session.actor}),session.headers);
}
export async function POST(request,{params}){
  const session=ownerSession(request);if(!session.ok)return session.response;
  const store=storeForOwner(session.actor);
  const runId = (await params).runId;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const { body } = parsed;
  if(!['cancel','retry','clarify','freeze','recover'].includes(body.action))return Response.json(errorBody(ERROR_CODE.INVALID_ACTION,'不支持的action'),{status:400});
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
