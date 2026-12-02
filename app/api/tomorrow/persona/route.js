import { NextResponse } from 'next/server';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { readForOwner, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { store } from '@/server/tomorrow/application/persistence';
import { getPersona, setPersona } from '@/server/tomorrow/application/persona';
import { errorBody } from '@/server/tomorrow/errorEnvelope';

export const dynamic = 'force-dynamic';

// O17 助手人格（起名/风格/形象五态）端点：
//   GET  readForOwner → {object:'persona', persona}；persona 为 null 表示尚未起名/未设置，前端用默认 'Tomorrow' 呈现。
//   POST ownerWriteSession {name?,style?,avatarState?} → setPersona 合并写（校验不通过 400；落库失败 503）。
//   401/403/429 信封沿用 ownerWriteSession（ownerRead.js），GET 读不限流、写按 actor×endpoint 记次。
// 红线：起名必须用户确认才落——本端点即唯一写入口，服务端无任何自动写 persona 的路径。

export function GET(request) {
  return readForOwner(request, (actor) => {
    const r = getPersona(store, actor);
    if (!r.ok) throw new Error(r.message); // 读损坏 → 503 store.unavailable（fail-closed，不静默空）
    return { object: 'persona', persona: r.persona };
  });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return NextResponse.json(parsed.error, { status: parsed.status });
  const { body } = parsed;
  const r = setPersona(store, session.actor, body);
  if (!r.ok) {
    const status = r.code === 'storage_error' ? 503 : 400;
    const code = r.code === 'storage_error' ? 'demo.storage_error' : 'demo.invalid_input';
    return NextResponse.json(errorBody(code, r.message), { status });
  }
  return NextResponse.json({ object: 'persona', persona: r.persona }, { headers: session.headers });
}
