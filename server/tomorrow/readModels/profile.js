import { storeForOwner } from '../authn/ownerStore.js';
import { atlasFromProfile, recordSelfStatement, recordTextObservation } from '../personAtlas.js';
import { createProfileStore, profileFromHistory } from '../personProfile.js';
import { createRelationStore } from '../relationGraph.js';
import { createSceneStore } from '../sceneContext.js';

export const PROFILE_FIELDS = [
  { id: 'profile-name', label: '称呼', field: 'userName' },
  { id: 'profile-identity', label: '身份', field: 'identity' },
];

function readProfileAndScene(actor) {
  const history = createProfileStore().get(actor);
  const sceneInfo = createSceneStore().get(actor);
  return { profile: profileFromHistory(history, sceneInfo.scene), sceneInfo };
}

function readPreferences(explicitPrefs, actor) {
  try { return explicitPrefs.listByOwner(actor) || []; } catch { return []; }
}

// 早期偏好可使用任意 id；按文本前缀识别，写入仍使用两个固定 id。
function profileFields(prefs) {
  const fields = { userName: '', identity: '' };
  for (const pref of prefs) {
    const text = String(pref.text || '').trim();
    for (const spec of PROFILE_FIELDS) {
      const match = new RegExp('^' + spec.label + '：(.+)$').exec(text);
      if (match && match[1].trim()) fields[spec.field] = match[1].trim();
    }
  }
  return fields;
}

export function readProfileDetails(actor) {
  const snapshot = readProfileAndScene(actor);
  let counts = { core: 0, peripheral: 0, stranger: 0 };
  try { counts = createRelationStore().grouped(actor).counts || counts; } catch { /* 关系库不可用时保留原缺省值 */ }
  const prefs = readPreferences(storeForOwner(actor).explicitPrefs, actor);
  return { ...snapshot, counts, prefs, fields: profileFields(prefs) };
}

export function writeProfileFields(actor, patch) {
  const { explicitPrefs } = storeForOwner(actor);
  for (const { id, label, field } of PROFILE_FIELDS) {
    if (!(field in patch)) continue;
    const value = patch[field];
    if (!value) {
      explicitPrefs.remove({ id, ownerId: actor });
      continue;
    }
    const text = label + '：' + value;
    if (explicitPrefs.get(id)?.ownerId === actor) {
      explicitPrefs.updateText({ id, ownerId: actor, text });
    } else {
      explicitPrefs.create({ id, ownerId: actor, text });
    }
  }
  return profileFields(readPreferences(explicitPrefs, actor));
}

// MANAGE_BYPASS=1：资料写口与偏好写口同源，统一提交到新管理 CAS 权威
// （expectedVersion + expectedHash + operationId，缺 operationId → 409 version_required）。
// 一次请求 = 一条原子提交：称呼/身份要么都生效、要么都不变；同 operationId 重放幂等，
// 版本/哈希失配返回 version_conflict 且不改写。关态不进入本函数（旧 explicitPrefs 直写路径原样保留）。
export function writeManagedProfileFields(actor, patch, cas = {}) {
  const entries = [];
  for (const { id, label, field } of PROFILE_FIELDS) {
    if (!(field in patch)) continue;
    const value = patch[field];
    entries.push(value ? { id, text: label + '：' + value } : { id, remove: true });
  }
  const port = storeForOwner(actor);
  if (!entries.length) return { ok: true, fields: profileFields(readPreferences(port.explicitPrefs, actor)) };
  if (!cas || typeof cas.operationId !== 'string' || !cas.operationId.trim()) return { ok: false, code: 'version_required', status: 409 };
  const result = port.managementPreferences.compareAndSet({
    actor,
    operationId: cas.operationId,
    expectedVersion: cas.expectedVersion,
    expectedHash: cas.expectedHash,
    payload: { type: 'preferenceEntries', entries },
    nowMs: Date.now(),
  });
  if (!result.ok) return { ok: false, code: result.code, status: result.status || 400 };
  return { ok: true, fields: profileFields(readPreferences(port.explicitPrefs, actor)), snapshot: result.snapshot, replayed: !!result.replayed };
}

export function readOwnerAtlas(actor) {
  return atlasFromProfile(readProfileAndScene(actor).profile);
}

export function appendAtlasObservation(actor, text) {
  return recordTextObservation(createProfileStore(), actor, text);
}

export function saveAtlasStatement(actor, body) {
  return recordSelfStatement(createProfileStore(), actor, body);
}
