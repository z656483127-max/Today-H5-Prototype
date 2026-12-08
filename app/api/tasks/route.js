import {storeForOwner} from '@/server/tomorrow/application/persistence';
import {readForOwner} from '@/server/tomorrow/ownerRead';
export const dynamic='force-dynamic';

// Response envelope retained; local access now requires the single-owner demo session.
export async function GET(request) {
  return readForOwner(request,(actor)=>{
    const store=storeForOwner(actor);
    const raw=new URL(request.url).searchParams.get('limit');
    const requested=raw===null?50:Number(raw);
    if(!Number.isInteger(requested)||requested<1)return Response.json({object:'error',code:'invalid_input',message:'limit 必须为正整数'},{status:400});
    const data=store.tasks.list({limit:Math.min(requested,100)});
    return {object:'list',data,nextCursor:null,hasMore:false};
  });
}
