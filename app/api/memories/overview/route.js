import {store} from '@/server/tomorrow/application/persistence';
import {readForOwner} from '@/server/tomorrow/ownerRead';
export const dynamic='force-dynamic';
export async function GET(request) {
  return readForOwner(request,()=>({success:true,code:'common.ok',message:'OK',data:{enableHealth:true,items:store.memories.overview()}}));
}
