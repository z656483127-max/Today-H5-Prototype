import { store } from '@/server/store';
import { readForOwner, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { createDefaultPushService, screenEntry } from '@/server/tomorrow/pushService';
import { nowPushEntries } from '@/server/tomorrow/proactiveScheduler';
import { defaultFeedbackStore } from '@/server/tomorrow/feedback';
import { createSuppressionStore } from '@/server/tomorrow/suppression';
import { createSceneStore } from '@/server/tomorrow/sceneContext';
import { topicKey, topicTextOfTask } from '@/server/tomorrow/feedbackShadow';
import { errorBody } from '@/server/tomorrow/errorEnvelope';
import { CONTEXTS } from '@/server/tomorrow/contextDecision';

export const dynamic = 'force-dynamic';

// P1 Web Push 端点：
//   GET    /api/tomorrow/push/vapid → 返回 VAPID 公钥（前端订阅前对齐；未配置 503）
//   POST   {endpoint, keys:{p256dh, auth}} → 订阅（存 JSON 域，ownerWriteSession 限流；响应带 publicKey 备用）
//   DELETE {endpoint}（或 ?endpoint=）→ 退订
//   POST   {action:'send'} → 从 proactiveScheduler 队列取"现在该推"条目 → 拦截（屏蔽链/时机）→ 幂等去重 →
//           VAPID 加密推送（无 VAPID 密钥 → 503 push.unconfigured，fail-closed）。
// 不装依赖、不开定时器（SCHEDULER_ENABLED 保持 0）：发送由本端点手动触发。
const pushService = createDefaultPushService();

export function GET(request) {
  const keys = pushService.vapidKeys();
  if (!keys.ok) return Response.json(errorBody('push.unconfigured', keys.reason), { status: 503 });
  return Response.json({ object: 'push-vapid', publicKey: keys.publicKey, configured: true });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  let body;
  try { body = await request.json(); } catch { body = {}; }
  if (body && typeof body === 'object' && (body.endpoint || (body.action === 'send'))) {
    if (body.endpoint) {
      // 订阅
      const r = pushService.upsertSubscription({ actor: session.actor, subscription: body });
      if (!r.ok) return Response.json(errorBody('demo.invalid_input', r.message), { status: 400 });
      const keys = pushService.vapidKeys();
      return Response.json({
        object: 'push-subscription',
        ok: true,
        created: r.created,
        endpoint: r.subscription.endpoint,
        publicKey: keys.ok ? keys.publicKey : null, // 前端备用对齐（未配置时 null，不阻塞订阅）
      }, { headers: session.headers });
    }
    // 发送（内部触发）
    const vapid = pushService.ensureConfigured();
    if (!vapid.ok) return Response.json(errorBody(vapid.code, vapid.message), { status: 503 });
    const actor = session.actor;
    const sceneVal = createSceneStore().get(actor).scene;
    const scene = CONTEXTS.includes(sceneVal) ? sceneVal : 'work';
    let rules = [];
    try { rules = createSuppressionStore().list(actor, { includeRevoked: false }).rules; } catch (_) { rules = []; }
    const fbS = defaultFeedbackStore().fresh();
    const tasks = store.tasks.list({ limit: 100 }).filter((t) => t && t.taskType === 'plan' && t.result);
    const snapInput = tasks.map((t) => {
      const tsRec = fbS.getTaskState({ taskId: t.id, actor }) || { state: 'pending' };
      return {
        id: t.id,
        state: tsRec.state,
        deferredUntil: tsRec.deferredUntil || null,
        topicKey: topicKey(topicTextOfTask(t)),
      };
    });
    const snap = nowPushEntries({ tasks: snapInput, suppressions: [] });
    const nowMs = Date.now();
    const sent = [];
    const skipped = [];
    let removed = 0;
    for (const entry of snap.entries) {
      const screened = screenEntry({ entry, rules, scene, hour: new Date(nowMs).getHours(), now: nowMs });
      if (screened.hold) {
        skipped.push({ taskId: entry.taskId, hold: true, code: screened.code, reason: screened.reason });
        continue;
      }
      const dedupKey = pushService.dedupKeyOf({ actor, taskId: entry.taskId, nowMs });
      if (pushService.hasSent(dedupKey)) { skipped.push({ taskId: entry.taskId, reason: '幂等去重：本批次已推（dedup）' }); continue; }
      const r = await pushService.deliver({
        actor,
        payload: { title: 'Tomorrow 提醒', body: '有一件事现在该推给你：' + entry.taskId },
        target: '/tomorrow-muse.html?tab=tasks&taskId=' + encodeURIComponent(entry.taskId),
        dedupKey,
        vapid: { subject: 'mailto:admin@example.com', publicKey: vapid.publicKey, privateKey: vapid.privateKey },
      });
      removed += r.removed;
      if (r.reason === 'no_subscriptions') skipped.push({ taskId: entry.taskId, reason: '未订阅（no_subscriptions）' });
      else if (r.sent > 0) sent.push({ taskId: entry.taskId, subscriptions: r.sent });
      else skipped.push({ taskId: entry.taskId, reason: '发送失败或全部订阅失效', failures: r.failures });
    }
    return Response.json({
      object: 'push-send',
      mode: 'rule',
      queue: { entries: snap.entries.length, shielded: snap.suppressed.length },
      sent,
      skipped,
      removedSubscriptions: removed,
      note: '手动触发（SCHEDULER_ENABLED=0，无守护循环）',
    }, { headers: session.headers });
  }
  return Response.json(errorBody('demo.invalid_input', '订阅需 {endpoint,keys}；发送需 {action:"send"}'), { status: 400 });
}

export function DELETE(request) {
  return readForOwner(request, (actor) => {
    const url = new URL(request.url);
    const endpoint = url.searchParams.get('endpoint') || '';
    const r = pushService.removeSubscription({ actor, endpoint });
    if (!r.ok) return Response.json(errorBody('demo.invalid_input', r.message), { status: 400 });
    return { object: 'push-unsubscribe', removed: r.removed };
  });
}
