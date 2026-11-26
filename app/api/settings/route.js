import { NextResponse } from 'next/server';
import { load, save } from '@/lib/store';
import { hasKey, MODEL } from '@/lib/llm';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const store = load();
  return NextResponse.json({ ok: true, settings: store.settings, env: { hasKey: hasKey(), model: MODEL } });
}

export async function POST(req) {
  const body = await req.json().catch(() => ({}));
  const store = load();
  const allowed = ['agentName', 'userName', 'model', 'proactive', 'autoApproveLow'];
  for (const k of allowed) {
    if (body[k] !== undefined) store.settings[k] = body[k];
  }
  if (Array.isArray(body.briefTimes)) store.settings.briefTimes = body.briefTimes.filter((t) => /^\d{2}:\d{2}$/.test(t)).slice(0, 4);
  save(store);
  return NextResponse.json({ ok: true, settings: store.settings });
}
