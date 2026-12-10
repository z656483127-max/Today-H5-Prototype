// 打扰预算对他可见、可恢复（cc 2026-12-10）：GET 现在的档位与原因；POST {reset:true} 恢复正常（之前的信号不再算）
// 注：本文件被测试直接 import（deps 注入可测），故用相对路径。
import { ownerSession, ownerWriteSession } from '../../../../../server/tomorrow/ownerRead.js';
import { readInterruptBudget, resetInterruptBudget } from '../../../../../server/tomorrow/application/userControls.js';
import { parseJsonObject } from '../../../../../server/tomorrow/parseJsonObject.js';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const pickBudget = (b) => ({ level: b.level, label: b.label, pushCap: b.pushCap, cardsPerBatch: b.cardsPerBatch, why: b.why });

export function GET(request, context = {}, deps = {}) {
  const session = (deps.ownerSession ?? ownerSession)(request);
  if (!session.ok) return session.response;
  return Response.json({ object: 'interruptBudget', ...pickBudget((deps.budget ?? readInterruptBudget)(session.actor)) }, { headers: { ...session.headers, 'Cache-Control': 'private, no-store' } });
}
export async function POST(request, context = {}, deps = {}) {
  const session = (deps.ownerWriteSession ?? ownerWriteSession)(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  if (parsed.body.reset !== true) return Response.json({ object: 'error', code: 'interrupt.invalid_input', message: '只支持 {reset:true}' }, { status: 400, headers: session.headers });
  const r = (deps.setFlags ?? resetInterruptBudget)(session.actor);
  if (!r.ok) return Response.json({ object: 'error', code: 'interrupt.storage_error', message: '没恢复成功，稍后再试' }, { status: 503, headers: session.headers });
  return Response.json({ object: 'interruptBudget', ...pickBudget((deps.budget ?? readInterruptBudget)(session.actor)) }, { headers: session.headers });
}
