import { NextResponse } from 'next/server';
import { verifyRequestSession } from '@/server/p5/auth';
import { guardOwner, expectedActor } from '@/server/tomorrow/actor';
import { store } from '@/server/store';
import { defaultFeedbackStore } from '@/server/tomorrow/feedback';
import { createSuppressionStore } from '@/server/tomorrow/suppression';
import { applyFeedGuards } from '@/server/tomorrow/riskGuards';
import { createSceneStore } from '@/server/tomorrow/sceneContext';
import { buildDecideContext, decideFeed, parseStateHeader } from '@/server/tomorrow/judge/decide';
import { createCalendarStore } from '@/server/tomorrow/calendarStore';

export const dynamic = 'force-dynamic';

// 今日卡片：本人已保存的计划任务 → 判断单一入口 decide（judge4 v1 四参数 + 显式信号优先链，见 server/tomorrow/judge/decide.js）。
// 主 feed 只放「给出的」（keep/reform）；延后/不给带 judgment.group，前端放进「今天没说的」（可唤醒/撤回）。
// 情境 4 档（work/commute/home/rest，C3 方案 A：sceneContext.SCENES 为唯一真源；home=保持）。
// 读口零写入（GET 不写盘）：反馈快照 / 屏蔽规则 / 场景 / 唤醒表各读一次（K5 4N→1 不回归）。
// 兼容：保留旧字段 decision/reason/brief/feedbackItems；新增 judgment{engine,version,verdict,form,code,group,reasons,steps,params,tags}。
// 偏好「简洁」仍生效（applyPrefsToDecision 同口径：keep→reform）；屏蔽链拦截位置不变（最后、可撤回）。
export async function GET(request) {
  const v = verifyRequestSession(request.headers.get('x-p5-session') || undefined);
  const g = guardOwner(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden', message: g.error }, { status: g.status });
  const actor = expectedActor();
  let suppressionRules = [];
  let suppressionStoreOk = true;
  try { suppressionRules = createSuppressionStore().list(actor, { includeRevoked: false }).rules; } catch (_) { suppressionStoreOk = false; }
  let scene = null;
  try { scene = createSceneStore().get(actor).scene; } catch (_) { scene = null; }
  // ---- 判断调用段（≤15 行）：取数 → 单一入口 decide ----
  const all = store.tasks.list({ limit: 50 });
  const tasks = all.filter((t) => t.taskType === 'plan' && t.result && t.result.title);
  const ctx = buildDecideContext({
    actor, tasks: all, prefs: store.explicitPrefs.listByOwner(actor), fbSnapshot: defaultFeedbackStore().fresh(),
    suppressionRules, scene, header: parseStateHeader(request.headers.get('x-tomorrow-state')), calendarEntries: createCalendarStore().list({ actor }),
  });
  const judged = decideFeed(tasks, ctx);
  // ---- /判断调用段 ----
  const guarded = applyFeedGuards(judged.items);
  return NextResponse.json({
    object: 'feed',
    items: guarded.items,
    guards: guarded.summary,
    judgment: { ...judged.state, counts: judged.counts, silent: judged.silent },
    mode: 'rule',
    modeLabel: '规则版判断（judge4 v1 · 标签为规则拟合）',
    suppressions: { active: suppressionRules.length, matched: judged.items.filter((x) => x.suppressed).length, storeOk: suppressionStoreOk },
  });
}
