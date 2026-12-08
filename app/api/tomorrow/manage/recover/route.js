import {createManageService} from '@/server/tomorrow/application/manage';
import {timingSafeEqual} from 'node:crypto';
import { beatLoop } from '@/server/tomorrow/loopHeartbeat';
export const runtime='nodejs';export const dynamic='force-dynamic';
function handlePost(request){
 if(process.env.MANAGE_BYPASS!=='1')return Response.json({enabled:false},{status:404});
 const expected=Buffer.from(process.env.GUARDIAN_TOKEN||''),provided=Buffer.from(request.headers.get('x-guardian-token')||'');
 if(!expected.length||expected.length!==provided.length||!timingSafeEqual(expected,provided))return Response.json({code:'forbidden'},{status:403});
 const result=createManageService().recover();return Response.json(result,{status:result.ok?200:503,headers:{'Cache-Control':'private, no-store'}});
}

// L1 回路心跳（cc 2026-12-06）：每次被定时器调用都打点；401/403（token 不对）也算失败，暴露配置问题。
export async function POST(request) {
  let response;
  try { response = await handlePost(request); }
  catch (error) { beatLoop('manage_recover', { ok: false, note: String(error && error.message || error) }); throw error; }
  beatLoop('manage_recover', { ok: !!response && response.status < 400, note: response ? 'HTTP ' + response.status : '' });
  return response;
}

