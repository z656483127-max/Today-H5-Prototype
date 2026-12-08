import { demoError } from '../errorEnvelope.js';
import { appendAtlasObservation, PROFILE_FIELDS, readOwnerAtlas, readProfileDetails,
  saveAtlasStatement, writeManagedProfileFields, writeProfileFields } from '../readModels/profile.js';
import { renderAtlas } from '../presentation/atlas.js';
import { renderProfile } from '../presentation/profile.js';
import { mergedTabooEntries } from './taboos.js';

// 管理旁路写口的错误文案（code 与偏好写口/管理契约保持同一套语义 code，不新造）。
const MANAGED_PROFILE_ERRORS = {
  version_required: '资料写入需要 expectedVersion/expectedHash/operationId',
  version_conflict: '资料已被更新，请刷新后重试',
  operation_conflict: '同一个 operationId 不能提交不同内容',
  capability_denied: '未授权修改资料',
  invalid_input: '资料写入参数不合法',
  storage_error: '资料写入失败，请稍后重试',
};

export function getProfile(actor) {
  const details = readProfileDetails(actor);
  let tabooCount = 0;
  try { tabooCount = mergedTabooEntries(actor).length; } catch { /* 沿用禁忌不可读时的缺省条数 */ }
  return renderProfile({ ...details, tabooCount });
}

function profilePatch(body) {
  const patch = {};
  for (const { field } of PROFILE_FIELDS) {
    const raw = body[field];
    if (raw === undefined) continue;
    if (raw === null) patch[field] = '';
    else if (typeof raw === 'string') patch[field] = raw.trim().slice(0, 50);
    else return { error: demoError(400, 'demo.invalid_input', field + ' 需为字符串') };
  }
  return { patch };
}

export function updateProfile(actor, body) {
  const { patch, error } = profilePatch(body);
  if (error) return error;
  // MANAGE_BYPASS=1：写口迁到新管理 CAS 权威（与偏好写口同一模式）；缺 CAS 参数显式 409，不再静默 200。
  if (process.env.MANAGE_BYPASS === '1') {
    const result = writeManagedProfileFields(actor, patch, body);
    if (!result.ok) return demoError(result.status || 400, result.code || 'demo.invalid_input', MANAGED_PROFILE_ERRORS[result.code] || '资料写入失败');
    return { status: 200, body: { object: 'profile', ...result.fields } };
  }
  // 关态：旧 explicitPrefs 直写路径，行为与迁移前完全一致。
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
