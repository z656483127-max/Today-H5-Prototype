// B2 #39 人群四层推断（规则版，OWN）——横轴四层归因（A1 §02.5/§5.3：状态/表现/结构/成因）。
// 保守红线（红线4 样本不足默认保守）：能推的只推一层半——
//   状态层：情绪（=信号 tone 联动）+ 场合（=scene 联动）；精力/专注无证据 → null 不猜；
//   表现层：认知需求（抽象度占比，需 ≥minObs 次观察，否则 null）；开放性/尽责性/节律无可靠证据 → null（节律可由观察时间戳给弱规则，样本不足仍 null）；
//   结构层（四我卡位）：样本不足一律 null，仅接受用户自述（selfStatements.fourSelf）——绝不从信号推断；
//   成因层（权力/鼓励/压力配比）：绝不推断，仅存用户自述（selfStatements.cause）。
// 本模块只读输入、不改输入；rule 标注「规则版推断·样本不足为 null 不猜测」。
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { SCENES } from './sceneContext.js';
import { withFileLock } from './fileLock.js';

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

export function profileFromHistory({ observations, selfStatements }, scene, minObs = DEFAULT_MIN_OBS) {
  const latest = observations.at(-1);
  return buildPersonProfile({
    signals: latest ? { signals: latest.signals, confidence: 'low' } : null,
    scene,
    observations: observations.map(({ date, signals }) => ({ date, signals })),
    selfStatements,
    minObs,
  });
}

// ---------- JSON 域画像状态（观察累计 + 用户自述） ----------
const STATE_VERSION = 2;

export function profileStatePath(env = process.env) {
  return env.TOMORROW_PROFILE_PATH || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'person-profile.json');
}

// ---------- 并发写锁 + 原子写（与 feedback.js 同模式：O_EXCL 锁 + PID/stale 清理 + tmp/fsync/rename） ----------
function withWriteLock(filePath, fn) {
  // All profile writers use the same lock; a newly-created/unknown lock is never stolen.
  return withFileLock(filePath, fn);
}

function atomicWrite(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = filePath + '.tmp-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'wx');
    fs.writeFileSync(fd, JSON.stringify(value), 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, filePath);
  } catch (e) {
    try { if (fd !== null) fs.closeSync(fd); } catch (_) {}
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (_) {}
    throw e;
  }
}

const validShareText = value => typeof value === 'string' && value.trim().length > 0;
const validShareFields = fields => Array.isArray(fields) && fields.length > 0 && Array.from(fields).every(validShareText);
const validProfileFields = profile => Array.isArray(profile?.observations)
  && profile.selfStatements !== null && typeof profile.selfStatements === 'object' && !Array.isArray(profile.selfStatements);

function readProfileState(filePath) {
  let s;
  try { s = JSON.parse(fs.readFileSync(filePath, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return { version: STATE_VERSION, profiles: [], shares: [] };
    throw error;
  }
  if (s?.version === 1 && validProfileFields(s)) {
    const { actor, observations, selfStatements, shares = [] } = s;
    const empty = actor === null && !observations.length && !Object.keys(selfStatements).length;
    if (!empty && !validShareText(actor)) throw new Error('invalid legacy profile owner');
    s = { version: STATE_VERSION, profiles: empty ? [] : [{ actor, observations, selfStatements }], shares };
  }
  if (s?.version !== STATE_VERSION || !Array.isArray(s.profiles) || !Array.isArray(s.shares)
    || !s.profiles.every(p => validProfileFields(p) && validShareText(p.actor))
    || new Set(s.profiles.map(p => p.actor)).size !== s.profiles.length) throw new Error('invalid profile state');
  if (s.shares.some(share => !share || !validShareText(share.id)
    || !validShareText(share.owner) || !validShareText(share.target) || !validShareFields(share.fields)
    || typeof share.createdAt !== 'string' || !Number.isFinite(Date.parse(share.createdAt))
    || (share.revokedAt !== undefined && (typeof share.revokedAt !== 'string' || !Number.isFinite(Date.parse(share.revokedAt)))))) {
    throw new Error('invalid profile shares');
  }
  if (new Set(s.shares.map(share => share.id)).size !== s.shares.length) throw new Error('duplicate profile share');
  return s;
}

export function createProfileStore({ filePath = profileStatePath(), now = Date.now, maxObservations = 50 } = {}) {
  const ts = () => (typeof now === 'function' ? now() : now);
  const read = () => readProfileState(filePath);
  const edit = (actor, update) => {
    if (!validShareText(actor)) return { ok: false, code: 'invalid_input', message: '需要有效的画像账号' };
    return withWriteLock(filePath, () => {
      const state = read();
      let profile = state.profiles.find(p => p.actor === actor);
      if (!profile) {
        profile = { actor, observations: [], selfStatements: {} };
        state.profiles.push(profile);
      }
      const result = update(profile);
      atomicWrite(filePath, state);
      return result;
    });
  };
  const get = (actor) => {
    const p = read().profiles.find(item => item.actor === actor);
    if (!p) return { actor, observations: [], selfStatements: {} };
    return { version: 1, actor, observations: p.observations, selfStatements: p.selfStatements };
  };
  const appendObservation = (actor, { signals }) => {
    try {
      return edit(actor, profile => {
        profile.observations.push({ date: new Date(ts()).toISOString(), signals });
        profile.observations = profile.observations.slice(-maxObservations);
        return { ok: true, observations: profile.observations.length };
      });
    } catch (e) {
      return { ok: false, object: 'error', code: 'storage_error', message: '画像观察写入失败：' + String((e && e.message) || e) };
    }
  };
  const setSelfStatements = (actor, patch) => {
    try {
      return edit(actor, profile => {
        const cur = profile.selfStatements;
        const nextSelf = {
          fourSelf: patch && typeof patch.fourSelf === 'string' ? patch.fourSelf : cur.fourSelf || null,
          cause: {
            power: patch && patch.cause && typeof patch.cause.power === 'string' ? patch.cause.power : (cur.cause && cur.cause.power) || null,
            encouragement: patch && patch.cause && typeof patch.cause.encouragement === 'string' ? patch.cause.encouragement : (cur.cause && cur.cause.encouragement) || null,
            pressure: patch && patch.cause && typeof patch.cause.pressure === 'string' ? patch.cause.pressure : (cur.cause && cur.cause.pressure) || null,
          },
        };
        profile.selfStatements = nextSelf;
        return { ok: true, selfStatements: nextSelf };
      });
    } catch (e) {
      return { ok: false, object: 'error', code: 'storage_error', message: '画像自述写入失败：' + String((e && e.message) || e) };
    }
  };
  return { get, appendObservation, setSelfStatements };
}

const shareError = (code, message) => ({ ok: false, code, message });
const shareStorageError = () => shareError('storage_error', '档案分享记录不可用，请稍后重试');
const shareView = share => ({ id: share.id, owner: share.owner, target: share.target, fields: [...share.fields], createdAt: share.createdAt });

// A grant records explicit field names only. It does not expose profile field values.
export function shareProfile(input) {
  try {
    const { owner, target, fields } = input || {};
    if (!validShareText(owner) || !validShareText(target) || !validShareFields(fields)) {
      return shareError('invalid_input', '分享需要有效的主人、接收者和非空字段列表');
    }
    const filePath = profileStatePath();
    return withWriteLock(filePath, () => {
      const state = readProfileState(filePath);
      const share = { id: 'share-' + randomUUID(), owner, target, fields: [...fields], createdAt: new Date().toISOString() };
      state.shares.push(share);
      atomicWrite(filePath, state);
      return { ok: true, share: shareView(share) };
    });
  } catch { return shareStorageError(); }
}

function listProfileShares(input, key) {
  try {
    const actor = input?.[key];
    if (!validShareText(actor)) return shareError('invalid_input', '需要有效的档案分享账号');
    const state = readProfileState(profileStatePath());
    return { ok: true, items: state.shares.filter(share => share[key] === actor && !share.revokedAt).map(shareView) };
  } catch { return shareStorageError(); }
}

export const listSharedWith = input => listProfileShares(input, 'owner');
export const listSharedBy = input => listProfileShares(input, 'target');

export function revokeShare(input) {
  try {
    const { owner, shareId } = input || {};
    if (!validShareText(owner) || !validShareText(shareId)) return shareError('invalid_input', '撤销需要有效的主人和分享编号');
    const filePath = profileStatePath();
    return withWriteLock(filePath, () => {
      const state = readProfileState(filePath);
      const share = state.shares.find(item => item.id === shareId && item.owner === owner);
      if (!share) return { ...shareError('not_found', '分享记录不存在'), revoked: false };
      if (share.revokedAt) return { ok: true, revoked: true, duplicate: true };
      share.revokedAt = new Date().toISOString();
      atomicWrite(filePath, state);
      return { ok: true, revoked: true };
    });
  } catch { return { ...shareStorageError(), revoked: false }; }
}
