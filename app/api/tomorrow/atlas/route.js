import { NextResponse } from 'next/server';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { readForOwner, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { createProfileStore } from '@/server/tomorrow/personProfile';
import { createSceneStore } from '@/server/tomorrow/sceneContext';
import { atlasSnapshot, recordSelfStatement, updateFromObservation } from '@/server/tomorrow/personAtlas';
import { errorBody } from '@/server/tomorrow/errorEnvelope';

export const dynamic = 'force-dynamic';

// B2.5 #61 人群图谱端点：GET 四层快照（readForOwner）+ 观察计数 + 规则版标注；
// POST 自述写入（ownerWriteSession，仅 L0 成因 / L1 四我卡位——绝不从信号推断这两层）。
// B1C 契约映射（仅返回形状映射层，不动 personAtlas 纯函数）：
// Muse 批1 形状 {updated, layers:[{name,title,desc,obs,state}]} 加到顶层（与原字段无冲突）；
// state==='null' 表示该层样本不足/无证据（Muse 静默行）；'ready' 表示有说法。
function atlasMuseLayers(snap) {
  const obs = Number(snap.sampleCount) || 0;
  const today = new Date().toISOString().slice(0, 10);
  const j = (arr) => arr.filter(Boolean).join('；') || null;
  const l0cause = snap.L0 && snap.L0.cause;
  const l0desc = j([
    l0cause && l0cause.power ? '权力：' + l0cause.power : null,
    l0cause && l0cause.encouragement ? '鼓励：' + l0cause.encouragement : null,
    l0cause && l0cause.pressure ? '压力：' + l0cause.pressure : null,
  ]) || (snap.L0 && snap.L0.note);
  const l1desc = (snap.L1 && snap.L1.fourSelf) || (snap.L1 && snap.L1.note);
  const l2trait = snap.L2 && snap.L2.trait;
  const l2desc = j([
    l2trait && l2trait.cognitiveNeed ? '认知需求：' + l2trait.cognitiveNeed : null,
    l2trait && l2trait.openness ? '开放性：' + l2trait.openness : null,
    l2trait && l2trait.conscientiousness ? '尽责性：' + l2trait.conscientiousness : null,
    l2trait && l2trait.rhythm ? '节律：' + l2trait.rhythm : null,
  ]) || (snap.L2 && snap.L2.note);
  const l3state = snap.L3 && snap.L3.state;
  const l3desc = j([
    l3state && l3state.emotion ? '情绪：' + l3state.emotion : null,
    l3state && l3state.context ? '场合：' + l3state.context : null,
  ]) || (snap.L3 && snap.L3.note);
  return {
    updated: today,
    layers: [
      { name: '成因', title: '权力 · 鼓励 · 压力八格', desc: l0desc, obs: l0cause && (l0cause.power || l0cause.encouragement || l0cause.pressure) ? 1 : 0, state: l0cause && (l0cause.power || l0cause.encouragement || l0cause.pressure) ? 'ready' : 'null' },
      { name: '四我', title: '四我卡位', desc: l1desc, obs: snap.L1 && snap.L1.fourSelf ? 1 : 0, state: snap.L1 && snap.L1.fourSelf ? 'ready' : 'null' },
      { name: '表现', title: '表现四轴（认知需求 / 开放性 / 尽责性 / 节律）', desc: l2desc, obs, state: l2trait && l2trait.cognitiveNeed ? 'ready' : 'null' },
      { name: '状态', title: '此刻状态（情绪 / 场合）', desc: l3desc, obs, state: l3state && (l3state.emotion || l3state.context) ? 'ready' : 'null' },
    ],
  };
}

export async function GET(request) {
  return readForOwner(request, (actor) => {
    const profileStore = createProfileStore();
    const sceneStore = createSceneStore();
    const snap = atlasSnapshot({ profileStore, sceneStore, actor });
    const muse = atlasMuseLayers(snap);
    return { ...snap, ...muse };
  });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return NextResponse.json(parsed.error, { status: parsed.status });
  const { body } = parsed;
  const profileStore = createProfileStore();
  // 观察通道（可选：L2 弱先验累计；minObs 门槛在快照层生效，未达不落值）
  if (body && body.observation && typeof body.observation.text === 'string') {
    const { extractSignals } = await import('@/server/tomorrow/signalExtract');
    const r = extractSignals({ text: body.observation.text });
    const out = updateFromObservation(profileStore, session.actor, { signals: r.signals });
    if (!out.ok) return NextResponse.json(errorBody('demo.storage_error', '观察写入失败，请稍后重试'), { status: 503, headers: session.headers });
    return NextResponse.json({ object: 'atlasUpdate', kind: 'observation', observations: out.observations, rule: '人群图谱（规则版）· 各层无证据为 null 不猜测' }, { headers: session.headers });
  }
  const r = recordSelfStatement(profileStore, session.actor, body);
  if (r.code === 'storage_error') return NextResponse.json(errorBody('demo.storage_error', '自述写入失败，请稍后重试'), { status: 503, headers: session.headers });
  if (!r.ok) return NextResponse.json(errorBody('demo.invalid_input', r.error), { status: 400 });
  return NextResponse.json(
    { object: 'atlasUpdate', kind: 'selfStatement', layer: body && body.layer, selfStatements: r.selfStatements, rule: '人群图谱（规则版）· 各层无证据为 null 不猜测' },
    { headers: session.headers },
  );
}
