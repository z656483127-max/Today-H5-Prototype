import { NextResponse } from 'next/server';
import { briefOf } from '@/server/tomorrow/brief';
import { verifyRequestSession } from '@/server/p5/auth';
import { guardOwner, expectedActor } from '@/server/tomorrow/actor';
import { store } from '@/server/store';
import { applyPrefsToDecision } from '@/server/tomorrow/preferences';
import { defaultFeedbackStore } from '@/server/tomorrow/feedback';
import { shadowFor, topicTextOfTask } from '@/server/tomorrow/feedbackShadow';
import { createSuppressionStore, checkSuppression } from '@/server/tomorrow/suppression';

import { applyFeedbackDecision } from '@/server/tomorrow/feedbackDecision';
import { applyContext, CONTEXTS, CONTEXT_LABEL } from '@/server/tomorrow/contextDecision';
import { applyFeedGuards } from '@/server/tomorrow/riskGuards';
import { createSceneStore } from '@/server/tomorrow/sceneContext';

export const dynamic = 'force-dynamic';

// 批次B+：今日卡片由本人已保存任务成果生成（真实数据 + OWN 规则四态 + 来源/理由/当前状态）。
// 偏好对呈现生效：偏好含「简洁」→ give_now 降级 give_brief。
// 反馈/任务状态生效（OWN 规则版，非 user_state）：muted 不出现；deferred 显示「稍后」并在到期后恢复。
// 泳道F：dismiss 不再让卡片消失——保留为 skip 并回带 feedbackItems（可撤回），与 not_interested 同构；shadow 仍只认 not_interested。
// 情境面板（规则版）：读 #38 场景状态端点落库的 actor 场景（work/commute/home/rest；home 与未设=保持）
//   在现有决策链（muted > feedback > disposition > preference > context > 默认）之后应用，只作用于 give_now；
//   reason 如实标注「情境（规则版）」。非 user_state：不伪造、不推断容量/情境/关系/时机四参数。
// VOCAB-C3：此处 4 态是 L3「呈现 decision」（give_now/give_brief/later/skip），不是 L4 投递状态机（材料 act 9 态，规划未实现），勿与 L1 准入/L2 期望 route 混称。规格：target/VOCAB-判断与呈现状态词汇分层规格-v1.md
export async function GET(request) {
  const v = verifyRequestSession(request.headers.get('x-p5-session') || undefined);
  const g = guardOwner(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden', message: g.error }, { status: g.status });
  const actor = expectedActor();
  const sceneVal = createSceneStore().get(actor).scene;
  const ctx = CONTEXTS.includes(sceneVal) ? sceneVal : null; // home/未设 → 不改变、不标注
  const prefs = store.explicitPrefs.listByOwner(actor);
  const fb = defaultFeedbackStore();
  // K5 请求级读快照：一次 loadState 建内存快照，循环内所有反馈/状态查询走快照（判断链一行不动）。
  const fbS = fb.fresh();
  // #62 屏蔽链第 3 步（拦截）接入口：GET 只读规则表，不写任何状态；过期/撤回由 isRuleActive 即时过滤，
  // 因此撤回/到期后下一次 GET 立刻恢复原决策（无缓存）。规则文件损坏时保持 feed 原行为（不因屏蔽链故障影响主路径）。
  const now = Date.now();
  let suppressionRules = [];
  let suppressionStoreOk = true;
  try {
    suppressionRules = createSuppressionStore().list(actor, { includeRevoked: false }).rules;
  } catch (_) {
    suppressionStoreOk = false;
  }
  let suppressionMatched = 0;
  const tasks = store.tasks.list({ limit: 50 }).filter((t) => t.taskType === 'plan' && t.result && t.result.title);
  const feeds = [];
  for (const t of tasks) {
    const ts = fbS.getTaskState({ taskId: t.id, actor }) || { state: 'pending' };
    if (ts.state === 'muted') continue; // 禁提：feed 不出现（禁忌优先于单卡反馈）
    // 泳道F 可逆性：dismiss 不再隐藏卡片，改为保留为 skip（reason 说明「你之前忽略过」），
    // 与 not_interested 同构；UI 可撤回（DELETE /api/tomorrow/feedback/[id]）恢复原决策。
    const kinds = fbS.feedbackKindsFor({ taskId: t.id, actor });
    const dismissed = kinds.includes('dismiss');
    const notInterested = kinds.includes('not_interested');
    const dis = t.disposition || 'pending';
    let base;
    if (t.status !== 'succeeded') base = 'skip';
    else if (notInterested) base = 'skip';
    else if (dismissed) base = 'skip';
    else if (ts.state === 'deferred') base = 'later';
    else if (dis === 'deferred') base = 'later';
    else if (dis === 'done') base = 'give_brief';
    else base = 'give_now';
    const applied = applyPrefsToDecision(base, prefs);
    const preferenceDecision = applied.decision;
    // Scoped feedback adjusts only give_now; explicit dispositions and preferences retain priority.
    const shadow = shadowFor({ store: fbS, actor, task: t });
    const adjusted = applyFeedbackDecision(preferenceDecision, shadow);
    const decision = adjusted.decision;
    // 呈现理由：dismiss/not_interested 都是可撤回的显式反馈，dismiss 不删卡、只降级为「不给」。
    const decisionReason = dismissed
      ? (notInterested ? '你之前忽略过，也标记了不感兴趣（都可撤回）' : '你之前忽略过（可撤回）')
      : notInterested
        ? '已反馈不感兴趣'
        : decision === 'give_now' ? '已保存且未完成，现在给'
          : decision === 'give_brief' ? '给简洁形态'
            : decision === 'later' ? (ts.state === 'deferred' ? '已标记稍后（到期自动恢复）' : '用户标记稍后')
              : '执行未成功，不给';
    const reasonBefore = 'OWN 规则版：' + decisionReason + (applied.reasonSuffix || '') + (adjusted.policy.applied ? '；根据有效的同主题反馈改为简洁呈现（可撤回）' : '');
    // 情境面板：在现有决策链之后应用（只作用于 give_now），reason 如实标注演示口径。
    const contextual = applyContext({ context: ctx, decision, reason: reasonBefore });
    const finalDecision = contextual.decision;
    const finalReason = ctx
      ? contextual.reason + '（情境（规则版）：' + (CONTEXT_LABEL[ctx] || ctx) + '）'
      : contextual.reason;
    // 屏蔽链（task > theme > global）：插在情境之后、默认呈现之前；命中统一降为 skip 并保留撤回入口。
    // 主题文本与反馈影子同源（result.items[].what，回退 description），同一个主题文本建的 theme 规则命中同主题卡。
    const themeText = topicTextOfTask(t);
    const suppressionHit = suppressionRules.length
      ? checkSuppression(suppressionRules, { taskId: t.id, theme: themeText, topic: themeText }, { now })
      : { blocked: false };
    const suppressed = suppressionHit.blocked === true;
    if (suppressed) suppressionMatched += 1;
    const finalDecisionOut = suppressed ? 'skip' : finalDecision;
    const finalReasonOut = suppressed
      ? finalReason + '；已按屏蔽规则不给（可撤回）'
      : finalReason;
    feeds.push({
      id: t.id,
      brief: briefOf(t),
      decision: finalDecisionOut,
      reason: finalReasonOut,
      source: '原文依据：' + (t.description || ''),
      title: t.name,
      executionStatus: t.status,
      disposition: dis,
      taskState: ts.state,
      deferredUntil: ts.deferredUntil || null,
      feedbackKinds: kinds,
      feedbackItems: fbS.listFeedback({ taskId: t.id, actor }).map((f) => ({ id: f.feedbackId, kind: f.kind })),
      shadow,
      feedbackPolicy: adjusted.policy,
      // 命中屏蔽时带撤回入口（规则详情仅本卡命中的那一条；其他规则不泄露）
      ...(suppressed
        ? {
          suppressed: true,
          suppressionId: suppressionHit.ruleId,
          suppression: {
            ruleId: suppressionHit.ruleId,
            scope: suppressionHit.scope,
            reason: suppressionHit.reason,
            expiresAt: suppressionHit.expiresAt,
            revocable: suppressionHit.revocable,
          },
        }
        : {}),
    });
  }
  // #65 风险设防组后置校验（G1-G4 触发→give_now 降 give_brief + 标注；G6 补齐可回退说明；不改上面决策逻辑）
  const guarded = applyFeedGuards(feeds);
  return NextResponse.json({
    object: 'feed',
    items: guarded.items,
    guards: guarded.summary,
    mode: 'rule',
    modeLabel: '规则演示（模拟生成）',
    // 屏蔽链摘要：只给数量，不泄露规则明细；命中卡自身带 suppressed/suppressionId 供撤回
    suppressions: { active: suppressionRules.length, matched: suppressionMatched, storeOk: suppressionStoreOk },
  });
}
