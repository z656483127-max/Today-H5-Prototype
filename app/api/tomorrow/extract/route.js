import { NextResponse } from 'next/server';
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { extractFacts } from '@/server/tomorrow/memoryExtract';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// B3 #45 记忆抽取端点：POST 文本 → 候选 facts（标注待确认）。
// 红线：候选**不自动落库**——用户确认后走既有 POST /api/tomorrow/memory 写入；本端点只读返回候选。
export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  let body = null;
  try { body = await request.json(); } catch { body = null; }
  if (!body || typeof body !== 'object' || typeof body.text !== 'string' || !body.text.trim()) {
    return NextResponse.json({ object: 'error', code: 'demo.invalid_input', message: 'text required' }, { status: 400 });
  }
  const r = extractFacts({ text: body.text, turn: body.turn || null });
  if (!r.ok) return NextResponse.json({ object: 'error', code: 'demo.capability_disabled', message: r.message }, { status: 503 });
  return NextResponse.json({
    object: 'extract',
    actor: session.actor,
    llmImplemented: r.llmImplemented,
    rule: r.rule,
    note: r.note,
    facts: r.facts,
    count: r.facts.length,
  }, { status: 200 });
}
