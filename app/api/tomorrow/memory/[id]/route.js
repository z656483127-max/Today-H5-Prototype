import {requireMemoryEdit,ownerMemory} from '@/server/tomorrow/application/memory';
import { NextResponse } from 'next/server';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { memoryRequest } from '@/server/tomorrow/memoryHttp';
import { normalizeMemoryError } from '@/server/tomorrow/errorEnvelope';
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
export const runtime='nodejs';
export const dynamic='force-dynamic';
// W2-B：错误信封统一（同 memory/route.js）；W3-A：写端点限流。
// B1a #47：三档模式——PATCH {mode:'taboo'|'fact'|'correct'}（taboo 保留可恢复、fact 恢复、correct 既有版本更正）；
//          DELETE {mode:'clear'}（真删唯一入口，需显式 mode）；无 mode 且无 version 的 DELETE 拒绝（防误删）。
//          既有 CAS 成功路径不变：PATCH 无 mode → 原更正；DELETE 带 version → 原 CAS 删除。
const STATUS = { invalid_input: 400, not_found: 404, forbidden: 403, conflict: 409, storage_error: 503 };
async function normalize(res) {
  if (res.ok) return res;
  const json = await res.clone().json().catch(() => null);
  const e = normalizeMemoryError({ status: res.status, json });
  return NextResponse.json(e.body, { status: e.status });
}
async function modeResponse(result) {
  if (result.ok) return NextResponse.json(result, { status: 200 });
  return NextResponse.json(
    normalizeMemoryError({ status: STATUS[result.code] || 500, json: { code: result.code, message: result.message } }).body,
    { status: STATUS[result.code] || 500 },
  );
}
export async function GET(r,{params}){return normalize(await memoryRequest(r,'GET',(await params).id));}
export async function PATCH(r,{params}){
  const session=ownerWriteSession(r);if(!session.ok)return session.response;
  const denied=requireMemoryEdit(session.actor);if(denied)return NextResponse.json(denied,{status:denied.status});
  const id=(await params).id;
  const parsed = await parseJsonObject(r);
  if (!parsed.ok) return NextResponse.json(parsed.error, { status: parsed.status, headers: session.headers });
  const { body } = parsed;
  if(body.mode==='taboo'||body.mode==='fact'||body.mode==='correct'||body.mode==='pin'){
    const ver=Number(body.version);
    if(!Number.isInteger(ver)||ver<1)return NextResponse.json({object:'error',code:'demo.invalid_input',message:'mode 操作需要 version（CAS 防误改）'},{status:400});
    const store=ownerMemory(session.actor);
    if(body.mode==='taboo')return modeResponse(store.setMode(id,{...body,version:ver}));
    if(body.mode==='fact')return modeResponse(store.setMode(id,{...body,version:ver}));
    if(body.mode==='pin'){
      if(typeof body.pinned!=='boolean')return NextResponse.json({object:'error',code:'demo.invalid_input',message:"mode:'pin' 需要 pinned: true/false"},{status:400});
      return modeResponse(store.setMode(id,{...body,version:ver}));
    }
    if(typeof body.text!=='string')return NextResponse.json({object:'error',code:'demo.invalid_input',message:"mode:'correct' 需要 text"},{status:400});
    return modeResponse(store.setMode(id,{...body,version:ver}));
  }
  return normalize(await memoryRequest(r,'PATCH',id,parsed));
}
export async function DELETE(r,{params}){
  const session=ownerWriteSession(r);if(!session.ok)return session.response;
  const denied=requireMemoryEdit(session.actor);if(denied)return NextResponse.json(denied,{status:denied.status});
  const id=(await params).id;
  const parsed = await parseJsonObject(r, { optional: true });
  if (!parsed.ok) return NextResponse.json(parsed.error, { status: parsed.status, headers: session.headers });
  const { body } = parsed;
  if(body.mode==='clear'){
    if(body.withRaw!==undefined && typeof body.withRaw!=='boolean')return NextResponse.json({object:'error',code:'demo.invalid_input',message:'withRaw 只能是 true/false'},{status:400});
    return modeResponse(ownerMemory(session.actor).clear(id,{withRaw:body.withRaw===true}));
  }
  if(body.mode===undefined && body.version===undefined){
    return NextResponse.json({object:'error',code:'demo.invalid_input',message:"DELETE 需要显式 mode:'clear'（真删）或 version（CAS 删除）"},{status:400});
  }
  return normalize(await memoryRequest(r,'DELETE',id,parsed));
}
