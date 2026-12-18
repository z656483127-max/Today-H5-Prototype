import { demoError } from '../errorEnvelope.js';
import { appendAtlasObservation, PROFILE_FIELDS, readOwnerAtlas, readProfileDetails,
  saveAtlasStatement, writeManagedProfileFields, writeProfileFields } from '../readModels/profile.js';
import { renderAtlas } from '../presentation/atlas.js';
import { renderProfile } from '../presentation/profile.js';
import { authnEnabled } from '../authn/config.js';
import { withAuthDatabase } from '../authn/store.js';
import { mergedTabooEntries } from './taboos.js';

// task-131：老账号回填的时间分界 = 本轮引导账号化（2d6d7515）上线时刻 2026-12-18T17:55:42Z。
// onboardingDone 行不存在时：authn accounts.created_at 早于该时刻（或 created_at 缺失）的存量账号自动视为老用户
// （onboardingDone=true，换设备/换域名不重弹）；之后新注册的账号保持未完成（null），照常首次引导。
export const ONBOARDING_ACCOUNT_EPOCH_MS = Date.parse('2026-12-18T17:55:42.000Z');

// 只读 authn accounts.created_at：undefined=无账号行/读不到 authn DB（不自动认定）；
// null=账号存在但 created_at 缺失（按老账号）；其他=原值。不建表、不 migration。
function authnAccountCreatedAt(actor, env = process.env) {
  if (typeof actor !== 'string' || !actor) return undefined;
  try {
    return withAuthDatabase(env, (db) => {
      const exists = db.prepare('SELECT owner_id FROM accounts WHERE owner_id = ?').get(actor);
      if (!exists) return undefined;
      try {
        const row = db.prepare('SELECT created_at FROM accounts WHERE owner_id = ?').get(actor);
        return row && row.created_at !== undefined ? row.created_at : null;
      } catch {
        // 旧库尚未补 created_at 列：同样按「created_at 缺失的老账号」处理。
        return null;
      }
    }, { readOnly: true });
  } catch {
    return undefined;
  }
}

// task-131：解析 owner 的 onboardingDone。
//   1) 显式 setting-onboarding 行（true/false）永远优先；
//   2) 无行时仅在 authn 启用且 accounts 有该 owner 行时按 created_at 回填；
//      authn 未启用（demo）/ 无账号行 / authn DB 读不到 → 保持既有 row 行为（null，不把 demo 全跳过）。
export function onboardingDoneForActor(actor, rowValue = null, { env = process.env } = {}) {
  if (rowValue === true || rowValue === false) return rowValue;
  if (!authnEnabled(env)) return null;
  const createdAt = authnAccountCreatedAt(actor, env);
  if (createdAt === undefined) return null;
  if (createdAt === null || createdAt === '') return true;
  const raw = typeof createdAt === 'string' ? createdAt.trim() : createdAt;
  const createdMs = typeof raw === 'number' ? raw : (/^-?\d+$/.test(String(raw)) ? Number(raw) : Date.parse(String(raw)));
  if (!Number.isFinite(createdMs)) return true; // 损坏/不可解析按缺失（老账号）
  return createdMs < ONBOARDING_ACCOUNT_EPOCH_MS ? true : null;
}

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
