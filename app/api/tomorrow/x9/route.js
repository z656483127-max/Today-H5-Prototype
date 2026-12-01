import { NextResponse } from 'next/server';
import { ownerWriteSession, readForOwner } from '@/server/tomorrow/ownerRead';
import { defaultX9Store } from '@/server/tomorrow/x9Store';
import { errorBody } from '@/server/tomorrow/errorEnvelope';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// X9 动态/点子/资源库端点（2026-11-30）。存储逻辑全部在 server/tomorrow/x9Store.js，本文件只做接线。
// 读：GET readForOwner → {object:'x9', activities:[], ideas:[], library:[]}（条目 {id,text,createdAt,updatedAt}）。
// 写：POST ownerWriteSession {kind:'activity'|'idea'|'library', text} → 追加（text 非空 ≤500 字；id=x9-随机）→ {ok,item}。
// 删：DELETE ownerWriteSession ?kind=&id= → 显式删除（kind+id 必填，缺一 400）。
// 存储损坏 fail-closed：503 统一信封（W2-B errorBody）；写端点限流由 ownerWriteSession 统一处理。

export function GET(request) {
  return readForOwner(request, (actor) => {
    const r = defaultX9Store().getX9(actor);
    if (!r.ok) {
      return NextResponse.json(errorBody('demo.storage_error', 'x9 数据读取失败：' + r.message), { status: 503 });
    }
    return { object: 'x9', activities: r.activities, ideas: r.ideas, library: r.library };
  });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  let body = {};
  try {
    body = await request.json();
  } catch (e) {
    return NextResponse.json(errorBody('demo.invalid_json', '无效 JSON'), { status: 400 });
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json(errorBody('demo.invalid_input', '请求必须为对象'), { status: 400 });
  }
  const r = defaultX9Store().addX9Item(session.actor, { kind: body.kind, text: body.text });
  if (!r.ok) {
    if (r.code === 'storage_error') {
      return NextResponse.json(errorBody('demo.storage_error', r.message), { status: 503 });
    }
    return NextResponse.json(errorBody('demo.invalid_input', r.message), { status: 400 });
  }
  return NextResponse.json({ ok: true, item: r.item });
}

export async function DELETE(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  let kind = null;
  let id = null;
  try {
    const url = new URL(request.url);
    kind = url.searchParams.get('kind');
    id = url.searchParams.get('id');
  } catch (e) {
    // 合成 Request 可能无 url：留空走 400（显式入口要求 kind+id 必填）
  }
  if (!kind || !id) {
    return NextResponse.json(errorBody('demo.invalid_input', '显式删除需要 kind 与 id'), { status: 400 });
  }
  const r = defaultX9Store().removeX9Item(session.actor, kind, id);
  if (!r.ok) {
    if (r.code === 'storage_error') {
      return NextResponse.json(errorBody('demo.storage_error', r.message), { status: 503 });
    }
    if (r.code === 'not_found') {
      return NextResponse.json(errorBody('demo.not_found', r.message), { status: 404 });
    }
    return NextResponse.json(errorBody('demo.invalid_input', r.message), { status: 400 });
  }
  return NextResponse.json({ ok: true, removed: r.removed });
}
