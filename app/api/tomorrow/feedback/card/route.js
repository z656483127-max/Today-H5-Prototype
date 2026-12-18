import {ownerSession,ownerWriteSession} from '@/server/tomorrow/ownerRead';
import {parseJsonObject} from '@/server/tomorrow/parseJsonObject';
import {createCardFeedbackService} from '@/server/tomorrow/application/manage';
export const runtime='nodejs';export const dynamic='force-dynamic';
// 今日批次卡四类反馈的独立用户入口：不依赖 MANAGE_BYPASS（管理端点仍按原门禁整体关闭）。
// 挂在已登记的 /api/tomorrow/feedback 作用域下，账号模式经 middleware 的 SCOPED_APIS 放行 owner 会话。
const service=createCardFeedbackService();
const publicHeaders=s=>({...s.headers,'Cache-Control':'private, no-store'});
export function GET(request){
 const s=ownerSession(request);if(!s.ok)return s.response;
 let result;try{result=service.read(s.actor);}catch{result={ok:false,object:'error',code:'storage_error',status:503,message:'反馈状态暂不可读，请稍后重试'};}
 const {status,...body}=result;
 return Response.json(body,{status:status??(result.ok?200:503),headers:publicHeaders(s)});
}
export async function POST(request){
 const s=ownerWriteSession(request);if(!s.ok)return s.response;
 const parsed=await parseJsonObject(request);if(!parsed.ok)return Response.json(parsed.error,{status:parsed.status,headers:s.headers});
 let result;try{result=await service.submit(s.actor,parsed.body);}catch{result={ok:false,object:'error',code:'storage_error',status:503,message:'反馈暂未保存，请稍后重试'};}
 const {status,...body}=result;
 return Response.json(body,{status:status??(result.ok?200:503),headers:publicHeaders(s)});
}
