import { NextResponse } from 'next/server';
import { readForOwner, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { extractFacts } from '@/server/tomorrow/memoryExtract';
import { anchorExtractMeta } from '@/server/tomorrow/anchorCheck';
import { addPending, listPending, removePending } from '@/server/tomorrow/extractStore';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// 记忆抽取端点（gateway 接线 · 2026-11-30）：
// GET  读「待确认队列」（模型/规则抽取的候选，需用户确认才落库）
// POST 手动抽取一段文本 → 候选（同时入队）
// PATCH 移除候选（用户点「不对」）；id 必填
// 红线：候选**不自动落库**——用户确认后走 POST /api/tomorrow/memory 写入。
export async function GET(request) {
  return readForOwner(request, (actor) => {
    let items;
    try { items = listPending(actor); } catch {
      return NextResponse.json({ ok: false, object: 'error', code: 'extract.storage_error', message: '候选存储不可读' }, { status: 503 });
    }
    return {
      object: 'extract',
      items,
      llmImplemented: process.env.TOMORROW_EXTRACT_MODEL === '1',
      rule: process.env.TOMORROW_EXTRACT_MODEL === '1'
        ? '模型抽取（DeepSeek）；候选待确认，不自动落库'
        : '规则模板抽取；候选待确认，不自动落库',
    };
  });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  let body = null;
  let parseFailed = false;
  try { body = await request.json(); } catch { parseFailed = true; }
  if (parseFailed || !body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ object: 'error', code: 'demo.invalid_json', message: '无效 JSON' }, { status: 400 });
  }
  if (typeof body.text !== 'string' || !body.text.trim()) {
    return NextResponse.json({ object: 'error', code: 'demo.invalid_input', message: 'text required' }, { status: 400 });
  }
  const r = await extractFacts({ text: body.text, turn: body.turn || null });
  if (!r.ok) return NextResponse.json({ object: 'error', code: 'demo.capability_disabled', message: r.message }, { status: 503 });
  if (body.enqueue !== false && Array.isArray(r.facts) && r.facts.length) {
    const saved = addPending(session.actor, r.facts, { originText: body.text });
    if (!saved.ok) return NextResponse.json({ object: 'error', ...saved }, { status: 503 });
  }
  return NextResponse.json({
    object: 'extract',
    actor: session.actor,
    llmImplemented: r.llmImplemented,
    mode: r.mode || null,
    ...anchorExtractMeta(r),
    rule: r.rule,
    note: r.note,
    facts: r.facts,
    count: r.facts.length,
  }, { status: 200 });
}

export async function PATCH(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  let body = null;
  try { body = await request.json(); } catch { body = null; }
  if (!body || typeof body.id !== 'string' || !body.id) {
    return NextResponse.json({ object: 'error', code: 'demo.invalid_input', message: 'id required' }, { status: 400 });
  }
  const r = removePending(session.actor, body.id);
  if (!r.ok) return NextResponse.json({ object: 'error', ...r }, { status: 503 });
  return NextResponse.json({ object: 'extract-removed', removed: r.removed }, { status: 200 });
}
