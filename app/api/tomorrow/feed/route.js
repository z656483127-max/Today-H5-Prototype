import { NextResponse } from 'next/server';
import { briefOf } from '@/server/tomorrow/brief';
import { verifyRequestSession } from '@/server/p5/auth';
import { guardOwner, expectedActor } from '@/server/tomorrow/actor';
import { store } from '@/server/store';
import { applyPrefsToDecision } from '@/server/tomorrow/preferences';
import { defaultFeedbackStore } from '@/server/tomorrow/feedback';
import { shadowFor, topicKey, topicTextOfTask } from '@/server/tomorrow/feedbackShadow';

import { applyFeedbackDecision } from '@/server/tomorrow/feedbackDecision';

export const dynamic = 'force-dynamic';

// 批次B+：今日卡片由本人已保存任务成果生成（真实数据 + OWN 规则四态 + 来源/理由/当前状态）。
// 偏好对呈现生效：偏好含「简洁」→ give_now 降级 give_brief。
// 反馈/任务状态生效（OWN 规则版，非 user_state）：muted 不出现；deferred 显示「稍后」并在到期后恢复。
// VOCAB-C3：此处 4 态是 L3「呈现 decision」（give_now/give_brief/later/skip），不是 L4 投递状态机（材料 act 9 态，规划未实现），勿与 L1 准入/L2 期望 route 混称。规格：target/VOCAB-判断与呈现状态词汇分层规格-v1.md
export async function GET(request) {
  const v = verifyRequestSession(request.headers.get('x-p5-session') || undefined);
  const g = guardOwner(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden', message: g.error }, { status: g.status });
  const actor = expectedActor();
  const prefs = store.explicitPrefs.listByOwner(actor);
  const fb = defaultFeedbackStore();
  const tasks = store.tasks.list({ limit: 50 }).filter((t) => t.taskType === 'plan' && t.result && t.result.title);
  const feeds = [];
  for (const t of tasks) {
    const ts = fb.getTaskState({ taskId: t.id, actor }) || { state: 'pending' };
    if (ts.state === 'muted') continue; // 禁提：feed 不出现
    // 自审修复：显式反馈真正作用于呈现——dismiss 隐藏该卡片，not_interested 降级为「不给」；撤回后恢复。
    const kinds = fb.feedbackKindsFor({ taskId: t.id, actor });
    if (kinds.includes('dismiss')) continue;
    const notInterested = kinds.includes('not_interested');
    const dis = t.disposition || 'pending';
    let base;
    if (t.status !== 'succeeded') base = 'skip';
    else if (notInterested) base = 'skip';
    else if (ts.state === 'deferred') base = 'later';
    else if (dis === 'deferred') base = 'later';
    else if (dis === 'done') base = 'give_brief';
    else base = 'give_now';
    const applied = applyPrefsToDecision(base, prefs);
    const preferenceDecision = applied.decision;
    // Scoped feedback adjusts only give_now; explicit dispositions and preferences retain priority.
    const shadow = shadowFor({ store: fb, actor, task: t });
    const adjusted = applyFeedbackDecision(preferenceDecision, shadow);
    const decision = adjusted.decision;
    feeds.push({
      id: t.id,
      brief: briefOf(t),
      decision,
      reason: 'OWN 规则版：' + (notInterested ? '已反馈不感兴趣' : decision === 'give_now' ? '已保存且未完成，现在给' : decision === 'give_brief' ? '给简洁形态' : decision === 'later' ? (ts.state === 'deferred' ? '已标记稍后（到期自动恢复）' : '用户标记稍后') : '执行未成功，不给') + (applied.reasonSuffix || '') + (adjusted.policy.applied ? '；根据有效的同主题反馈改为简洁呈现（可撤回）' : ''),
      source: '原文依据：' + (t.description || ''),
      title: t.name,
      executionStatus: t.status,
      disposition: dis,
      taskState: ts.state,
      deferredUntil: ts.deferredUntil || null,
      feedbackKinds: kinds,
      feedbackItems: fb.listFeedback({ taskId: t.id, actor }).map((f) => ({ id: f.feedbackId, kind: f.kind })),
      shadow,
      feedbackPolicy: adjusted.policy,
      shadowTopic: topicKey(topicTextOfTask(t)),
    });
  }
  return NextResponse.json({ object: 'feed', items: feeds, mode: 'rule', modeLabel: '规则演示（模拟生成）' });
}
