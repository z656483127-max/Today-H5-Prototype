import { NextResponse } from 'next/server';
import { memoryRequest } from '@/server/tomorrow/memoryHttp';
import { normalizeMemoryError } from '@/server/tomorrow/errorEnvelope';
export const runtime='nodejs';
export const dynamic='force-dynamic';
// W2-B：错误信封统一。memoryHttp 旧形状（401/403 缺 code、裸码 not_found/conflict、无效 JSON 缺 message）
// 在此归一为 {object:'error', code:demo.*, message}；状态码不变。
async function normalize(res) {
  if (res.ok) return res;
  const json = await res.clone().json().catch(() => null);
  const e = normalizeMemoryError({ status: res.status, json });
  return NextResponse.json(e.body, { status: e.status });
}
export async function GET(r){ return normalize(await memoryRequest(r,'GET')); }
export async function POST(r){ return normalize(await memoryRequest(r,'POST')); }
