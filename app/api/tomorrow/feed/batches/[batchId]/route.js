import {ownerSession} from '@/server/tomorrow/ownerRead';
import {readFeedBatch} from '@/server/tomorrow/application/feedBatches';
export const runtime='nodejs';export const dynamic='force-dynamic';
export async function GET(request,{params}){
 if(process.env.FEED_BATCHES!=='1')return Response.json({object:'error',code:'feed_batches.disabled'},{status:404,headers:{'Cache-Control':'private, no-store'}});
 const s=ownerSession(request);if(!s.ok)return s.response;
 const q=new URL(request.url).searchParams;
 const batchId=(await params).batchId;
 const result=await readFeedBatch(s.actor,batchId,{stateHeader:request.headers.get('x-tomorrow-state')??null,timeZone:q.get('timeZone')??'Asia/Shanghai'});
 return Response.json(result.body,{status:result.status,headers:{...s.headers,'Cache-Control':'private, no-store'}});
}
