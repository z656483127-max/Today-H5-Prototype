// 记忆页「我对你的了解」（cc 2026-12-08，M3）：GET 返回模型写的画像与新旧状态；需要时后台重写（updating=true，前端稍后再取一次）。
// 依据的事实被改/删后整份不返回正文（state=stale），删掉的事不会还挂在画像里。
// POST {text}（B4）：他说哪里不对 → 记成一条「他说的」记忆、旧说法对账失效、画像立刻重写。
import { ownerSession, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { ensureSummary, correctSummary } from '@/server/tomorrow/application/memorySummary';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { errorBody } from '@/server/tomorrow/errorEnvelope';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  const r = ensureSummary(session.actor);
  return Response.json(r, { status: r.ok ? 200 : 503, headers: session.headers });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const r = correctSummary(session.actor, parsed.body.text);
  if (!r.ok) {
    const status = r.code === 'invalid_input' ? 400 : 503;
    return Response.json(errorBody(status === 400 ? 'demo.invalid_input' : 'demo.storage_error', r.message || r.code), { status, headers: session.headers });
  }
  const { job, ...out } = r;
  return Response.json(out, { headers: session.headers });
}
