import { NextResponse } from 'next/server';
import { store } from '@/server/tomorrow/application/persistence';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';

export const dynamic = 'force-dynamic';

// OWN 写契约：POST /api/object-feedbacks（目标 POST /v1/object-feedbacks 语义未实测）
const TYPES = ['card', 'task', 'widget', 'brief', 'ongoing', 'other'];
function validate(body) {
  if (!body || typeof body !== 'object') return 'body required';
  if (!TYPES.includes(body.objectType)) return 'objectType must be one of ' + TYPES.join('|');
  if (typeof body.objectId !== 'string' || !body.objectId.trim()) return 'objectId required';
  if (body.rating !== undefined && body.rating !== null && (!Number.isInteger(body.rating) || body.rating < 1 || body.rating > 5)) return 'rating must be integer 1..5';
  if (body.labels !== undefined && (!Array.isArray(body.labels) || body.labels.some((x) => typeof x !== 'string'))) return 'labels must be string[]';
  if (body.note !== undefined && body.note !== null && (typeof body.note !== 'string' || body.note.length > 2000)) return 'note must be string <=2000';
  return null;
}
export async function GET(request) {
  const url = new URL(request.url);
  const limit = Math.min(Number(url.searchParams.get('limit') || 20), 100);
  const items = store.objectFeedbacks.list({ limit });
  return NextResponse.json({ object: 'list', data: items, nextCursor: null, hasMore: false });
}
export async function POST(request) {
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return NextResponse.json(parsed.error, { status: parsed.status });
  const body = parsed.body;
  const err = validate(body);
  if (err) return NextResponse.json({ object: 'error', code: 'invalid_object_feedback', message: err, synthetic: true }, { status: 400 });
  const r = store.objectFeedbacks.create({ objectType: body.objectType, objectId: body.objectId, rating: body.rating ?? null, labels: body.labels || [], note: body.note ?? null });
  return NextResponse.json({ object: 'object_feedback', data: r.data, synthetic: true, note: 'OWN 写契约：目标响应未实测' }, { status: 201 });
}