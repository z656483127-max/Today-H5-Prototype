import {ownerSession,ownerWriteSession} from '@/server/tomorrow/ownerRead';
import {parseJsonObject} from '@/server/tomorrow/parseJsonObject';
import {createManageService} from '@/server/tomorrow/application/manage';
export const runtime='nodejs';export const dynamic='force-dynamic';
const service=createManageService();
const respond=(value,headers)=>Response.json(value,{status:value.enabled===false?404:value.ok===false?(value.status??503):(value.status??200),headers});
// 统一信封（内联，避免新增 import 破坏 manage-impl/report-entry 的源文本 rehost 测试）
const disabled=()=>Response.json({object:'error',code:'demo.feature_disabled',message:'管理入口未启用（MANAGE_BYPASS=1 才开放）'},{status:404,headers:{'Cache-Control':'private, no-store'}});
export function GET(request){if(process.env.MANAGE_BYPASS!=='1')return disabled();const s=ownerSession(request);return s.ok?respond(service.read(s.actor),s.headers):s.response;}
export async function POST(request){
 if(process.env.MANAGE_BYPASS!=='1')return disabled();const s=ownerWriteSession(request);if(!s.ok)return s.response;
 const parsed=await parseJsonObject(request);if(!parsed.ok)return Response.json(parsed.error,{status:parsed.status,headers:s.headers});
 const result=parsed.body.type==='process'?service.process(s.actor,parsed.body.operationId):service.write(s.actor,parsed.body);
 if(result.ok&&result.status===202)setImmediate(()=>{try{service.process(s.actor,parsed.body.operationId);}catch{/* durable queued operation remains explicitly retryable */}});
 return respond(result,s.headers);
}
