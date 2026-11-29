import { readForOwner } from '@/server/tomorrow/ownerRead';
import { createProfileStore } from '@/server/tomorrow/personProfile';
import { fourSelfOf } from '@/server/tomorrow/fourSelf';

export const dynamic = 'force-dynamic';

// B3 #40 四我卡位端点：GET 快照（readForOwner）。
// 自述（L1）优先；否则规则基线（minObs≥5 且单一模式 ≥60% 才产 low 候选；样本不足 null=红线4）；
// 真实推断未接入（llmImplemented:false），绝不静默 mock。
export async function GET(request) {
  return readForOwner(request, (actor) => {
    const s = createProfileStore().get(actor);
    return fourSelfOf({
      observations: s.observations.map((o) => ({ date: o.date, signals: o.signals })),
      selfStatedFourSelf: (s.selfStatements && s.selfStatements.fourSelf) || null,
    });
  });
}
