// B2.5 #61 人群图谱 L0-L3 数据模型（横轴底座，规则版，OWN）——四层统一存取与快照合成。
// 层语义（A1 §02.5 横轴四层归因）：
//   L0 成因（权力/鼓励/压力配比）：已发生改不了 → 只存用户自述，绝不推断；
//   L1 结构（四我卡位 自我/真我/超我/无我）：难改但能觉察 → 样本不足一律 null（红线4），仅认用户自述；
//   L2 表现（认知需求/开放性/尽责性/节律）：慢变（月~年）→ 弱先验，观察 < minObs 不落值（null）；
//   L3 状态（精力/专注/情绪/场合）：随时变 → 实时合成（最近信号 × 当前 scene）。
// 存储复用 personProfile 的 JSON 域（观察序列 + 自述），本模块只做合成与写入语义；迁移 026 建表为 SQLite 预留。
import { buildPersonProfile, createProfileStore, DEFAULT_MIN_OBS } from './personProfile.js';

// 纯函数：atlasSnapshot({profileStore, sceneStore, actor, minObs})
// → {object:'atlas', rule, sampleCount, minObs, L0/L1/L2/L3 四层（每层 {…值, note}）}
export function atlasSnapshot({ profileStore, sceneStore = null, actor, minObs = DEFAULT_MIN_OBS } = {}) {
  const n = Number.isFinite(minObs) && minObs > 0 ? minObs : DEFAULT_MIN_OBS;
  const s = profileStore.get(actor);
  const scene = sceneStore ? sceneStore.get(actor).scene : null;
  const latest = s.observations.length ? s.observations[s.observations.length - 1] : null;
  const p = buildPersonProfile({
    signals: latest ? { signals: latest.signals, confidence: 'low' } : null,
    scene,
    observations: s.observations.map((o) => ({ date: o.date, signals: o.signals })),
    selfStatements: s.selfStatements,
    minObs: n,
  });

  return {
    object: 'atlas',
    rule: '人群图谱（规则版）· 各层无证据为 null 不猜测',
    sampleCount: s.observations.length,
    minObs: n,
    L0: {
      cause: p.cause,
      note: '仅用户自述，绝不推断',
    },
    L1: {
      fourSelf: p.structure.fourSelf,
      note: p.structure.fourSelf ? '用户自述（四我卡位）' : '样本不足为 null（红线4）；仅认用户自述',
    },
    L2: {
      trait: p.trait,
      note: s.observations.length >= n ? '弱先验（观察 ≥ ' + n + ' 次）' : '样本不足（' + s.observations.length + '/' + n + '）为 null',
    },
    L3: {
      state: p.state,
      note: '实时合成（最近信号 × 当前场景）；精力/专注无证据为 null',
    },
  };
}

// 观察累计：minObs 门槛未达不落值——本函数只累计，L2 值在 snapshot 里由门槛决定（update 返回当前计数供调用方判断）。
export function updateFromObservation(profileStore, actor, { signals }) {
  return profileStore.appendObservation(actor, { signals });
}

// 自述写入（仅 L0/L1）：L1 → fourSelf；L0 → cause {power, encouragement, pressure}（至少一项非空）。
// 返回 {ok, error?, selfStatements}；非法 layer/空内容拒绝。
export function recordSelfStatement(profileStore, actor, body = {}) {
  const layer = typeof body.layer === 'string' ? body.layer : '';
  if (layer === 'L1') {
    const fourSelf = typeof body.fourSelf === 'string' ? body.fourSelf.trim() : '';
    if (!fourSelf) return { ok: false, error: 'L1 自述需要 fourSelf' };
    return { ok: true, ...profileStore.setSelfStatements(actor, { fourSelf }) };
  }
  if (layer === 'L0') {
    const c = (body.cause && typeof body.cause === 'object') ? body.cause : {};
    const power = typeof c.power === 'string' ? c.power.trim() : '';
    const encouragement = typeof c.encouragement === 'string' ? c.encouragement.trim() : '';
    const pressure = typeof c.pressure === 'string' ? c.pressure.trim() : '';
    if (!power && !encouragement && !pressure) return { ok: false, error: 'L0 自述需要 cause 至少一项（power/encouragement/pressure）' };
    return { ok: true, ...profileStore.setSelfStatements(actor, { cause: { power: power || undefined, encouragement: encouragement || undefined, pressure: pressure || undefined } }) };
  }
  return { ok: false, error: 'layer 仅支持 L0（成因自述）/ L1（四我卡位自述）' };
}
