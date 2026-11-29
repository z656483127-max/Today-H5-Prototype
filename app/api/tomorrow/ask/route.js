import { NextResponse } from 'next/server';
import { readForOwner, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { pickQuestion, handleRefusal, createAskLog } from '@/server/tomorrow/proactiveAsk';
import { createQuotaStore } from '@/server/tomorrow/engagementQuota';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// B2 #42 自主发问端点：GET 生成下一个问题（readForOwner，读不限流，标注「规则版发问」）；
// POST 记录拒答类型（ownerWriteSession 限流）→ 返回规则版处理动作，并追加 ask-log 台账。
export async function GET(request) {
  return readForOwner(request, (actor) => {
    const q = new URL(request.url).searchParams;
    const topic = q.get('topic') || '';
    const text = q.get('text') || '';
    const quota = createQuotaStore().get(actor, topic || text);
    const picked = pickQuestion({ text, topic, quota });
    return {
      object: 'ask',
      actor,
      topic,
      question: picked.question,
      templateId: picked.templateId,
      signals: picked.signals,
      phase: picked.phase,
      attempt: quota.timesAsked,
      note: picked.note,
      rule: picked.rule,
    };
  });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  let body = null;
  try { body = await request.json(); } catch { body = null; }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ object: 'error', code: 'demo.invalid_input', message: 'invalid json body' }, { status: 400 });
  }
  const handled = handleRefusal({ type: body.type, topic: body.topic });
  if (!handled.ok) return NextResponse.json({ object: 'error', code: 'demo.invalid_input', message: handled.message }, { status: 400 });
  const log = createAskLog().append(session.actor, {
    topic: handled.topic || null,
    question: body.question || null,
    refusal_type: handled.type,
    action: handled.action,
    note: handled.note,
  });
  if (!log.ok) return NextResponse.json({ object: 'error', code: 'demo.storage_error', message: log.message }, { status: 503 });
  return NextResponse.json({
    object: 'ask_log',
    type: handled.type,
    topic: handled.topic,
    action: handled.action,
    note: handled.note,
    entryId: log.entry.id,
    rule: handled.rule,
  }, { status: 200 });
}
