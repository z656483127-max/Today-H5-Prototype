import { NextResponse } from 'next/server';
import { readForOwner, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { createProfileStore } from '@/server/tomorrow/personProfile';
import { createSceneStore } from '@/server/tomorrow/sceneContext';
import { atlasSnapshot, recordSelfStatement, updateFromObservation } from '@/server/tomorrow/personAtlas';
import { errorBody } from '@/server/tomorrow/errorEnvelope';

export const dynamic = 'force-dynamic';

// B2.5 #61 人群图谱端点：GET 四层快照（readForOwner）+ 观察计数 + 规则版标注；
// POST 自述写入（ownerWriteSession，仅 L0 成因 / L1 四我卡位——绝不从信号推断这两层）。
export async function GET(request) {
  return readForOwner(request, (actor) => {
    const profileStore = createProfileStore();
    const sceneStore = createSceneStore();
    return atlasSnapshot({ profileStore, sceneStore, actor });
  });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  let body = {};
  try { body = await request.json(); } catch { return NextResponse.json(errorBody('demo.invalid_json', '无效 JSON'), { status: 400 }); }
  const profileStore = createProfileStore();
  // 观察通道（可选：L2 弱先验累计；minObs 门槛在快照层生效，未达不落值）
  if (body && body.observation && typeof body.observation.text === 'string') {
    const { extractSignals } = await import('@/server/tomorrow/signalExtract');
    const r = extractSignals({ text: body.observation.text });
    const out = updateFromObservation(profileStore, session.actor, { signals: r.signals });
    return NextResponse.json({ object: 'atlasUpdate', kind: 'observation', observations: out.observations, rule: '人群图谱（规则版）· 各层无证据为 null 不猜测' }, { headers: session.headers });
  }
  const r = recordSelfStatement(profileStore, session.actor, body);
  if (!r.ok) return NextResponse.json(errorBody('demo.invalid_input', r.error), { status: 400 });
  return NextResponse.json(
    { object: 'atlasUpdate', kind: 'selfStatement', layer: body && body.layer, selfStatements: r.selfStatements, rule: '人群图谱（规则版）· 各层无证据为 null 不猜测' },
    { headers: session.headers },
  );
}
