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
    try { store.touchVisit?.({ ownerId: actor }); } catch {} // 打开今天页 = 活跃信号（定时预生成只照顾近 3 天打开过的人）
    // A5/G8：显式 timeZone 参数（与 /api/tomorrow/brief、/briefs 同口径）→ 按该时区的业务日取当日 TCK 卡包；
    // 不传时保持原行为（businessDayKey，默认 Asia/Shanghai）。卡片按 (owner, dayKey) 存储，不跨日借卡。
    let day;
    const tz = new URL(request.url).searchParams.get('timeZone');
    if (tz) {
      try {
        const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
        day = fmt.format(new Date());
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('bad day');
      } catch (_) {
        return NextResponse.json({ object: 'error', code: 'demo.invalid_time_zone', message: '无效时区' }, { status: 400, headers: { 'Cache-Control': 'private, no-store' } });
      }
    }
    const result = store.list({ ownerId: actor, ...(day ? { day } : {}) });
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
