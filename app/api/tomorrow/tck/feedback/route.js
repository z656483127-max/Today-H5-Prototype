// POST /api/tomorrow/tck/feedback —— 今日卡反馈（管理刀 → 回喂判断刀）。
// 体：{ hash, action: 'dismiss'（不想看）| 'done'（已处理）| 'useful'（有用） }。
// dismiss/done：今天页隐藏该卡；近 14 天内 AI 选题回避这件事（素材硬闸 + prompt 提示）。
// 开关 TCK_CARD 关 = 404 零读；本人卡片才可反馈（他人 403、不存在 404）。
import { NextResponse } from 'next/server';
import { tckEnabled, defaultTckBundleStore } from '@/server/tck/feature.mjs';
import { ownerSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function POST(request) {
  return tckFeedback(request);
}

export async function tckFeedback(request, deps = {}) {
  const enabled = deps.tckEnabled ?? tckEnabled;
  if (!enabled()) return NextResponse.json({ object: 'error', code: 'tck.disabled' }, { status: 404, headers: { 'Cache-Control': 'private, no-store' } });
  const session = (deps.ownerSession ?? ownerSession)(request);
  if (!session.ok) return session.response;
  const parsed = await (deps.parseJsonObject ?? parseJsonObject)(request);
  if (!parsed.ok) return NextResponse.json(parsed.error, { status: parsed.status, headers: session.headers });
  const { hash, action } = parsed.body;
  if (typeof hash !== 'string' || !/^[A-Za-z0-9_-]{64}$/.test(hash)) {
    return NextResponse.json({ object: 'error', code: 'tck.not_found' }, { status: 404, headers: session.headers });
  }
  let r;
  try { r = (deps.store ?? defaultTckBundleStore)().feedback({ hash, ownerId: session.actor, action }); }
  catch { r = { ok: false, status: 503, code: 'tck.store_error' }; }
  if (!r.ok) return NextResponse.json({ object: 'error', code: r.code, message: r.message }, { status: r.status ?? 503, headers: session.headers });
  return NextResponse.json({ object: 'tckFeedback', hash, action: r.action, at: r.at }, { status: 200, headers: session.headers });
}
