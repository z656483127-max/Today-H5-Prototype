// GET /api/tomorrow/tck/today —— 今天页 TCK 卡列表（任务卡⑨）。
// 开关 TCK_CARD 关 = 404 零读（不碰会话/认证/存储）；开 = owner 会话 + 当日生成清单（读）。
import { NextResponse } from 'next/server';
import { tckEnabled, defaultTckBundleStore } from '@/server/tck/feature.mjs';
import { readForOwner } from '@/server/tomorrow/ownerRead';
import { slotOf, settleTodayCards } from '@/server/tomorrow/application/tckCards';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(request) {
  return tckToday(request);
}

export function tckToday(request, deps = {}) {
  const enabled = deps.tckEnabled ?? tckEnabled;
  if (!enabled()) {
    return NextResponse.json({ object: 'error', code: 'tck.disabled' }, { status: 404, headers: { 'Cache-Control': 'private, no-store' } });
  }
  const read = deps.readForOwner ?? readForOwner;
  return read(request, (actor) => {
    const store = (deps.store ?? defaultTckBundleStore)();
    // ?view=runs：本人最近生成运行留痕（选题依据、各卡成败、信息源情况），供内测排查
    if (new URL(request.url).searchParams.get('view') === 'runs') {
      const runs = store.runs({ ownerId: actor });
      return runs.ok ? { object: 'tckRuns', items: runs.items } : NextResponse.json({ object: 'error', code: runs.code ?? 'tck.store_error' }, { status: runs.status ?? 503 });
    }
    // ?view=history：往期简报（最近几批，不含今天正在显示的那批）
    if (new URL(request.url).searchParams.get('view') === 'history') {
      const h = typeof store.history === 'function' ? store.history({ ownerId: actor, limit: 6 }) : { ok: true, dayKey: null, items: [] };
      return h.ok ? { object: 'tckHistory', dayKey: h.dayKey, items: h.items } : NextResponse.json({ object: 'error', code: h.code ?? 'tck.store_error' }, { status: h.status ?? 503 });
    }
    try { store.touchVisit?.({ ownerId: actor }); } catch {} // 打开今天页 = 活跃信号（定时预生成只照顾近 3 天打开过的人）
    const result = store.list({ ownerId: actor });
    if (!result.ok) {
      return NextResponse.json({ object: 'error', code: result.code ?? 'tck.store_error' }, { status: result.status ?? 503 });
    }
    // 增量字段（旧前端忽略即可）：hidden 今天已隐藏可找回；updatedAt/slot 本批时间与早晚批；
    // currentSlot 现在该是哪一批（slot≠currentSlot → 前端可触发晚间那批）；paused 简报暂停；pins 常驻主题。
    let paused = false, pins = [];
    try { const e = store.engagement?.({ ownerId: actor }); paused = !!(e?.ok && e.paused); } catch {}
    try { const p = store.pins?.({ ownerId: actor }); pins = p?.ok ? p.items.map(({ id, title }) => ({ id, title })) : []; } catch {}
    // 任务已办完的卡移到 resolved（任务页/聊天里办完了，早上的卡别再挂着催）
    const settled = (deps.settleTodayCards ?? settleTodayCards)(actor, result.items);
    return { object: 'tckCards', dayKey: result.dayKey, items: settled.items, resolved: settled.resolved, hidden: result.hidden ?? [], updatedAt: result.updatedAt ?? null,
      slot: result.slot ?? null, currentSlot: (deps.slotOf ?? slotOf)(), paused, pins };
  });
}
