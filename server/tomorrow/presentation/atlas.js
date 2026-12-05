import { businessDayKey } from '../businessDay.js';
export function renderAtlas(snap) {
  const obs = Number(snap.sampleCount) || 0;
  const today = businessDayKey();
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
    ...snap,
    updated: today,
    layers: [
      { name: '成因', title: '权力 · 鼓励 · 压力八格', desc: l0desc, obs: l0cause && (l0cause.power || l0cause.encouragement || l0cause.pressure) ? 1 : 0, state: l0cause && (l0cause.power || l0cause.encouragement || l0cause.pressure) ? 'ready' : 'null' },
      { name: '四我', title: '四我卡位', desc: l1desc, obs: snap.L1 && snap.L1.fourSelf ? 1 : 0, state: snap.L1 && snap.L1.fourSelf ? 'ready' : 'null' },
      { name: '表现', title: '表现四轴（认知需求 / 开放性 / 尽责性 / 节律）', desc: l2desc, obs, state: l2trait && l2trait.cognitiveNeed ? 'ready' : 'null' },
      { name: '状态', title: '此刻状态（情绪 / 场合）', desc: l3desc, obs, state: l3state && (l3state.emotion || l3state.context) ? 'ready' : 'null' },
    ],
  };
}
