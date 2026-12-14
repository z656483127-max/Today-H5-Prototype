import {NextResponse} from 'next/server';
import {parseJsonObject} from './parseJsonObject.js';
import {verifyOwnerRequest,gateOwnerRequest} from './ownerRead.js';
import {ownerMemory} from './application/memory.js';

const codes={invalid_input:400,not_found:404,forbidden:403,conflict:409,storage_error:503,quota_exceeded:429};

export async function memoryRequest(request, method, id, parsedBody) {
  const v=verifyOwnerRequest(request), g=gateOwnerRequest(v);
  if(!g.ok)return NextResponse.json({object:'error',message:g.error,...(g.code ? {code:g.code} : {})},{status:g.status});
  const memory = ownerMemory(v.actor);
  let result;
  if (method === 'GET') {
    const q = new URL(request.url).searchParams;
    result = id ? (q.get('view') === 'history' ? memory.getMemoryHistory(id) : memory.get(id))
      : memory.list({scope:q.get('scope'),theme:q.get('theme'),taskId:q.get('taskId')});
  } else {
    const parsed = parsedBody ?? await parseJsonObject(request);
    if (!parsed.ok) return NextResponse.json(parsed.error,{status:parsed.status});
    const body = parsed.body;
    // U8 记忆写入方权限矩阵：写入方（writer）与来源性质（provenance）只能由进程内受控路径声明。
    // 请求体里带这两个字段一律剥掉（不报错、按普通用户写入），网页端无法伪造成「我猜的 / 我办成的」。
    delete body.writer; delete body.provenance;
    if (!memory.acceptsTask(body.taskId)) return NextResponse.json({object:'error',code:'not_found'},{status:404});
    if (method === 'POST' && (body.factId !== undefined || body.version !== undefined)) {
      return NextResponse.json({object:'error',code:'invalid_input',message:'use PATCH for corrections'},{status:400});
    }
    if (method === 'PATCH') {
      const command = body.mode === 'insert' || body.mode === 'rename';
      if (command && (!Number.isSafeInteger(body.version) || body.version < 1)) {
        return NextResponse.json({ok:false,object:'error',code:'invalid_input',message:'insert/rename 需要当前 version（CAS）'},{status:400});
      }
      if (body.mode === 'insert') result = memory.insertIntoMemory(id,body);
      else if (body.mode === 'rename') result = memory.renameMemory(id,body);
      else result = memory.correct(id,body);
    } else if (method === 'DELETE') result = memory.remove(id,body);
    else result = memory.save(id,body,method === 'POST');
  }
  return NextResponse.json(result,{status:result.ok?200:codes[result.code]||500});
}
