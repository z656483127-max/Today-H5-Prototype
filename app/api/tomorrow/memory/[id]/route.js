import { NextResponse } from 'next/server';
import { memoryRequest } from '@/server/tomorrow/memoryHttp';
import { normalizeMemoryError } from '@/server/tomorrow/errorEnvelope';
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
export const runtime='nodejs';
export const dynamic='force-dynamic';
// W2-B：错误信封统一（同 memory/route.js）：401/403 补 code；裸码映射 demo.*；无效 JSON → demo.invalid_json + message。
// W3-A：PATCH/DELETE 写端点接每 actor 每端点限流（GET 读不限）。
async function normalize(res) {
  if (res.ok) return res;
  const json = await res.clone().json().catch(() => null);
  const e = normalizeMemoryError({ status: res.status, json });
  return NextResponse.json(e.body, { status: e.status });
}
export async function GET(r,{params}){return normalize(await memoryRequest(r,'GET',(await params).id));}
export async function PATCH(r,{params}){const session=ownerWriteSession(r);if(!session.ok)return session.response;return normalize(await memoryRequest(r,'PATCH',(await params).id));}
export async function DELETE(r,{params}){const session=ownerWriteSession(r);if(!session.ok)return session.response;return normalize(await memoryRequest(r,'DELETE',(await params).id));}
