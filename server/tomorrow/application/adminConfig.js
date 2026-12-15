// 管理台配置中心应用服务（L4 · 2026-12-15 B3A）。
//
// 职责：
//   · getAdminConfig()：合并 docs/env-registry.json（291 个登记变量）与 scripts/ops/runtime-switches.json
//     （66 个受管运行态开关默认），生成只读配置清单 + 6 个可热改 allowlist；敏感键只给
//     configured（是否已配置），绝不返回值；recentChanges 来自覆盖文件 history（倒序）。
//   · updateAdminConfig()：仅 allowlist；bool/int 规范化校验；reason 必填（trim 后 2–200 字）；
//     expectedRevision CAS（不一致 409）；reset/rollback 需已有 override；写覆盖文件 + 更新 env +
//     history + 审计（authn audit_logs，action=admin.config.update）。审计失败 → 回滚文件与 env 并报错。
//
// 分层：L4 应用层，只向下依赖 L3（runtimeOverrides 覆盖存储、authn/store 审计表）、
// shared-contract（adminTunables）与 node 内置；HTTP 适配器在 app/api/admin/config/route.js（L5）。
// 敏感判定：env-registry 的 category='secret'，或名字以 _KEY/_TOKEN/_SECRET/_PRIVATE/_PASSWORD/
// _PASSWD/_CREDENTIAL(S) 结尾，或含 PASSWORD/CREDENTIAL 段；两类都只回 configured，不回 effective/default。
import fs from 'node:fs';
import path from 'node:path';
import { ADMIN_TUNABLES, findTunable, normalizeTunableValue } from '../contracts/adminTunables.js';
import {
  applyOverride, readRuntimeOverridesState, resetOverride, restoreRuntimeOverrides,
} from '../runtimeOverrides.js';
import { insertAuditLog, transaction, withAuthDatabase } from '../authn/store.js';

// webpack 会把 `new URL('../../../', import.meta.url)` 当成模块请求去解析并构建失败（B3 预构建实测）。
// 这里从部署/测试进程的 cwd 向上找仓库标记（docs/env-registry.json + scripts/ops/runtime-switches.json）；
// 生产 server-3803.js 的 cwd 与 test/p5 的 cwd 都是仓库根，子目录运行也能向上命中。
function findRepoRoot() {
  const markers = [path.join('docs', 'env-registry.json'), path.join('scripts', 'ops', 'runtime-switches.json')];
  let dir = path.resolve(process.cwd());
  for (let i = 0; i < 5; i += 1) {
    if (markers.every((rel) => fs.existsSync(path.join(dir, rel)))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(process.cwd());
}
const REPO_ROOT = findRepoRoot();
const ENV_REGISTRY_PATH = path.join(REPO_ROOT, 'docs', 'env-registry.json');
const RUNTIME_SWITCHES_PATH = path.join(REPO_ROOT, 'scripts', 'ops', 'runtime-switches.json');

export const ADMIN_CONFIG_OBJECT = 'admin-config';
export const ADMIN_CONFIG_RESULT_OBJECT = 'admin-config-result';
export const ADMIN_CONFIG_AUDIT_ACTION = 'admin.config.update';
export const REASON_MIN_LENGTH = 2;
export const REASON_MAX_LENGTH = 200;
const KEY_MAX_LENGTH = 128;

const SENSITIVE_SUFFIX = /(?:^|_)(?:KEY|TOKEN|SECRET|PRIVATE|PASSWORD|PASSWD|CREDENTIAL|CREDENTIALS)$/;
const SENSITIVE_SEGMENT = /(?:^|_)(?:PASSWORD|PASSWD|CREDENTIAL|CREDENTIALS)(?:_|$)/;

const fail = (status, code, message) => ({ ok: false, status, code, message });

function toMs(now) {
  if (typeof now === 'function') {
    const value = Number(now());
    return Number.isFinite(value) ? value : Date.now();
  }
  if (typeof now === 'number' && Number.isFinite(now)) return now;
  return Date.now();
}

function isSensitiveVar(name, category) {
  return category === 'secret' || SENSITIVE_SUFFIX.test(name) || SENSITIVE_SEGMENT.test(name);
}

function readJsonFile(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

// 合并静态清单并缓存（文件是仓库内只读元数据；读不到时优雅降级为空清单，不拖垮管理页）。
let staticConfigCache = null;
function staticConfig() {
  if (staticConfigCache) return staticConfigCache;
  const registry = readJsonFile(ENV_REGISTRY_PATH);
  const switchesFile = readJsonFile(RUNTIME_SWITCHES_PATH);
  const registryVars = Array.isArray(registry?.vars) ? registry.vars : [];
  const patterns = Array.isArray(registry?.patterns) ? registry.patterns : [];
  const switchValues = switchesFile?.switches && typeof switchesFile.switches === 'object' && !Array.isArray(switchesFile.switches)
    ? switchesFile.switches
    : {};
  const merged = new Map();
  for (const entry of registryVars) {
    if (!entry || typeof entry !== 'object' || typeof entry.name !== 'string' || !entry.name) continue;
    merged.set(entry.name, {
      key: entry.name,
      category: typeof entry.category === 'string' && entry.category ? entry.category : 'runtime',
      default: typeof entry.default === 'string' ? entry.default : null,
      description: typeof entry.description === 'string' ? entry.description : '',
      owner: typeof entry.owner === 'string' ? entry.owner : null,
      stage: typeof entry.stage === 'string' ? entry.stage : null,
      reviewBy: typeof entry.reviewBy === 'string' ? entry.reviewBy : null,
    });
  }
  // 未进 env-registry 的受管开关（如 TCK_SOURCE_* 动态族）：按 patterns 元数据补全；
  // 没有匹配 pattern 时以清单值作为默认值——保证「runtime-switches 里的键全部出现在只读清单」。
  for (const [key, rawValue] of Object.entries(switchValues)) {
    if (merged.has(key)) continue;
    const pattern = patterns.find((item) => item && typeof item.prefix === 'string' && key.startsWith(item.prefix));
    const patternDefault = pattern && typeof pattern.default === 'string' ? pattern.default : null;
    const switchDefault = typeof rawValue === 'string' ? rawValue : String(rawValue);
    merged.set(key, {
      key,
      category: pattern && typeof pattern.category === 'string' ? pattern.category : 'feature-flag',
      default: patternDefault ?? switchDefault,
      description: pattern && typeof pattern.description === 'string' && pattern.description
        ? pattern.description
        : '运行态开关（scripts/ops/runtime-switches.json 受管注入）',
      owner: null,
      stage: null,
      reviewBy: null,
    });
  }
  staticConfigCache = { merged, switchValues };
  return staticConfigCache;
}

function inferType(meta) {
  const fallback = meta ? meta.default : null;
  if (fallback === '0' || fallback === '1') return 'bool';
  if (typeof fallback === 'string' && /^[+-]?\d+$/.test(fallback)) return 'int';
  return 'string';
}

function envSnapshot(env) {
  const map = new Map();
  let entries = [];
  try {
    entries = Object.entries(env || {});
  } catch {
    entries = [];
  }
  for (const [key, value] of entries) {
    if (value === undefined || value === null) continue;
    map.set(key, typeof value === 'string' ? value : String(value));
  }
  return map;
}

// 单个配置项的对外视图（敏感键永不包含真实值）。
function describeItem({ key, tunable, meta, overrideEntry, envMap }) {
  const category = meta?.category || (tunable ? (tunable.type === 'int' ? 'tuning' : 'feature-flag') : 'runtime');
  const sensitive = isSensitiveVar(key, category);
  const envValue = envMap.has(key) ? envMap.get(key) : undefined;
  let effective;
  let source;
  let configured;
  if (sensitive) {
    effective = null;
    configured = envValue !== undefined && envValue !== '';
    source = configured ? 'env' : 'default';
  } else if (overrideEntry) {
    effective = overrideEntry.value;
    source = 'override';
    configured = true;
  } else if (envValue !== undefined) {
    effective = envValue;
    source = 'env';
    configured = envValue !== '';
  } else {
    effective = tunable ? tunable.default : (meta ? meta.default : null);
    source = 'default';
    configured = false;
  }
  return {
    key,
    label: tunable ? tunable.label : key,
    description: tunable ? tunable.description : (meta?.description || ''),
    category,
    type: tunable ? tunable.type : inferType(meta),
    // 敏感项连默认值也不返回（避免未来 registry 把某个 secret 的 default 写成明文）。
    default: sensitive ? null : (tunable ? tunable.default : (meta ? meta.default : null)),
    effective,
    source,
    owner: meta?.owner ?? null,
    stage: meta?.stage ?? null,
    reviewBy: meta?.reviewBy ?? null,
    risk: tunable ? tunable.risk : null,
    editable: !!tunable,
    restartRequired: !tunable,
    configured,
    sensitive,
  };
}

// GET /api/admin/config 与 /admin/config 页面共用：同步返回；任何文件损坏都容忍（revision=0/空历史）。
export function getAdminConfig({ env = process.env, now = Date.now } = {}) {
  const atMs = toMs(now);
  const { merged } = staticConfig();
  const read = readRuntimeOverridesState({ env });
  const state = read.state;
  const envMap = envSnapshot(env);
  const tunableByKey = new Map(ADMIN_TUNABLES.map((tunable) => [tunable.key, tunable]));
  const keys = new Set([...merged.keys(), ...tunableByKey.keys()]);
  const items = [];
  for (const key of [...keys].sort()) {
    items.push(describeItem({
      key,
      tunable: tunableByKey.get(key) || null,
      meta: merged.get(key) || null,
      overrideEntry: state.values[key] || null,
      envMap,
    }));
  }
  const itemByKey = new Map(items.map((item) => [item.key, item]));
  const allowlist = ADMIN_TUNABLES.map((tunable) => {
    const item = itemByKey.get(tunable.key);
    const entry = {
      key: tunable.key,
      label: tunable.label,
      type: tunable.type,
      risk: tunable.risk,
    };
    if (Number.isInteger(tunable.min)) entry.min = tunable.min;
    if (Number.isInteger(tunable.max)) entry.max = tunable.max;
    entry.default = tunable.default;
    entry.description = tunable.description;
    entry.effective = item ? item.effective : null;
    entry.source = item ? item.source : 'default';
    return entry;
  });
  // recentChanges：history 追加写（旧→新），对外倒序（新→旧）。
  const recentChanges = [...state.history].reverse().map((entry) => ({
    revision: entry.revision,
    key: entry.key,
    action: entry.action,
    actor: entry.actor ?? null,
    actorName: entry.actorName ?? null,
    reason: entry.reason ?? '',
    beforeValue: entry.beforeValue ?? null,
    afterValue: entry.afterValue ?? null,
    at: entry.at,
  }));
  return {
    ok: true,
    object: ADMIN_CONFIG_OBJECT,
    revision: state.revision,
    updatedAt: state.updatedAt ?? null,
    generatedAt: new Date(atMs).toISOString(),
    allowlist,
    items,
    recentChanges,
  };
}

function parseExpectedRevision(raw) {
  if (typeof raw === 'number') return Number.isSafeInteger(raw) && raw >= 0 ? raw : null;
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    const parsed = Number(raw.trim());
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

function normalizeAction(raw) {
  if (raw === undefined || raw === null || raw === '') return 'set';
  if (raw === 'set' || raw === 'reset' || raw === 'rollback') return raw;
  return null;
}

function normalizeReason(raw) {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (text.length < REASON_MIN_LENGTH || text.length > REASON_MAX_LENGTH) return null;
  return text;
}

function auditDetail({ key, action, before, after, reason, revision }) {
  return JSON.stringify({
    key,
    op: action,
    before: before.value,
    after: after.value,
    beforeSource: before.source,
    afterSource: after.source,
    reason,
    revision,
  });
}

// 写审计（authn.sqlite 的 audit_logs，targetOwnerId=null：配置是全局项，不属于某个账号）。
function writeConfigAudit({ env, actor, ip, entry, atMs }) {
  withAuthDatabase(env, (db) => {
    transaction(db, () => {
      insertAuditLog(db, {
        at: atMs,
        actorOwnerId: actor || null,
        action: ADMIN_CONFIG_AUDIT_ACTION,
        targetOwnerId: null,
        detail: entry,
        ip: ip ?? null,
      });
    });
  });
}

// 更新一个可热改参数。成功返回 { ok:true, object:'admin-config-result', key, effective, source, revision, changedAt }；
// 失败返回 { ok:false, status, code, message }（路由层转成 {object:'error',code,message}）。
export function updateAdminConfig({
  actor = null, actorName = null, key, action, value, reason,
  expectedRevision, ip = null, env = process.env, now = Date.now,
} = {}) {
  const activeEnv = env || process.env;
  const atMs = toMs(now);
  const op = normalizeAction(action);
  if (!op) return fail(400, 'admin.config_invalid', '操作类型只能是 set、reset 或 rollback');
  if (typeof key !== 'string' || !key || key.length > KEY_MAX_LENGTH) {
    return fail(400, 'admin.config_invalid', '参数名无效');
  }
  const tunable = findTunable(key);
  if (!tunable) return fail(403, 'admin.config_not_editable', '该参数不在可热改清单内，需发布/重启生效');
  const textReason = normalizeReason(reason);
  if (textReason === null) {
    return fail(400, 'admin.config_invalid', '请填写变更原因（' + REASON_MIN_LENGTH + '–' + REASON_MAX_LENGTH + ' 字）');
  }
  let normalizedValue = null;
  if (op === 'set') {
    const normalized = normalizeTunableValue(tunable, value);
    if (!normalized.ok) return fail(400, 'admin.config_invalid', normalized.message);
    normalizedValue = normalized.value;
  }
  const revision = parseExpectedRevision(expectedRevision);
  if (revision === null) {
    return fail(400, 'admin.config_invalid', 'expectedRevision 必须为当前配置版本号（非负整数）');
  }

  const snapshot = readRuntimeOverridesState({ env: activeEnv }).state;
  if (snapshot.revision !== revision) {
    return fail(409, 'admin.config_conflict', '配置已被其他管理员更新，请刷新后重试');
  }
  if (op !== 'set' && !snapshot.values[key]) {
    return fail(400, 'admin.config_no_override', '当前没有覆盖值可恢复');
  }

  let mutation;
  if (op === 'set') {
    mutation = applyOverride({
      key, value: normalizedValue, op: 'set', reason: textReason,
      actor, actorName, expectedRevision: revision, env: activeEnv, now: atMs,
    });
  } else if (op === 'reset') {
    mutation = resetOverride({
      key, op: 'reset', reason: textReason,
      actor, actorName, expectedRevision: revision, env: activeEnv, now: atMs,
    });
  } else {
    // rollback：恢复该 key 上一次变更前的值。
    // 上次 beforeSource='override' → set 回 beforeValue；否则（env/default）→ reset 回基线。
    let prior = null;
    for (let i = snapshot.history.length - 1; i >= 0; i -= 1) {
      if (snapshot.history[i].key === key) { prior = snapshot.history[i]; break; }
    }
    if (!prior) return fail(400, 'admin.config_no_history', '该参数没有可回滚的历史变更');
    if (prior.beforeSource === 'override') {
      const target = normalizeTunableValue(tunable, prior.beforeValue);
      if (!target.ok) return fail(400, 'admin.config_no_history', '历史值无效，无法回滚');
      mutation = applyOverride({
        key, value: target.value, op: 'rollback', reason: textReason,
        actor, actorName, expectedRevision: revision, env: activeEnv, now: atMs,
      });
    } else {
      mutation = resetOverride({
        key, op: 'rollback', reason: textReason,
        actor, actorName, expectedRevision: revision, env: activeEnv, now: atMs,
      });
    }
  }
  if (!mutation.ok) return fail(mutation.status || 503, mutation.code || 'admin.config_unavailable', mutation.message || '配置更新失败');

  // 审计：写失败必须回滚文件与 env，绝不静默成功。
  try {
    writeConfigAudit({
      env: activeEnv,
      actor,
      ip,
      entry: auditDetail({
        key, action: op, before: mutation.before, after: mutation.after, reason: textReason, revision: mutation.revision,
      }),
      atMs,
    });
  } catch (error) {
    const restored = restoreRuntimeOverrides({ previous: mutation.previous, key, env: activeEnv });
    // 仅记录非敏感诊断（key/revision/是否回滚成功），不记录原因正文与任何密钥。
    console.warn('[admin-config] audit write failed', JSON.stringify({
      key, revision: mutation.revision, rolledBack: restored.ok,
      error: String((error && error.message) || error).slice(0, 120),
    }));
    return fail(503, 'admin.config_audit_failed',
      restored.ok ? '审计写入失败，配置变更已回滚' : '审计写入失败，配置回滚未完成，请人工核对当前配置');
  }

  return {
    ok: true,
    object: ADMIN_CONFIG_RESULT_OBJECT,
    key,
    effective: mutation.after.value,
    source: mutation.after.source,
    revision: mutation.revision,
    changedAt: mutation.changedAt,
  };
}
