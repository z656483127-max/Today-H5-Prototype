import { NextResponse } from 'next/server';
import { store } from '@/server/tomorrow/application/persistence';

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
  let body = {};
  try { body = await request.json(); } catch (e) { return NextResponse.json({ object: 'error', code: 'invalid_json', synthetic: true }, { status: 400 }); }
  const has = body.rating !== undefined || body.labels !== undefined || body.note !== undefined;
  if (!has) return NextResponse.json({ object: 'error', code: 'invalid_patch', message: 'rating/labels/note required', synthetic: true }, { status: 400 });
  if (body.rating !== undefined && body.rating !== null && (!Number.isInteger(body.rating) || body.rating < 1 || body.rating > 5)) return NextResponse.json({ object: 'error', code: 'invalid_rating', synthetic: true }, { status: 400 });
  const row = store.objectFeedbacks.patch(feedbackId, body);
  if (!row) return notFound(feedbackId);
  return NextResponse.json({ object: 'object_feedback', data: row, synthetic: true });
}