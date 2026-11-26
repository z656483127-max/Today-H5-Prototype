import { NextResponse } from 'next/server';
import { load, save, now, uid } from '@/lib/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const store = load();
  return NextResponse.json({ ok: true, memories: store.memories });
}

export async function POST(req) {
  const body = await req.json().catch(() => ({}));
  const store = load();
  if (body.action === 'clear') {
    store.memories = [];
    save(store);
    return NextResponse.json({ ok: true });
  }
  if (body.action === 'delete') {
    store.memories = store.memories.filter((m) => m.id !== body.id);
    save(store);
    return NextResponse.json({ ok: true });
  }
  if (body.action === 'add') {
    const m = { id: uid('mem'), domain: body.domain || 'life', kind: body.kind || 'fact', content: String(body.content || '').slice(0, 160), source: 'manual', confidence: 1, createdAt: now(), updatedAt: now() };
    if (!m.content) return NextResponse.json({ ok: false }, { status: 400 });
    store.memories.unshift(m);
    save(store);
    return NextResponse.json({ ok: true, memory: m });
  }
  if (body.action === 'export') {
    return NextResponse.json({ ok: true, markdown: store.memories.map((m) => `- [${m.domain}/${m.kind}] ${m.content}`).join('\n') });
  }
  return NextResponse.json({ ok: false, error: 'unknown action' }, { status: 400 });
}
