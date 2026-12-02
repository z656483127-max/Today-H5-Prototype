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

export function readOwnerAtlas(actor) {
  return atlasFromProfile(readProfileAndScene(actor).profile);
}

export function appendAtlasObservation(actor, text) {
  return recordTextObservation(createProfileStore(), actor, text);
}

export function saveAtlasStatement(actor, body) {
  return recordSelfStatement(createProfileStore(), actor, body);
}
