import {storeForOwner,ownedOperationId} from '@/server/tomorrow/authn/ownerStore';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import {ownerSession} from '@/server/tomorrow/ownerRead';
import {acceptConfiguredRun,questionsOf,runIdOf} from '@/server/tomorrow/runService';
import {createHash} from 'node:crypto';
import {createMessageStore,validMessageKey} from '@/server/tomorrow/messageStore';
export const dynamic='force-dynamic';
export async function POST(request){
  const session=ownerSession(request);if(!session.ok)return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status });
  const { body } = parsed;
  if(Object.keys(body).some(k=>!['text','operationId','memoryRefs','conversationId','turnId'].includes(k)))return Response.json({object:'error',code:'demo.invalid_input',message:'只接受文本、操作ID和显式引用；模式由服务端决定'},{status:400});
  const scoped = 'conversationId' in body || 'turnId' in body;
  if (scoped && (!validMessageKey(body.conversationId) || typeof body.turnId !== 'string' ||
      !/^[A-Za-z0-9._-]{1,64}$/.test(body.turnId) || 'operationId' in body)) {
    return Response.json({ok:false,code:'demo.invalid_input',message:'会话草案需要合法的会话和轮次编号'},{status:400});
  }
  const operationId = scoped
    ? 'plan-' + createHash('sha256').update(JSON.stringify([session.actor,body.conversationId,body.turnId])).digest('hex')
    : ownedOperationId(session.actor,body.operationId);
  const scope = {actor:session.actor,conversationId:body.conversationId};
  const messages = scoped ? createMessageStore() : null;
  if (messages) {
    if (typeof body.text !== 'string' || !body.text.trim() || body.text.length > 2000) {
      return Response.json({ok:false,code:'demo.invalid_input',message:'草案需要一段有效原话'},{status:400});
    }
    const claim = messages.append({...scope,id:'user-'+body.turnId,role:'user',text:body.text,planRunId:runIdOf(operationId)});
    if (!claim.ok) return Response.json(claim,{status:claim.code === 'messages.conflict' ? 409 : 503});
  }
  const mode=process.env.TOMORROW_PLANNER_MODE||'rule';
  const r=await acceptConfiguredRun(storeForOwner(session.actor),{text:body.text,operationId,actor:session.actor,memoryRefs:body.memoryRefs,signal:request.signal,mode});
  if(!r.ok)return Response.json({ok:false,object:'error',code:r.code||'run.preview_failed',message:r.error,mode},{status:r.status||500});
  if (messages) {
    const saved = messages.append({...scope,id:'assistant-'+body.turnId,role:'assistant',
      text:'行动草案：'+(r.draft.title || '行动清单'),planRunId:r.run.id});
    if (!saved.ok) return Response.json(saved,{status:saved.code === 'messages.conflict' ? 409 : 503});
  }
  // B2C：ask 走 A 方案（无独立队列端点）——clarify 返回补 outcome:'ask' 字段（有澄清问题=先问一句）。
  const questions=questionsOf(r.draft);
  return Response.json({object:'run',runId:r.run.id,operationId:r.run.operationId,run:r.run,draft:r.draft,draftVersion:r.draftVersion,duplicate:!!r.duplicate,questions,outcome:questions.length?'ask':null,mode:r.mode},{headers:session.headers});
}
