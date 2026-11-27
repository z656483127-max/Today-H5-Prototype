// LEGACY-PROTOTYPE: 原型自有聊天/状态通道（非逆向产物、非云端契约）
// 依赖：components/ChatPanel.jsx；后续接入 /v1/conversations 时替换
import { NextResponse } from 'next/server';
import { load, save, uid, now } from '@/lib/store';
import { generateBatch, todayCards } from '@/lib/cards';
import { hasKey } from '@/lib/llm';
import { modelStatus } from '@/server/ports/model.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const store = load();
  return NextResponse.json({
    hasKey: hasKey(),
    model: modelStatus(), // TM0-04：实际模式（configured/enabled/gateOpen/requestMode），不以 hasKey 冒充 LIVE
    now: now(),
    settings: store.settings,
    memories: store.memories.slice(0, 100),
    cards: todayCards(store),
    messages: (store.messages || []).slice(-20).map((m) => ({ id: m.id, role: m.role, text: (m.parts || []).map((p) => p.text || '').join(''), createdAt: m.createdAt })),
    tasks: store.tasks.slice(0, 50),
    automation: store.automation || null,
    usage: store.usage,
    counts: { memories: store.memories.length, cards: store.cards.length, batches: store.batches.length },
  });
}

export async function POST(req) {
  const body = await req.json().catch(() => ({}));
  const store = load();
  if (body.action === 'reset') {
    store.cards = [];
    store.batches = [];
    store.automation = { lastRuns: [], lastTickAt: null };
    save(store);
    return NextResponse.json({ ok: true });
  }
  if (body.action === 'wipe') {
    store.memories = [];
    store.cards = [];
    store.batches = [];
    store.tasks = [];
    store.messages = [];
    store.feedback = [];
    store.usage = { turns: 0, tokensIn: 0, tokensOut: 0 };
    store.automation = { lastRuns: [], lastTickAt: null };
    save(store);
    return NextResponse.json({ ok: true });
  }
  if (body.action === 'seed') {
    const pairs = [
      ['user', '今天天气怎么样？要不要带伞？'],
      ['assistant', '上海今天阴，9.5°C，全天 2.4–12.2°C，降水概率 0%，不用带伞。早晚温差接近 10°C，出门加一件外套。'],
      ['user', '帮我创建一个任务：下午 3 点给客户回电话'],
      ['assistant', '任务建好了：下午 3 点给客户回电话。到点前我会提醒你。'],
    ];
    for (const [role, text] of pairs) {
      store.messages.push({ id: uid('msg'), role, parts: [{ type: 'text', text }], createdAt: now() });
    }
    save(store);
    return NextResponse.json({ ok: true });
  }
  if (body.action === 'generate') {
    const r = await generateBatch(store, { reason: 'manual', force: true });
    save(store);
    return NextResponse.json({ ok: true, batch: r.batch, cards: r.cards });
  }
  return NextResponse.json({ ok: false, error: 'unknown action' }, { status: 400 });
}
