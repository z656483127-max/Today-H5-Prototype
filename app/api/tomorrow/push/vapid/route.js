import { createDefaultPushService } from '@/server/tomorrow/pushService';
import { errorBody } from '@/server/tomorrow/errorEnvelope';

export const dynamic = 'force-dynamic';

// P1 补充：VAPID 公钥下发薄壳（前端订阅前调用；与 GET /api/tomorrow/push 同源，未配置 503 fail-closed）。
const pushService = createDefaultPushService();

export function GET() {
  const keys = pushService.vapidKeys();
  if (!keys.ok) return Response.json(errorBody('push.unconfigured', keys.reason), { status: 503 });
  return Response.json({ object: 'push-vapid', publicKey: keys.publicKey, configured: true });
}
