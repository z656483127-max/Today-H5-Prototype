import { NextResponse } from 'next/server';
import { verifyRequestSession } from '@/server/p5/auth';
import { guardOwner, expectedActor } from '@/server/tomorrow/actor';
import { store } from '@/server/store';
import { applyPrefsToDecision } from '@/server/tomorrow/preferences';

export const dynamic = 'force-dynamic';

// 批次B：今日卡片由本人已保存任务成果生成（真实数据 + OWN 规则四态 + 来源/理由/当前状态）。
// 偏好对呈现生效：偏好含「简洁」→ give_now 降级 give_brief（applyPrefsToDecision）。
export async function GET(request) {
  const v = verifyRequestSession(request.headers.get('x-p5-session') || undefined);
  const g = guardOwner(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden', message: g.error }, { status: g.status });
  const prefs = store.explicitPrefs.listByOwner(expectedActor());
  const tasks = store.tasks.list({ limit: 50 }).filter((t) => t.taskType === 'plan' && t.result && t.result.title);
  const feeds = tasks.map((t) => {
    const dis = t.disposition || 'pending';
    const base = t.status !== 'succeeded' ? 'skip'
      : dis === 'deferred' ? 'later'
      : dis === 'done' ? 'give_brief'
      : 'give_now';
    const applied = applyPrefsToDecision(base, prefs);
    const decision = applied.decision;
    return {
      id: t.id,
      decision,
      reason: 'OWN 规则版：' + (decision === 'give_now' ? '已保存且未完成，现在给' : decision === 'give_brief' ? '给简洁形态' : decision === 'later' ? '用户标记稍后' : '执行未成功，不给') + (applied.reasonSuffix || ''),
      source: '原文依据：' + (t.description || ''),
      title: t.name,
      executionStatus: t.status,
      disposition: dis,
    };
  });
  return NextResponse.json({ object: 'feed', items: feeds, mode: 'rule', modeLabel: '规则演示（模拟生成）' });
}
