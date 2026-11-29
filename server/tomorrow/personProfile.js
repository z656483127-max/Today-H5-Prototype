// B2 #39 人群四层推断（规则版，OWN）——横轴四层归因（A1 §02.5/§5.3：状态/表现/结构/成因）。
// 保守红线（红线4 样本不足默认保守）：能推的只推一层半——
//   状态层：情绪（=信号 tone 联动）+ 场合（=scene 联动）；精力/专注无证据 → null 不猜；
//   表现层：认知需求（抽象度占比，需 ≥minObs 次观察，否则 null）；开放性/尽责性/节律无可靠证据 → null（节律可由观察时间戳给弱规则，样本不足仍 null）；
//   结构层（四我卡位）：样本不足一律 null，仅接受用户自述（selfStatements.fourSelf）——绝不从信号推断；
//   成因层（权力/鼓励/压力配比）：绝不推断，仅存用户自述（selfStatements.cause）。
// 本模块只读输入、不改输入；rule 标注「规则版推断·样本不足为 null 不猜测」。
import fs from 'node:fs';
import path from 'node:path';
import { SCENES } from './sceneContext.js';

export const DEFAULT_MIN_OBS = 5;

// 纯函数：{signals, scene, observations, selfStatements, minObs} → 四层快照
//   signals: extractSignals 输出（最近一条）
//   scene:   sceneContext SCENES 之一或 null
//   observations: [{date, signals}] 历史观察（累计），用于表现层弱先验
//   selfStatements: {fourSelf: string|null, cause: {power: string|null, encouragement: string|null, pressure: string|null}}
export function buildPersonProfile({ signals = null, scene = null, observations = [], selfStatements = null, minObs = DEFAULT_MIN_OBS } = {}) {
  const n = Number.isFinite(minObs) && minObs > 0 ? minObs : DEFAULT_MIN_OBS;
  const obs = Array.isArray(observations) ? observations : [];
  const self = (selfStatements && typeof selfStatements === 'object') ? selfStatements : {};
  const cause = (self.cause && typeof self.cause === 'object') ? self.cause : {};

  // 状态层：只有"能从信号+scene 联动"的两个字段，其余 null
  const tone = signals && signals.signals && typeof signals.signals.tone === 'string' ? signals.signals.tone : null;
  const emotion = tone === 'strong' ? 'elevated' : tone === 'mild' ? 'mild' : null;
  const context = SCENES.includes(scene) ? scene : null;

  // 表现层：认知需求需 ≥minObs 次观察（弱先验），不足 null；开放性/尽责性无证据恒 null
  let cognitiveNeed = null;
  let rhythm = null;
  if (obs.length >= n) {
    const absCount = obs.filter((o) => o && o.signals && o.signals.abstraction === 'abstract').length;
    const conCount = obs.filter((o) => o && o.signals && o.signals.abstraction === 'concrete').length;
    if (absCount + conCount > 0) {
      const ratio = absCount / (absCount + conCount);
      cognitiveNeed = ratio >= 0.6 ? 'conceptual' : ratio <= 0.4 ? 'concrete' : 'mixed';
    }
    const days = obs.map((o) => (o && o.date ? String(o.date).slice(0, 10) : null)).filter(Boolean);
    const uniqueDays = new Set(days);
    rhythm = uniqueDays.size >= n ? 'regular' : 'irregular';
  }

  return {
    rule: '规则版推断·样本不足为 null 不猜测',
    state: { emotion, context, energy: null, focus: null },
    trait: { cognitiveNeed, openness: null, conscientiousness: null, rhythm },
    structure: { fourSelf: typeof self.fourSelf === 'string' && self.fourSelf ? self.fourSelf : null },
    cause: {
      power: typeof cause.power === 'string' && cause.power ? cause.power : null,
      encouragement: typeof cause.encouragement === 'string' && cause.encouragement ? cause.encouragement : null,
      pressure: typeof cause.pressure === 'string' && cause.pressure ? cause.pressure : null,
    },
    sampleCount: obs.length,
    minObs: n,
  };
}

// ---------- JSON 域画像状态（观察累计 + 用户自述） ----------
const STATE_VERSION = 1;

export function profileStatePath(env = process.env) {
  return env.TOMORROW_PROFILE_PATH || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'person-profile.json');
}

export function createProfileStore({ filePath = profileStatePath(), now = Date.now, maxObservations = 50 } = {}) {
  const ts = () => (typeof now === 'function' ? now() : now);
  const read = () => {
    if (!fs.existsSync(filePath)) return { version: STATE_VERSION, actor: null, observations: [], selfStatements: {} };
    const s = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!s || s.version !== STATE_VERSION || !Array.isArray(s.observations) || typeof s.selfStatements !== 'object') {
      throw new Error('invalid profile state');
    }
    return s;
  };
  const write = (s) => {
    const tmp = filePath + '.tmp-' + Math.random().toString(36).slice(2);
    fs.writeFileSync(tmp, JSON.stringify(s), 'utf8');
    fs.renameSync(tmp, filePath);
  };
  const get = (actor) => {
    const s = read();
    if (s.actor !== actor) return { actor, observations: [], selfStatements: {} };
    return s;
  };
  const appendObservation = (actor, { signals }) => {
    const s = read();
    const observations = s.actor === actor ? s.observations : [];
    observations.push({ date: new Date(ts()).toISOString(), signals });
    const next = { version: STATE_VERSION, actor, observations: observations.slice(-maxObservations), selfStatements: s.actor === actor ? s.selfStatements : {} };
    write(next);
    return { ok: true, observations: next.observations.length };
  };
  const setSelfStatements = (actor, patch) => {
    const s = read();
    const cur = s.actor === actor ? s.selfStatements : {};
    const nextSelf = {
      fourSelf: patch && typeof patch.fourSelf === 'string' ? patch.fourSelf : cur.fourSelf || null,
      cause: {
        power: patch && patch.cause && typeof patch.cause.power === 'string' ? patch.cause.power : (cur.cause && cur.cause.power) || null,
        encouragement: patch && patch.cause && typeof patch.cause.encouragement === 'string' ? patch.cause.encouragement : (cur.cause && cur.cause.encouragement) || null,
        pressure: patch && patch.cause && typeof patch.cause.pressure === 'string' ? patch.cause.pressure : (cur.cause && cur.cause.pressure) || null,
      },
    };
    const next = { version: STATE_VERSION, actor, observations: s.actor === actor ? s.observations : [], selfStatements: nextSelf };
    write(next);
    return { ok: true, selfStatements: nextSelf };
  };
  return { get, appendObservation, setSelfStatements };
}
