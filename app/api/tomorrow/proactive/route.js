import { readForOwner } from '@/server/tomorrow/ownerRead';
import { store } from '@/server/store';
import { defaultFeedbackStore } from '@/server/tomorrow/feedback';
import { topicKey, topicTextOfTask } from '@/server/tomorrow/feedbackShadow';
import { createQuotaStore } from '@/server/tomorrow/engagementQuota';
import { buildProactiveSnapshot } from '@/server/tomorrow/proactiveScheduler';

export const dynamic = 'force-dynamic';

// B1b #52 主动调度端点：GET 待调度队列快照（读时快照，不实现守护循环）。
// 提问队列 = 迎合配额当日主题计数；推送队列 = 呈现状态 pending 的任务（deferred 未到期不入、muted 不入）；
// 抑制表联动：suppressions 来自屏蔽链拦截输出（本批屏蔽链未落库，传空数组并在响应 rule 中声明，
// 接口已预留——整合批接屏蔽链后把拦截 topicKey 集合传入即可）。
export async function GET(request) {
  return readForOwner(request, (actor) => {
    const fb = defaultFeedbackStore();
    const tasks = store.tasks.list({ limit: 200 })
      .filter((t) => t && t.taskType === 'plan' && t.result)
      .map((t) => {
        const ts = fb.getTaskState({ taskId: t.id, actor }) || { state: 'pending' };
        return { id: t.id, topicKey: topicKey(topicTextOfTask(t)), state: ts.state, deferredUntil: ts.deferredUntil || null };
      });
    const quotaCounts = createQuotaStore().list(actor);
    // 屏蔽链拦截输出未落库（#62 未实现），联动接口预留：
    const suppressions = [];
    return buildProactiveSnapshot({ tasks, quotaCounts, suppressions });
  });
}
