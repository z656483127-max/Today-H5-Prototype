import {createManageService} from '@/server/tomorrow/application/manage';
import {timingSafeEqual} from 'node:crypto';
export const runtime='nodejs';export const dynamic='force-dynamic';
export function POST(request){
 if(process.env.MANAGE_BYPASS!=='1')return Response.json({enabled:false},{status:404});
 const expected=Buffer.from(process.env.GUARDIAN_TOKEN||''),provided=Buffer.from(request.headers.get('x-guardian-token')||'');
 if(!expected.length||expected.length!==provided.length||!timingSafeEqual(expected,provided))return Response.json({code:'forbidden'},{status:403});
 const result=createManageService().recover();return Response.json(result,{status:result.ok?200:503,headers:{'Cache-Control':'private, no-store'}});
}
