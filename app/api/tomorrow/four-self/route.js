import { ownerSession } from '@/server/tomorrow/ownerRead';
import { createProfileStore } from '@/server/tomorrow/personProfile';
import { fourSelfOf, selfProfile } from '@/server/tomorrow/fourSelf';

export const dynamic = 'force-dynamic';

// B3 #40 四我卡位端点：GET 快照。
// 契约不变（object:'fourSelf' + fourSelf + rule + muse.selves）。
// 自述（L1）优先；自述存在时不走模型。FOUR_SELF_MODEL==='1' 且无自述 → selfProfile 模型推断
// （inferred，失败显式回落 rule-fallback 并如实标注 llmImplemented:true）；模型未启用 → 规则基线（不猜测=红线4）。
export async function GET(request) {
  const session = ownerSession(request);
  if (!session.ok) return session.response;
  try {
    const s = createProfileStore().get(session.actor);
    const r = fourSelfOf({
      observations: ((s && s.observations) || []).map((o) => ({ date: o.date, signals: o.signals })),
      selfStatedFourSelf: (s.selfStatements && s.selfStatements.fourSelf) || null,
    });
    const f = r.fourSelf;
    const baseSelves = f && f.value
      ? [{ key: 'fourSelf', name: f.value, scenes: f.basis ? [f.basis] : [], active: true, note: f.confidence === 'self-stated' ? '你自述的卡位' : '规则基线弱先验' }]
      : [];
    // 模型路径：开了开关且没有自述卡位才推断（自述 L1 优先于一切推断）
    let modelSelves = [];
    let modelMode = 'rule';
    let modelNote = null;
    if (process.env.FOUR_SELF_MODEL === '1' && !(f && f.value)) {
      const memText = ((s && s.observations) || [])
        .map((o) => (o && Array.isArray(o.signals) ? o.signals.join(' ') : ''))
        .filter(Boolean).join(' ').slice(0, 4000);
      const mp = await selfProfile({ memories: [], text: memText });
      if (mp && mp.ok) {
        modelMode = mp.mode;
        modelNote = mp.note;
        if (mp.selves && mp.selves.length) modelSelves = mp.selves;
        if (mp.llmImplemented) r.llmImplemented = true; // 如实标注（模型路径已尝试）
      }
    }
    const museSelves = modelSelves.length ? modelSelves : baseSelves;
    return { ...r, muse: { selves: museSelves }, modelSelves, modelMode, modelNote };
  } catch (_) {
    return new Response(JSON.stringify({ object: 'error', code: 'store.unavailable', message: '数据读取失败，请重试' }), { status: 503, headers: { 'Content-Type': 'application/json', ...(session.headers || {}) } });
  }
}
