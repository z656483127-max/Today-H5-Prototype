import { ownerSession } from '@/server/tomorrow/ownerRead';
import { createBrakeStore } from '@/server/tomorrow/brake';
import { readPushCandidates } from '@/server/tomorrow/pushCandidates';

export const dynamic='force-dynamic';
export async function GET(request) {
  const session=ownerSession(request);if(!session.ok)return session.response;
  try {
    const candidates=readPushCandidates({actor:session.actor});
    if(!candidates.ok)return Response.json(candidates,{status:503,headers:session.headers});
    return Response.json({ok:true,object:'brakes',items:candidates.held,overrides:createBrakeStore().listOverrides({actor:session.actor})},{headers:session.headers});
  }catch{return Response.json({ok:false,code:'brake.storage_error',message:'无法读取刹车记录'},{status:503,headers:session.headers});}
}
