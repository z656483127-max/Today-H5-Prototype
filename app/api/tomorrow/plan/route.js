import {store} from '@/server/store';
import {ownerSession} from '@/server/tomorrow/ownerRead';
import {acceptConfiguredRun,questionsOf} from '@/server/tomorrow/runService';
export const dynamic='force-dynamic';
export async function POST(request){
  const session=ownerSession(request);if(!session.ok)return session.response;
  let body;try{body=await request.json();}catch{return Response.json({object:'error',code:'demo.invalid_json',message:'无效JSON'},{status:400});}
  if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['text','operationId','memoryRefs'].includes(k)))return Response.json({object:'error',code:'demo.invalid_input',message:'只接受文本、操作ID和显式引用；模式由服务端决定'},{status:400});
  const mode=process.env.TOMORROW_PLANNER_MODE||'rule';
  const r=await acceptConfiguredRun(store,{text:body.text,operationId:body.operationId,actor:session.actor,memoryRefs:body.memoryRefs,signal:request.signal,mode});
  if(!r.ok)return Response.json({ok:false,object:'error',code:r.code||'run.preview_failed',message:r.error,mode},{status:r.status||500});
  // B2C：ask 走 A 方案（无独立队列端点）——clarify 返回补 outcome:'ask' 字段（有澄清问题=先问一句）。
  const questions=questionsOf(r.draft);
  return Response.json({object:'run',runId:r.run.id,operationId:r.run.operationId,run:r.run,draft:r.draft,draftVersion:r.draftVersion,duplicate:!!r.duplicate,questions,outcome:questions.length?'ask':null,mode:r.mode},{headers:session.headers});
}
