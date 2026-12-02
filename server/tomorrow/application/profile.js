import { demoError } from '../errorEnvelope.js';
import { appendAtlasObservation, PROFILE_FIELDS, readOwnerAtlas, readProfileDetails,
  saveAtlasStatement, writeProfileFields } from '../readModels/profile.js';
import { renderAtlas } from '../presentation/atlas.js';
import { renderProfile } from '../presentation/profile.js';
import { mergedTabooEntries } from './taboos.js';

export function getProfile(actor) {
  const details = readProfileDetails(actor);
  let tabooCount = 0;
  try { tabooCount = mergedTabooEntries(actor).length; } catch { /* 沿用禁忌不可读时的缺省条数 */ }
  return renderProfile({ ...details, tabooCount });
}

export function updateProfile(actor, body) {
  const patch = {};
  for (const { field } of PROFILE_FIELDS) {
    const raw = body[field];
    if (raw === undefined) continue;
    if (raw === null) patch[field] = '';
    else if (typeof raw === 'string') patch[field] = raw.trim().slice(0, 50);
    else return demoError(400, 'demo.invalid_input', field + ' 需为字符串');
  }
  return { status: 200, body: { object: 'profile', ...writeProfileFields(actor, patch) } };
}

export function getAtlas(actor) {
  return renderAtlas(readOwnerAtlas(actor));
}

const atlasRule = '人群图谱（规则版）· 各层无证据为 null 不猜测';

export function updateAtlas(actor, body) {
  if (typeof body.observation?.text === 'string') {
    const result = appendAtlasObservation(actor, body.observation.text);
    if (!result.ok) return demoError(503, 'demo.storage_error', '观察写入失败，请稍后重试');
    return { status: 200, body: { object: 'atlasUpdate', kind: 'observation', observations: result.observations, rule: atlasRule } };
  }
  const result = saveAtlasStatement(actor, body);
  if (result.code === 'storage_error') return demoError(503, 'demo.storage_error', '自述写入失败，请稍后重试');
  if (!result.ok) return demoError(400, 'demo.invalid_input', result.error);
  return { status: 200, body: { object: 'atlasUpdate', kind: 'selfStatement', layer: body.layer,
    selfStatements: result.selfStatements, rule: atlasRule } };
}
