import { ownerSession } from '@/server/tomorrow/ownerRead';
// 调度内核（AGENT-ROLES §6.3）：打开页面即调模型的洞察是 content.insight 作业（即时车道：预算闸/超时/审计；不过闸或超时 → 照旧回落规则）
import { runJob } from '@/server/tomorrow/kernel/scheduler';
import { createProfileStore, fourSelfOf, selfProfile } from '@/server/tomorrow/application/fourSelf';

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
      const mp = await runJob('content.insight', { actor: session.actor, trigger: 'four-self', timeoutMs: 90e3 }, () => selfProfile({ memories: [], text: memText }));
      if (mp && mp.ok) {
        modelMode = mp.mode;
        modelNote = mp.note;
        if (mp.selves && mp.selves.length) modelSelves = mp.selves;
        if (mp.llmImplemented) r.llmImplemented = true; // 如实标注（模型路径已尝试）
      }
    }
    const museSelves = modelSelves.length ? modelSelves : baseSelves;
    return Response.json({ ...r, muse: { selves: museSelves }, modelSelves, modelMode, modelNote }, { headers: session.headers });
  } catch (_) {
    return Response.json({ object: 'error', code: 'store.unavailable', message: '数据读取失败，请重试' }, { status: 503, headers: session.headers });
  }
}
