import { readForOwner } from '@/server/tomorrow/ownerRead';
import { createProfileStore, buildPersonProfile, DEFAULT_MIN_OBS } from '@/server/tomorrow/personProfile';
import { createSceneStore } from '@/server/tomorrow/sceneContext';

export const dynamic = 'force-dynamic';

// B2 #39 人群四层画像快照端点：GET 四层快照（readForOwner）。
// 状态层=最近信号 tone + 当前 scene 联动（精力/专注无证据 null）；
// 表现层=观察序列弱先验（≥minObs 才有认知需求/节律，否则 null）；
// 结构层（四我卡位）样本不足 null，仅读用户自述；成因层绝不推断，仅存用户自述。
// rule 声明「规则版推断·样本不足为 null 不猜测」。
export async function GET(request) {
  return readForOwner(request, (actor) => {
    const store = createProfileStore();
    const s = store.get(actor);
    const scene = createSceneStore().get(actor).scene;
    const latest = s.observations.length ? s.observations[s.observations.length - 1] : null;
    const minObs = DEFAULT_MIN_OBS;
    const profile = buildPersonProfile({
      signals: latest ? { signals: latest.signals, confidence: 'low' } : null,
      scene,
      observations: s.observations.map((o) => ({ date: o.date, signals: o.signals })),
      selfStatements: s.selfStatements,
      minObs,
    });
    return {
      object: 'profile',
      ...profile,
    };
  });
}
