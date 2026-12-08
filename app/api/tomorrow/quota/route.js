import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { NextResponse } from 'next/server';
import { readForOwner, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { createQuotaStore, quotaPhase, DEFAULT_QUOTA_N } from '@/server/tomorrow/engagementQuota';
import { errorBody } from '@/server/tomorrow/errorEnvelope';
import { businessDayKey } from '@/server/tomorrow/businessDay';

export const dynamic = 'force-dynamic';

// B1b #43 迎合配额端点：GET 查主题计数/phase；POST 记录一次提问 → 返回 phase（第 N 次 must_truth）。
// 计数为 actor × 主题（topicKey 归一）× 当日；阈值 ENGAGEMENT_QUOTA_N（默认 3）。
// 诚实口径：rule 声明「迎合配额（规则版）」，非用户信任度推断。
function quotaNOf(env = process.env) {
  const n = Number(env.ENGAGEMENT_QUOTA_N);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_QUOTA_N;
}
const ruleText = (n) => '迎合配额（规则版）· 同主题第 ' + n + ' 次必须说真话';

export async function GET(request) {
  return readForOwner(request, (actor) => {
    const q = new URL(request.url).searchParams;
    const topic = q.get('topic');
    const n = quotaNOf();
    // B3 批3 契约映射：Muse 模块 7 无 topic 读口 → 三态聚合（正常/接近上限/已用完；不返回计数——红线）。
    if (typeof topic !== 'string' || !topic.trim()) {
      const entries = createQuotaStore().list(actor);
      const today = businessDayKey();
      const counts = (Array.isArray(entries) ? entries : []).filter((e) => e && e.day === today).map((e) => Number(e.count) || 0);
      const maxCount = counts.length ? Math.max(...counts) : 0;
      const state = maxCount >= n ? 'exhausted' : (maxCount === n - 1 ? 'nearing' : 'normal');
      const note = state === 'exhausted'
        ? '只说真话：这回不附和了，直接说真话。'
        : (state === 'nearing'
          ? '多问少附和：快到上限了，先问一句再说。'
          : '正常：该附和就附和，该问就问。');
      return { object: 'quota', topic: null, state, note, rule: ruleText(n) };
    }
    const r = createQuotaStore().get(actor, topic.trim(), { quotaN: n });
    return { object: 'quota', key: r.key, topic: r.topic, timesAsked: r.timesAsked, phase: r.phase, quotaN: r.quotaN, day: r.day, rule: ruleText(n) };
  });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const { body } = parsed;
  const topic = typeof body.topic === 'string' ? body.topic.trim() : '';
  if (!topic) return NextResponse.json(errorBody('demo.invalid_input', 'topic 必填'), { status: 400 });
  const n = quotaNOf();
  const r = createQuotaStore().record(session.actor, topic, { quotaN: n });
  return NextResponse.json(
    { object: 'quota', key: r.key, topic: r.topic, timesAsked: r.timesAsked, phase: r.phase, quotaN: r.quotaN, day: r.day, rule: ruleText(n) },
    { headers: session.headers },
  );
}

// 供测试与后续模块复用：纯 phase 判定
export { quotaPhase };
