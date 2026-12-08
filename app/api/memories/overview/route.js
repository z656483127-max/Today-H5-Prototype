import {store} from '@/server/tomorrow/application/persistence';
import {readForOwner, legacyGlobalUnavailable} from '@/server/tomorrow/ownerRead';
export const dynamic='force-dynamic';
export async function GET(request) {
  // A1：memories 表无 owner 列，readForOwner 只做登录门、回调忽略 actor → 账号模式整路由 404。
  const gate = legacyGlobalUnavailable();
  if (gate) return gate;
  return readForOwner(request,()=>({success:true,code:'common.ok',message:'OK',data:{enableHealth:true,items:store.memories.overview()}}));
}
