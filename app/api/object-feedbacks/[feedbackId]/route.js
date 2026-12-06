import { NextResponse } from 'next/server';
import { store } from '@/server/tomorrow/application/persistence';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';

export const dynamic = 'force-dynamic';

function notFound(id) {
  return NextResponse.json({ object: 'error', code: 'object_feedback.not_found', message: 'not found', id, synthetic: true }, { status: 404 });
}
export async function GET(request, context) {
  const { feedbackId } = await context.params;
  const row = store.objectFeedbacks.get(feedbackId);
  if (!row) return notFound(feedbackId);
  return NextResponse.json({ object: 'object_feedback', data: row, synthetic: true });
}
export async function PATCH(request, context) {
  const { feedbackId } = await context.params;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return NextResponse.json(parsed.error, { status: parsed.status });
  const body = parsed.body;
  const has = body.rating !== undefined || body.labels !== undefined || body.note !== undefined;
  if (!has) return NextResponse.json({ object: 'error', code: 'invalid_patch', message: 'rating/labels/note required', synthetic: true }, { status: 400 });
  if (body.rating !== undefined && body.rating !== null && (!Number.isInteger(body.rating) || body.rating < 1 || body.rating > 5)) return NextResponse.json({ object: 'error', code: 'invalid_rating', synthetic: true }, { status: 400 });
  const row = store.objectFeedbacks.patch(feedbackId, body);
  if (!row) return notFound(feedbackId);
  return NextResponse.json({ object: 'object_feedback', data: row, synthetic: true });
}