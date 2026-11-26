import { NextResponse } from 'next/server';
import { load, save, now, uid } from '@/lib/store';
import { generateBatch, todayCards } from '@/lib/cards';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req) {
  const store = load();
  const refresh = new URL(req.url).searchParams.get('refresh') === '1';
  if (refresh || todayCards(store).length === 0) {
    const r = await generateBatch(store, { reason: 'manual', force: refresh });
    save(store);
    return NextResponse.json({ ok: true, batch: r.batch, cards: r.cards });
  }
  return NextResponse.json({ ok: true, cards: todayCards(store) });
}

export async function POST(req) {
  const body = await req.json().catch(() => ({}));
  const store = load();
  const card = store.cards.find((c) => c.id === body.cardId);
  if (!card) return NextResponse.json({ ok: false, error: 'card not found' }, { status: 404 });

  const fb = { id: uid('fb'), cardId: card.id, action: body.action, text: body.text || null, at: now() };
  store.feedback.unshift(fb);
  store.feedback = store.feedback.slice(0, 300);

  if (body.action === 'useful') card.feedback = 'useful';
  else if (body.action === 'not_interested') card.feedback = 'not_interested';
  else if (body.action === 'adjust') {
    card.feedback = 'adjusted';
    card.adjustText = body.text || null;
  } else if (body.action === 'report') card.feedback = 'reported';
  else return NextResponse.json({ ok: false, error: 'unknown action' }, { status: 400 });

  save(store);
  return NextResponse.json({ ok: true, card });
}
