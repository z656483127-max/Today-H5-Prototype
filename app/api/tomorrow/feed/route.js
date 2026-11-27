import { NextResponse } from 'next/server';
import { verifyRequestSession } from '@/server/p5/auth';
import { guardOwner } from '@/server/tomorrow/actor';
import { store } from '@/server/store';

export const dynamic = 'force-dynamic';

// 批次B 首段（真实数据）：今日卡片由本人已保存任务成果生成。
// 决策四态为 OWN 规则版（非 user_state 判断）：已执行成功且未完成 → give_now；已完成 → give_brief；
// 稍后 → later；失败/需对账 → skip。每张带理由与原文来源，缺数据为空态。
export async function GET(request) {
  const v = verifyRequestSession(request.headers.get('x-p5-session') || undefined);
  const g = guardOwner(v);
  if (!g.ok) return NextResponse.json({ object: 'error', code: g.status === 401 ? 'demo.unauthorized' : 'demo.forbidden', message: g.error }, { status: g.status });
  const tasks = store.tasks.list({ limit: 50 }).filter((t) => t.taskType === 'plan' && t.result && t.result.title);
  const feeds = tasks.map((t) => {
    const dis = t.disposition || 'pending';
    const decision = t.status !== 'succeeded' ? 'skip'
      : dis === 'deferred' ? 'later'
      : dis === 'done' ? 'give_brief'
      : 'give_now';
    return {
      id: t.id,
      decision,
      reason: 'OWN 规则版：' + (decision === 'give_now' ? '已保存且未完成，现在给' : decision === 'give_brief' ? '事项已完成，给简洁形态' : decision === 'later' ? '用户标记稍后' : '执行未成功，不给'),
      source: '原文依据：' + (t.description || ''),
      title: t.name,
      executionStatus: t.status,
      disposition: dis,
    };
  });
  return NextResponse.json({ object: 'feed', items: feeds, mode: 'rule', modeLabel: '规则演示（模拟生成）' });
}
