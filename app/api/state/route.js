// LEGACY-PROTOTYPE: 原型自有聊天/状态通道（非逆向产物、非云端契约）
// 依赖：components/ChatPanel.jsx；后续接入 /v1/conversations 时替换
import { NextResponse } from 'next/server';
import { load, now } from '@/lib/store';
import { ownerSession, readForOwner } from '@/server/tomorrow/ownerRead';
import { authnEnabled } from '@/server/tomorrow/authn';
import { todayCards } from '@/lib/cards';
import { hasKey } from '@/server/tomorrow/application/capabilities';
import { modelStatus } from '@/server/ports/model.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request) {
  if (authnEnabled()) return Response.json({object:'error',code:'legacy.unavailable'},{status:404});
  return readForOwner(request,()=>{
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
  });
}

// Retired legacy mutators: reset/wipe/seed/generate do not read or write any store.
export async function POST(request) {
  const session=ownerSession(request);
  if(!session.ok)return session.response;
  return Response.json({object:'error',code:'legacy.writes_disabled',message:'旧状态写入口已关闭；请使用显式任务、记忆和偏好入口。'},{status:410,headers:session.headers});
}
