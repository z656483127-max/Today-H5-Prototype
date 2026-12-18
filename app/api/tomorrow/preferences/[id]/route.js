import { NextResponse } from 'next/server';
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { storeForOwner } from '@/server/tomorrow/application/persistence';
import {parseJsonObject} from '@/server/tomorrow/parseJsonObject';
import { deletePref } from '@/server/tomorrow/application/preferences';

export const dynamic = 'force-dynamic';

// W3-A：DELETE 写端点接每 actor 每端点限流（401/403/429 由 ownerWriteSession 统一返回）。
export async function DELETE(request, { params }) {
  const { id } = await params;
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  let cas={};
  if(process.env.MANAGE_BYPASS==='1'){
   const parsed=await parseJsonObject(request);if(!parsed.ok)return NextResponse.json(parsed.error,{status:parsed.status,headers:session.headers});cas=parsed.body;if(Object.keys(cas).some(key=>!['expectedVersion','expectedHash','operationId'].includes(key)))return NextResponse.json({object:'error',code:'demo.invalid_input'},{status:400,headers:session.headers});
  }else{
   // 关态仍兼容无 body 的旧 DELETE；若新客户端附带 CAS 元数据则读取，供合并视图中管理来源条目的同源删除使用（缺省以当前快照为基线）。
   try{const raw=await request.text();if(raw&&raw.trim()){const body=JSON.parse(raw);if(body&&typeof body==='object'&&!Array.isArray(body))cas={expectedVersion:body.expectedVersion,expectedHash:body.expectedHash,operationId:body.operationId};}}catch{/* legacy DELETE without JSON body stays valid */}
  }
  let r;
  try {
    r = deletePref(storeForOwner(session.actor), { id: String(id || ''), actor: session.actor,expectedVersion:cas.expectedVersion,expectedHash:cas.expectedHash,operationId:cas.operationId });
  } catch {
    return NextResponse.json({ object: 'error', code: 'storage_error', message: '偏好存储暂不可用，请稍后重试' }, { status: 503, headers: session.headers });
  }
  if (!r.ok) return NextResponse.json({ object: 'error', code: r.code || (r.status === 404 ? 'demo.not_found' : 'demo.invalid_input'), message: r.error }, { status: r.status || 400,headers:session.headers });
  return NextResponse.json({ object: 'preference', removed: true,...(r.snapshot?{snapshot:r.snapshot}:{}) },{headers:session.headers});
}
