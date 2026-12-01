import { NextResponse } from 'next/server';
import { ownerWriteSession, readForOwner } from '@/server/tomorrow/ownerRead';
import { saveVoiceNote, listVoiceNotes, validVoiceNote } from '@/server/tomorrow/voiceNotes';
import { errorBody } from '@/server/tomorrow/errorEnvelope';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// B2 语音笔记端点（显式保存；独立域，不进 C5 自动注入）
// POST /api/tomorrow/voice/notes {text, operationId} → {ok, created, note}
//   - 用户点「确认保存」才调用；取消/转写失败不调用 = 零写入
//   - 同 operationId 重复确认 → created:false（只保存一条）
// GET /api/tomorrow/voice/notes → {object:'voice-notes', items:[{id,text,source,at}]}（记忆页「语音」Tab 读口）
export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  let body = {};
  try { body = await request.json(); } catch (e) {
    return NextResponse.json(errorBody('demo.invalid_json', '无效 JSON'), { status: 400 });
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json(errorBody('demo.invalid_input', '请求必须为对象'), { status: 400 });
  }
  if (!validVoiceNote({ text: body.text, operationId: body.operationId })) {
    return NextResponse.json(errorBody('demo.invalid_input', 'text 非空且 ≤2000 字，operationId 必填（≤128）'), { status: 400 });
  }
  const r = saveVoiceNote({ actor: session.actor, text: body.text, operationId: body.operationId });
  if (!r.ok) {
    return NextResponse.json(errorBody('demo.storage_error', '语音笔记保存失败：' + r.message), { status: 503 });
  }
  return NextResponse.json({ object: 'voice-note', ok: true, created: !!r.created, note: r.note });
}

export function GET(request) {
  return readForOwner(request, (actor) => {
    const r = listVoiceNotes({ actor });
    if (!r.ok) return { object: 'error', code: 'demo.storage_error', message: '语音笔记读取失败：' + r.error };
    return { object: 'voice-notes', items: r.items, note: '只显示你确认保存过的转写原文；这些笔记不进入每轮对话注入' };
  });
}
