// POST /api/tomorrow/tck/feedback —— 今日卡反馈（管理刀 → 回喂判断刀）。
// 体：{ hash, action: 'dismiss'（不想看）| 'done'（已处理）| 'useful'（有用）| 'restore'（找回已隐藏）| 'opened'（点按钮去聊天，隐式正反馈）
//        | 'pin'（每天给我看这个）| 'unpin'（体带 pinId） }。
// dismiss/done：今天页隐藏该卡；近 14 天内 AI 选题回避这件事（素材硬闸 + prompt 提示；任务素材的「不想看」改由任务显著度冷却）。
// 卡片是关于某件任务的（meta.taskId）：「已处理」= 把那件任务标完成（任务页/对话/推送同口径，cc 2026-12-06——此前卡上说
// 已处理、任务页还挂着、到点照推）；找回一张「已处理」的卡 = 把任务恢复到待处置。同步失败不影响卡片反馈本身。
// 开关 TCK_CARD 关 = 404 零读；本人卡片才可反馈（他人 403、不存在 404）。
import { NextResponse } from 'next/server';
import { tckEnabled, defaultTckBundleStore } from '@/server/tck/feature.mjs';
import { ownerSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { syncCardTask } from '@/server/tomorrow/application/cardTaskSync';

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
  const { hash, action, pinId } = parsed.body;
  const store = () => (deps.store ?? defaultTckBundleStore)();
  if (action === 'unpin' || action === 'pin') {
    let r;
    try {
      if (action === 'unpin') r = typeof pinId === 'string' && pinId ? store().unpin({ ownerId: session.actor, id: pinId }) : { ok: false, status: 404, code: 'tck.not_found' };
      else r = typeof hash === 'string' && /^[A-Za-z0-9_-]{64}$/.test(hash) ? store().pin({ ownerId: session.actor, hash }) : { ok: false, status: 404, code: 'tck.not_found' };
    } catch { r = { ok: false, status: 503, code: 'tck.store_error' }; }
    if (!r.ok) return NextResponse.json({ object: 'error', code: r.code, message: r.message }, { status: r.status ?? 503, headers: session.headers });
    return NextResponse.json({ object: 'tckPins', action, items: r.pins.map(({ id, title }) => ({ id, title })) }, { status: 200, headers: session.headers });
  }
  if (typeof hash !== 'string' || !/^[A-Za-z0-9_-]{64}$/.test(hash)) {
    return NextResponse.json({ object: 'error', code: 'tck.not_found' }, { status: 404, headers: session.headers });
  }
  let r;
  try { r = store().feedback({ hash, ownerId: session.actor, action }); }
  catch { r = { ok: false, status: 503, code: 'tck.store_error' }; }
  if (!r.ok) return NextResponse.json({ object: 'error', code: r.code, message: r.message }, { status: r.status ?? 503, headers: session.headers });
  const taskSync = await syncCardTask(session.actor, r, deps.changeTaskDisposition);
  return NextResponse.json({ object: 'tckFeedback', hash, action: r.action, at: r.at, ...(taskSync.length ? { taskSync } : {}) }, { status: 200, headers: session.headers });
}

