import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { runCardAction } from '@/server/tomorrow/application/cardActions';
export const runtime='nodejs';
export async function POST(request,{params}){
  const session=ownerWriteSession(request);
  if(!session.ok)return session.response;
  const parsed=await parseJsonObject(request);
  if(!parsed.ok)return Response.json(parsed.error,{status:parsed.status,headers:session.headers});
  const {taskId}=await params;
  const result=await runCardAction({actor:session.actor,taskId,input:parsed.body,
    origin:new URL(request.url).origin,stateHeader:request.headers.get('x-tomorrow-state')});
  return Response.json(result.body,{status:result.status,headers:session.headers});
}
