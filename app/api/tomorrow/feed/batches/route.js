import {ownerSession} from '@/server/tomorrow/ownerRead';
import {readFeedBatches} from '@/server/tomorrow/application/feedBatches';
export const runtime='nodejs';export const dynamic='force-dynamic';
export async function GET(request){
 // 统一信封（内联，避免新增 import 破坏 feed-batches 的源文本 rehost 测试）
 if(process.env.FEED_BATCHES!=='1')return Response.json({object:'error',code:'demo.feature_disabled',message:'该接口未启用'},{status:404,headers:{'Cache-Control':'private, no-store'}});
 const s=ownerSession(request);if(!s.ok)return s.response;const q=new URL(request.url).searchParams;
 const result=await readFeedBatches(s.actor,request.headers.get('x-tomorrow-state'),{cursor:q.has('cursor')?q.get('cursor'):undefined,limit:q.has('limit')?q.get('limit'):undefined,dayKey:q.has('dayKey')?q.get('dayKey'):undefined,timeZone:q.get('timeZone')??'Asia/Shanghai'});
 return Response.json(result.body,{status:result.status,headers:{...s.headers,'Cache-Control':'private, no-store'}});
}
