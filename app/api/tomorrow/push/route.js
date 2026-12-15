import { judgeSpeakForSend } from '@/server/tomorrow/brakePolicy';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { readForOwner, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { createDefaultPushService, taskNotificationUrl, firstPushPayload, firstPushDedupKey } from '@/server/tomorrow/pushService';
import { readPushCandidates, recheckPushCandidate } from '@/server/tomorrow/pushCandidates';
import { errorBody } from '@/server/tomorrow/errorEnvelope';
import { recordPushBatchOutcomes } from '@/server/tomorrow/application/deliveryRecording';

export const dynamic = 'force-dynamic';

// P1 Web Push 端点：
//   GET    /api/tomorrow/push/vapid → 返回 VAPID 公钥（前端订阅前对齐；未配置 503）
//   POST   {endpoint, keys:{p256dh, auth}} → 订阅（存 JSON 域，ownerWriteSession 限流；响应带 publicKey 备用）
//   DELETE {endpoint}（或 ?endpoint=）→ 退订
//   POST   {action:'send'} → 读取通过通知约束的任务→ 幂等去重 →
//           VAPID 加密推送（无 VAPID 密钥 → 503 push.unconfigured，fail-closed）。
// 不装依赖、不开定时器（SCHEDULER_ENABLED 保持 0）：发送由本端点手动触发。
const pushService = createDefaultPushService();

export function GET(request) {
  if (new URL(request.url).searchParams.get('view') === 'consent') {
    return readForOwner(request, actor => {
      const consent = pushService.getConsent(actor);
      if (!consent.ok) return Response.json({ ok: false, ...errorBody(consent.code, consent.message) }, { status: 503 });
      return { object: 'push-consent', ownerId: actor, ...consent };
    });
  }
  const keys = pushService.vapidKeys();
  if (!keys.ok) return Response.json(errorBody('push.unconfigured', keys.reason), { status: 503 });
  return Response.json({ object: 'push-vapid', publicKey: keys.publicKey, configured: true });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const { body } = parsed;
  if (body.action === 'may_display') {
    const result = pushService.mayDisplay({ actor: session.actor, recipient: body.recipient, endpoint: body.endpoint, category: body.category });
    return Response.json(result, { status: result.ok ? 200 : 503, headers: session.headers });
  }
  if (body.action === 'consent') {
    const result = pushService.setConsent(session.actor, body);
    if (!result.ok) return Response.json({ ok: false, ...errorBody(result.code, result.message) }, {
      status: result.code === 'invalid_input' ? 400 : 503, headers: session.headers,
    });
    return Response.json({ object: 'push-consent', ownerId: session.actor, ...result }, { headers: session.headers });
  }
  // 2026-12-15（R8.7）：引导完成的第一条信息推送钩子（首推，每人只发一次，带钩子文案）。
  if (body.action === 'first') {
    const actor = session.actor;
    const deliveryState = pushService.deliverySnapshot(actor);
    if (!deliveryState.ok) return Response.json({ ok: false, ...errorBody(deliveryState.code, deliveryState.message) }, { status: 503, headers: session.headers });
    if (!deliveryState.consent.enabled || !deliveryState.consent.pushNow) {
      return Response.json({ object: 'push-first', ok: false, sent: 0, reason: 'consent_blocked' }, { headers: session.headers });
    }
    const vapid = pushService.ensureConfigured();
    if (!vapid.ok) return Response.json(errorBody(vapid.code, vapid.message), { status: 503, headers: session.headers });
    const nowMs = Date.now();
    const r = await pushService.deliver({
      actor,
      payload: firstPushPayload({ name: body.name, focus: body.focus, identity: body.identity }),
      target: '/tomorrow.html?from=first-push',
      dedupKey: firstPushDedupKey(actor),
      vapid: { subject: 'mailto:admin@example.com', publicKey: vapid.publicKey, privateKey: vapid.privateKey },
      category: 'pushNow',
      nowMs,
    });
    if (!r.ok) return Response.json({ ok: false, ...errorBody(r.code || 'push.first_failed', r.message || '首推没发出去') }, { status: 503, headers: session.headers });
    return Response.json({ object: 'push-first', ok: true, sent: r.sent || 0, reason: r.reason || null, removedSubscriptions: r.removed || 0 }, { headers: session.headers });
  }
  if (body.endpoint || body.action === 'send') {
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
    const actor = session.actor;
    const deliveryState = pushService.deliverySnapshot(actor);
    if (!deliveryState.ok) return Response.json({ ok: false, ...errorBody(deliveryState.code, deliveryState.message) }, { status: 503, headers: session.headers });
    if (!deliveryState.consent.enabled || !deliveryState.consent.pushNow) {
      return Response.json({ object: 'push-send', mode: 'rule', queue: { entries: 0, shielded: 0 },
        sent: [], skipped: [{ reason: 'consent_blocked' }], removedSubscriptions: 0 }, { headers: session.headers });
    }
    const vapid = pushService.ensureConfigured();
    if (!vapid.ok) return Response.json(errorBody(vapid.code, vapid.message), { status: 503 });
    const nowMs = Date.now();
    const candidates = readPushCandidates({ actor, now: nowMs, pushService, deliveryState });
    if (!candidates.ok) {
      return Response.json({ ok: false, ...errorBody(candidates.code, candidates.message) }, { status: 503, headers: session.headers });
    }
    const sent = [];
  const speak = { total: 0, allowed: 0, blocked: 0, baseline: 0, failClosed: 0, stats: null };
    const duplicateReason = '幂等去重：本批次已推（dedup）';
    const skipped = [...candidates.held, ...candidates.deduped.map(taskId => ({ taskId, reason: duplicateReason }))];
    let removed = 0;
    for (const entry of candidates.entries) {
      {
        // P1 同轮统一时钟：复验/判定一律用本轮 nowMs，不混读墙钟 Date.now()。
        const current = recheckPushCandidate({ actor, taskId: entry.taskId, now: nowMs });
        if (!current.ok) return Response.json({ ok: false, ...errorBody(current.code, current.message), sent, skipped, removedSubscriptions: removed }, { status: 503, headers: session.headers });
        if (current.hold) { skipped.push({ taskId: entry.taskId, hold: true, code: current.code, reason: current.reason, brakeRuleId:current.brakeRuleId, negotiable:current.negotiable, feedbackAction:current.feedbackAction }); continue; }
      }
      const dedupKey = pushService.dedupKeyOf({ actor, taskId: entry.taskId, nowMs });
      if (deliveryState.sentKeys.has(dedupKey)) { skipped.push({ taskId: entry.taskId, reason: duplicateReason }); continue; }
    const judged = await judgeSpeakForSend({ actor, taskId: entry.taskId, now: nowMs });
    if (!judged.ok) return Response.json({ ok: false, ...errorBody(judged.code, judged.message), sent, skipped, removedSubscriptions: removed }, { status: 503, headers: session.headers });
    speak.total += 1;
    if (judged.stats) speak.stats = judged.stats;
    if (judged.allowed) speak.allowed += 1;
    else speak.blocked += 1;
    if (judged.failClosed) speak.failClosed += 1;
    if (judged.baseline) speak.baseline += 1;
    if (!judged.allowed) {
      skipped.push({ taskId: entry.taskId, reason: judged.reason, hold: false, speak: false, judged: true,
        ...(judged.failClosed ? { failClosed: true, code: judged.code } : { basis: judged.decision.basis, judgeReason: judged.decision.reason }) });
      continue;
    }
    const speakResult = judged.baseline
      ? { speak: true, judged: false, baseline: true, reason: judged.reason }
      : { speak: true, basis: judged.decision.basis, judged: true };
      const r = await pushService.deliver({
        actor,
        payload: { title: 'Tomorrow 提醒', body: '有一件事现在该推给你：' + entry.taskId },
        target: taskNotificationUrl(entry.taskId),
        dedupKey,
        vapid: { subject: 'mailto:admin@example.com', publicKey: vapid.publicKey, privateKey: vapid.privateKey },
        nowMs,
      });
      if (!r.ok) return Response.json({ ok: false, ...errorBody(r.code, r.message), sent, skipped, removedSubscriptions: removed }, { status: 503, headers: session.headers });
      removed += r.removed;
      if (r.reason === 'dedup') skipped.push({ taskId: entry.taskId, reason: duplicateReason });
      else if (r.reason === 'no_subscriptions') skipped.push({ taskId: entry.taskId, reason: '未订阅（no_subscriptions）' });
      else if (r.sent > 0) sent.push({ taskId: entry.taskId, subscriptions: r.sent, speak: speakResult });
      else if (r.reason) skipped.push({ taskId: entry.taskId, reason: r.reason });
      else skipped.push({ taskId: entry.taskId, reason: '发送失败或全部订阅失效', failures: r.failures });
    }
    // G3 ②③：手动推送路径同样落九态/延迟账（开关默认关；账本失败不改变响应）。
    try { recordPushBatchOutcomes({ actor, env: process.env, now: nowMs, sent, skipped, source: 'push_send' }); } catch { /* 忽略账本失败 */ }
    return Response.json({
      object: 'push-send',
      mode: 'rule',
      speak,
      queue: { entries: candidates.entries.length, shielded: candidates.held.length },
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
