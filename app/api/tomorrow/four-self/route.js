import { ownerSession } from '@/server/tomorrow/ownerRead';
import { createProfileStore } from '@/server/tomorrow/personProfile';
import { fourSelfOf, selfProfile } from '@/server/tomorrow/fourSelf';

export const dynamic = 'force-dynamic';

// B3 #40 四我卡位端点：GET 快照。
// 模型路径（env.FOUR_SELF_MODEL==='1'）优先：从画像观察拼文本 → selfProfile 模型推断（inferred，不覆盖自述）；
// 模型失败 → selfProfile 内部显式回落（mode:'rule-fallback'，空 selves 不猜测=红线4）。
// 模型未启用 → 走现有 fourSelfOf（自述 L1 优先 + 规则基线弱先验）。
export async function GET(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  try {
    const s = createProfileStore().get(session.actor);
    const memText = ((s && s.observations) || [])
      .map((o) => (o && Array.isArray(o.signals) ? o.signals.join(' ') : ''))
      .filter(Boolean).join(' ').slice(0, 4000);
    const mp = await selfProfile({ memories: [], text: memText });
    if (mp && mp.ok && mp.selves && mp.selves.length) {
      return Response.json({
        object: 'four-self',
        llmImplemented: mp.llmImplemented,
        mode: mp.mode,
        rule: mp.rule,
        note: mp.note,
        selves: mp.selves,
      }, { headers: session.headers });
    }
    // 模型未启用/无卡位 → 现有自述 + 规则基线
    const r = fourSelfOf({
      observations: ((s && s.observations) || []).map((o) => ({ date: o.date, signals: o.signals })),
      selfStatedFourSelf: (s.selfStatements && s.selfStatements.fourSelf) || null,
    });
    const f = r.fourSelf;
    const selves = f && f.value
      ? [{ key: 'fourSelf', name: f.value, scenes: f.basis ? [f.basis] : [], active: true, note: f.confidence === 'self-stated' ? '你自述的卡位' : '规则基线弱先验' }]
      : [];
    return Response.json({
      object: 'four-self',
      llmImplemented: mp ? mp.llmImplemented : false,
      mode: mp ? mp.mode : 'rule',
      rule: mp && mp.mode === 'rule-fallback' ? mp.rule : (r.rule || '规则基线'),
      note: mp && mp.mode === 'rule-fallback' ? mp.note : (f ? (f.confidence === 'self-stated' ? '你自述的卡位（自述优先于一切推断）' : '规则基线弱先验（样本不足不猜测）') : '还没有卡位：从你的对话和安排里慢慢攒，样本不足不猜（红线4）'),
      selves,
    }, { headers: session.headers });
  } catch (_) {
    return Response.json({ object: 'error', code: 'store.unavailable', message: '数据读取失败，请重试' }, { status: 503, headers: session.headers });
  }
}
