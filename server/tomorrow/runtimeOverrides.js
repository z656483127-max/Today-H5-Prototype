// 运行时覆盖存储（L3 · 管理台配置中心，2026-12-15 B3A）。
//
// 只允许 server/tomorrow/contracts/adminTunables.js 登记的热改参数落盘；未知/非 allowlist 键永不应用。
// 文件：STORE_DATA_DIR/admin-runtime-overrides.json（未设 STORE_DATA_DIR 时 cwd/data），
// 文件锁 + 原子写（persistStateAtomic）。状态结构：
//   {
//     version: 1,
//     revision: 0,                      // 每次成功变更 +1；CAS 用
//     updatedAt: ISO | null,            // 最近一次变更时间
//     updatedBy: ownerId | null,        // 最近一次变更操作者
//     baselines: { [key]: env原始值 | null },   // boot 时捕获的 env 基线（reset 回到这里）
//     values: { [key]: { value, baseline, updatedAt, updatedBy, reason } },
//     history: [{ revision, key, action, actor, actorName, reason,
//                 beforeValue, beforeSource, afterValue, afterSource, at }]  // 追加，最多 50 条
//   }
//
// 失败安全约定：
//   · 文件缺失 / JSON 损坏 / 版本不符 / 未知键 / 非法值：一律容忍（不拖垮启动、不抛错），
//     未知键与非法值被丢弃、永不应用到 process.env；损坏文件在首次写入前备份为 *.corrupt-<ts>；
//   · 写入文件失败时不改 env、不推进 revision；
//   · 审计失败的回滚由 L4 应用层调用 restoreRuntimeOverrides(previous) 完成（恢复文件原文 + env 原值）。
//
// env 访问说明：allowlist 的 6 个键用显式字面量属性访问（ENV_ACCESS），
// 不用 env[key] —— 既让 env-registry 登记门能静态核对（6 键均已登记且仍在使用），
// 也避免动态键绕过登记；模块加载时校验 ENV_ACCESS 与 ADMIN_TUNABLES 一一对应。
import fs from 'node:fs';
import path from 'node:path';
import { ADMIN_TUNABLES, findTunable, normalizeTunableValue } from './contracts/adminTunables.js';
import { withFileLock } from './fileLock.js';
import { persistStateAtomic } from '../../lib/atomicJson.js';

export const RUNTIME_OVERRIDES_VERSION = 1;
export const RUNTIME_OVERRIDES_FILE = 'admin-runtime-overrides.json';
export const RUNTIME_HISTORY_LIMIT = 50;
const LOCK_WAIT_MS = 2000;

// 显式 env 访问器：读 / 写 / 清除。键集合必须与 ADMIN_TUNABLES 完全一致（下方断言）。
const ENV_ACCESS = Object.freeze({
  TOMORROW_RELATION_EXTRACT: Object.freeze({
    read: (env) => env.TOMORROW_RELATION_EXTRACT,
    write: (env, value) => { env.TOMORROW_RELATION_EXTRACT = value; },
    clear: (env) => { delete env.TOMORROW_RELATION_EXTRACT; },
  }),
  TOMORROW_PROACTIVE_SHADOW: Object.freeze({
    read: (env) => env.TOMORROW_PROACTIVE_SHADOW,
    write: (env, value) => { env.TOMORROW_PROACTIVE_SHADOW = value; },
    clear: (env) => { delete env.TOMORROW_PROACTIVE_SHADOW; },
  }),
  TOMORROW_VERIFIER: Object.freeze({
    read: (env) => env.TOMORROW_VERIFIER,
    write: (env, value) => { env.TOMORROW_VERIFIER = value; },
    clear: (env) => { delete env.TOMORROW_VERIFIER; },
  }),
  TCK_DAILY_LIMIT: Object.freeze({
    read: (env) => env.TCK_DAILY_LIMIT,
    write: (env, value) => { env.TCK_DAILY_LIMIT = value; },
    clear: (env) => { delete env.TCK_DAILY_LIMIT; },
  }),
  PUSH_JUDGE_DRYRUN: Object.freeze({
    read: (env) => env.PUSH_JUDGE_DRYRUN,
    write: (env, value) => { env.PUSH_JUDGE_DRYRUN = value; },
    clear: (env) => { delete env.PUSH_JUDGE_DRYRUN; },
  }),
  TOMORROW_HABITS: Object.freeze({
    read: (env) => env.TOMORROW_HABITS,
    write: (env, value) => { env.TOMORROW_HABITS = value; },
    clear: (env) => { delete env.TOMORROW_HABITS; },
  }),
});

for (const tunable of ADMIN_TUNABLES) {
  const access = ENV_ACCESS[tunable.key];
  if (!access || typeof access.read !== 'function' || typeof access.write !== 'function' || typeof access.clear !== 'function') {
    throw new Error('runtimeOverrides: missing env accessor for allowlist key ' + tunable.key);
  }
}
if (Object.keys(ENV_ACCESS).length !== ADMIN_TUNABLES.length) {
  throw new Error('runtimeOverrides: env accessor map drifted from adminTunables allowlist');
}

export function adminOverridesPath(env = process.env) {
  const dir = (env && env.STORE_DATA_DIR) || path.join(process.cwd(), 'data');
  return path.join(dir, RUNTIME_OVERRIDES_FILE);
}

const fail = (status, code, message) => ({ ok: false, status, code, message });

function toMs(now) {
  if (typeof now === 'function') {
    const value = Number(now());
    return Number.isFinite(value) ? value : Date.now();
  }
  if (typeof now === 'number' && Number.isFinite(now)) return now;
  return Date.now();
}

function freshState() {
  return {
    version: RUNTIME_OVERRIDES_VERSION,
    revision: 0,
    updatedAt: null,
    updatedBy: null,
    baselines: {},
    values: {},
    history: [],
  };
}

function readEnvRaw(env, key) {
  const access = ENV_ACCESS[key];
  if (!access) return undefined;
  const value = access.read(env || {});
  if (value === undefined || value === null) return undefined;
  return typeof value === 'string' ? value : String(value);
}

function normalizeBaseline(value) {
  return value === undefined || value === null ? null : String(value);
}

// 变更同时作用于传入 env 与 process.env（boot/路由默认 env 即 process.env，重复目标自动去重）。
function envTargets(env) {
  const primary = env || process.env;
  const targets = [primary];
  if (primary !== process.env) targets.push(process.env);
  return targets;
}

function writeEnvValue(env, key, value) {
  const access = ENV_ACCESS[key];
  if (!access) return;
  for (const target of envTargets(env)) {
    if (value === null || value === undefined) access.clear(target);
    else access.write(target, String(value));
  }
}

// 把状态文件里的原始 JSON 清洗成契约状态：未知键/非法项丢弃，其余保持可用。
function sanitizeState(raw) {
  const state = freshState();
  state.revision = Number.isInteger(raw.revision) && raw.revision >= 0 ? raw.revision : 0;
  state.updatedAt = typeof raw.updatedAt === 'string' ? raw.updatedAt : null;
  state.updatedBy = typeof raw.updatedBy === 'string' ? raw.updatedBy : null;

  const baselines = raw.baselines && typeof raw.baselines === 'object' && !Array.isArray(raw.baselines) ? raw.baselines : {};
  for (const tunable of ADMIN_TUNABLES) {
    if (!Object.hasOwn(baselines, tunable.key)) continue;
    const value = baselines[tunable.key];
    if (value === null || typeof value === 'string') state.baselines[tunable.key] = value;
  }

  const values = raw.values && typeof raw.values === 'object' && !Array.isArray(raw.values) ? raw.values : {};
  for (const tunable of ADMIN_TUNABLES) {
    if (!Object.hasOwn(values, tunable.key)) continue;
    const entry = values[tunable.key];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const normalized = normalizeTunableValue(tunable, entry.value);
    if (!normalized.ok) continue; // 非法持久化值永不应用
    const hasBaseline = Object.hasOwn(state.baselines, tunable.key);
    const baseline = typeof entry.baseline === 'string' || entry.baseline === null
      ? entry.baseline
      : (hasBaseline ? state.baselines[tunable.key] : null);
    if (!hasBaseline) state.baselines[tunable.key] = baseline;
    state.values[tunable.key] = {
      value: normalized.value,
      baseline,
      updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : null,
      updatedBy: typeof entry.updatedBy === 'string' ? entry.updatedBy : null,
      reason: typeof entry.reason === 'string' ? entry.reason : '',
    };
  }

  const history = Array.isArray(raw.history) ? raw.history : [];
  for (const item of history) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    if (!findTunable(item.key) || !['set', 'reset', 'rollback'].includes(item.action)) continue;
    state.history.push({
      revision: Number.isInteger(item.revision) && item.revision >= 0 ? item.revision : 0,
      key: item.key,
      action: item.action,
      actor: typeof item.actor === 'string' ? item.actor : null,
      actorName: typeof item.actorName === 'string' ? item.actorName : null,
      reason: typeof item.reason === 'string' ? item.reason : '',
      beforeValue: typeof item.beforeValue === 'string' ? item.beforeValue : null,
      beforeSource: ['override', 'env', 'default'].includes(item.beforeSource) ? item.beforeSource : null,
      afterValue: typeof item.afterValue === 'string' ? item.afterValue : null,
      afterSource: ['override', 'env', 'default'].includes(item.afterSource) ? item.afterSource : null,
      at: typeof item.at === 'string' ? item.at : null,
    });
  }
  if (state.history.length > RUNTIME_HISTORY_LIMIT) state.history = state.history.slice(-RUNTIME_HISTORY_LIMIT);
  return state;
}

function readStateFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return { exists: false, corrupt: false, state: freshState(), raw: null };
    // 权限/IO 读不了：按损坏容错（仍不抛错）；raw=null 表示无法还原原文。
    return { exists: true, corrupt: true, state: freshState(), raw: null };
  }
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.version !== RUNTIME_OVERRIDES_VERSION) {
      return { exists: true, corrupt: true, state: freshState(), raw: text };
    }
    return { exists: true, corrupt: false, state: sanitizeState(parsed), raw: text };
  } catch {
    return { exists: true, corrupt: true, state: freshState(), raw: text };
  }
}

function backupCorruptFile(file, atMs) {
  try {
    if (!fs.existsSync(file)) return null;
    const backup = file + '.corrupt-' + atMs;
    fs.copyFileSync(file, backup);
    return backup;
  } catch {
    return null;
  }
}

// 原文原子写（回滚损坏文件原文时用；正常状态写走 persistStateAtomic）。
function writeTextAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'wx');
    fs.writeFileSync(fd, text, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, file);
    return { ok: true };
  } catch (error) {
    try { if (fd !== null) fs.closeSync(fd); } catch { /* ignore */ }
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* ignore */ }
    return { ok: false, message: 'write failed: ' + String((error && error.message) || error) };
  }
}

// 捕获/刷新 allowlist 各键的 env 基线：
//   · 缺失 → 记下当前 env 原值（已存在 override 时优先用其记录值，避免把 override 当基线）；
//   · 已有 → 仅当 boot 时 env 原值明显变化（非空、且不等于持久化 override 值、也不同于旧基线）才刷新；
//     这样同一进程重复 load 幂等，清空 env 后再 load 也不会把基线冲成 null。
function captureBaselines(state, env, { refresh }) {
  let changed = false;
  for (const tunable of ADMIN_TUNABLES) {
    const key = tunable.key;
    const raw = normalizeBaseline(readEnvRaw(env, key));
    const entry = state.values[key];
    const has = Object.hasOwn(state.baselines, key);
    if (!has) {
      const baseline = entry && (typeof entry.baseline === 'string' || entry.baseline === null) ? entry.baseline : raw;
      state.baselines[key] = baseline;
      if (entry && entry.baseline !== baseline) entry.baseline = baseline;
      changed = true;
      continue;
    }
    const persisted = state.baselines[key];
    if (refresh && raw !== null && raw !== (entry ? entry.value : undefined) && raw !== persisted) {
      state.baselines[key] = raw;
      if (entry) entry.baseline = raw;
      changed = true;
    } else if (entry && entry.baseline !== persisted) {
      entry.baseline = persisted;
      changed = true;
    }
  }
  return { changed };
}

function pushHistory(state, entry) {
  state.history.push(entry);
  if (state.history.length > RUNTIME_HISTORY_LIMIT) state.history = state.history.slice(-RUNTIME_HISTORY_LIMIT);
}

// 只读读取状态（容错，不写盘、不改 env）。GET / 预校验用。
export function readRuntimeOverridesState({ env = process.env } = {}) {
  const read = readStateFile(adminOverridesPath(env));
  return { state: read.state, corrupt: read.corrupt, exists: read.exists };
}

// boot 加载（幂等，永不抛错）：
//   1) 读状态文件（缺失/损坏容忍，损坏先备份再重建）；
//   2) 捕获 allowlist 各键 env 基线并持久化；
//   3) 把持久化 override 应用到 env 与 process.env（未知/非法值已被清洗掉，永不应用）。
// 返回 { ok:true, revision, updatedAt, baselines, applied, recovered, backupPath, warnings }；
// 写盘/加锁失败只进 warnings，不阻断启动（持久化 override 仍尽力应用）。
export function loadRuntimeOverrides({ env = process.env, now = Date.now } = {}) {
  const file = adminOverridesPath(env);
  const atMs = toMs(now);
  const warnings = [];
  let recovered = false;
  let backupPath = null;
  let state;
  try {
    state = withFileLock(file, () => {
      const read = readStateFile(file);
      const next = read.state;
      let changed = !read.exists || read.corrupt;
      if (read.corrupt) {
        recovered = true;
        backupPath = backupCorruptFile(file, atMs);
        if (!backupPath && read.raw !== null) warnings.push('corrupt state backup skipped');
      }
      if (captureBaselines(next, env, { refresh: true }).changed) changed = true;
      if (changed) {
        const written = persistStateAtomic(file, next);
        if (!written.ok) warnings.push('baseline persist failed: ' + (written.message || 'io'));
      }
      return next;
    }, { waitMs: LOCK_WAIT_MS });
  } catch (error) {
    // 加锁/建目录/写盘异常：退回无锁只读，仍把可信的持久化 override 应用上，只记警告。
    warnings.push('load fallback: ' + String((error && error.message) || error));
    state = readStateFile(file).state;
    captureBaselines(state, env, { refresh: true });
  }
  const applied = [];
  for (const tunable of ADMIN_TUNABLES) {
    const entry = state.values[tunable.key];
    if (!entry) continue;
    writeEnvValue(env, tunable.key, entry.value);
    applied.push(tunable.key);
  }
  return {
    ok: true,
    revision: state.revision,
    updatedAt: state.updatedAt,
    baselines: { ...state.baselines },
    applied,
    recovered,
    backupPath,
    warnings,
  };
}

// 写入一个 override（action='set' 或 rollback 回某个 override 值）。
// 文件锁内完成：CAS(revision) → 计算 before/baseline → 原子写文件 → 更新 env；写盘失败不影响 env。
export function applyOverride({
  key, value, op = 'set', reason = '', actor = null, actorName = null,
  expectedRevision, env = process.env, now = Date.now,
} = {}) {
  const tunable = findTunable(key);
  if (!tunable) return fail(403, 'admin.config_not_editable', '该参数不允许在线修改');
  if (op !== 'set' && op !== 'rollback') return fail(400, 'admin.config_invalid', '不支持的操作');
  const normalized = normalizeTunableValue(tunable, value);
  if (!normalized.ok) return fail(400, 'admin.config_invalid', normalized.message);
  const file = adminOverridesPath(env);
  const atMs = toMs(now);
  const at = new Date(atMs).toISOString();
  const textReason = typeof reason === 'string' ? reason.trim() : '';
  try {
    return withFileLock(file, () => {
      const read = readStateFile(file);
      const state = read.state;
      if (expectedRevision !== undefined && expectedRevision !== null && state.revision !== expectedRevision) {
        return fail(409, 'admin.config_conflict', '配置已被其他管理员更新，请刷新后重试');
      }
      if (read.corrupt) backupCorruptFile(file, atMs);
      const envRaw = readEnvRaw(env, key);
      const existing = state.values[key];
      // 补齐其余 allowlist 键的基线（已有 override 的用其记录值，其余取当前 env 原值）。
      for (const other of ADMIN_TUNABLES) {
        if (other.key === key || Object.hasOwn(state.baselines, other.key)) continue;
        const entry = state.values[other.key];
        state.baselines[other.key] = entry && (typeof entry.baseline === 'string' || entry.baseline === null)
          ? entry.baseline
          : normalizeBaseline(readEnvRaw(env, other.key));
      }
      // 目标键基线：已有 override 时保留原基线；首个 override 取「此刻的 env 原值」。
      const baseline = existing
        ? (Object.hasOwn(state.baselines, key) ? state.baselines[key] : (existing.baseline ?? null))
        : normalizeBaseline(envRaw);
      state.baselines[key] = baseline;
      const before = existing
        ? { value: existing.value, source: 'override' }
        : (envRaw !== undefined ? { value: envRaw, source: 'env' } : { value: tunable.default, source: 'default' });
      const revision = state.revision + 1;
      state.values[key] = {
        value: normalized.value,
        baseline,
        updatedAt: at,
        updatedBy: actor ?? null,
        reason: textReason,
      };
      pushHistory(state, {
        revision,
        key,
        action: op,
        actor: actor ?? null,
        actorName: actorName ?? null,
        reason: textReason,
        beforeValue: before.value,
        beforeSource: before.source,
        afterValue: normalized.value,
        afterSource: 'override',
        at,
      });
      state.revision = revision;
      state.updatedAt = at;
      state.updatedBy = actor ?? null;
      // 回滚快照：文件原文 + 目标键 env 原值（审计失败时 restoreRuntimeOverrides 原样恢复）。
      const previous = { raw: read.raw, envRaw };
      const written = persistStateAtomic(file, state);
      if (!written.ok) return fail(503, 'admin.config_unavailable', '配置存储写入失败，未生效');
      writeEnvValue(env, key, normalized.value);
      return {
        ok: true,
        action: op,
        key,
        value: normalized.value,
        revision,
        changedAt: at,
        before,
        after: { value: normalized.value, source: 'override' },
        previous,
      };
    }, { waitMs: LOCK_WAIT_MS });
  } catch (error) {
    return fail(503, 'admin.config_unavailable', '配置存储暂不可用：' + String((error && error.message) || error));
  }
}

// 清除一个 override，env 回到基线（baseline 为 null 时删除 env 键，回落代码默认值）。
export function resetOverride({
  key, op = 'reset', reason = '', actor = null, actorName = null,
  expectedRevision, env = process.env, now = Date.now,
} = {}) {
  const tunable = findTunable(key);
  if (!tunable) return fail(403, 'admin.config_not_editable', '该参数不允许在线修改');
  if (op !== 'reset' && op !== 'rollback') return fail(400, 'admin.config_invalid', '不支持的操作');
  const file = adminOverridesPath(env);
  const atMs = toMs(now);
  const at = new Date(atMs).toISOString();
  const textReason = typeof reason === 'string' ? reason.trim() : '';
  try {
    return withFileLock(file, () => {
      const read = readStateFile(file);
      const state = read.state;
      if (expectedRevision !== undefined && expectedRevision !== null && state.revision !== expectedRevision) {
        return fail(409, 'admin.config_conflict', '配置已被其他管理员更新，请刷新后重试');
      }
      const existing = state.values[key];
      if (!existing) return fail(400, 'admin.config_no_override', '当前没有覆盖值可恢复');
      if (read.corrupt) backupCorruptFile(file, atMs);
      const envRaw = readEnvRaw(env, key);
      const baseline = Object.hasOwn(state.baselines, key) ? state.baselines[key] : (existing.baseline ?? null);
      for (const other of ADMIN_TUNABLES) {
        if (other.key === key || Object.hasOwn(state.baselines, other.key)) continue;
        const entry = state.values[other.key];
        state.baselines[other.key] = entry && (typeof entry.baseline === 'string' || entry.baseline === null)
          ? entry.baseline
          : normalizeBaseline(readEnvRaw(env, other.key));
      }
      state.baselines[key] = baseline;
      const before = { value: existing.value, source: 'override' };
      const after = baseline === null
        ? { value: tunable.default, source: 'default' }
        : { value: baseline, source: 'env' };
      const revision = state.revision + 1;
      delete state.values[key];
      pushHistory(state, {
        revision,
        key,
        action: op,
        actor: actor ?? null,
        actorName: actorName ?? null,
        reason: textReason,
        beforeValue: before.value,
        beforeSource: before.source,
        afterValue: after.value,
        afterSource: after.source,
        at,
      });
      state.revision = revision;
      state.updatedAt = at;
      state.updatedBy = actor ?? null;
      const previous = { raw: read.raw, envRaw };
      const written = persistStateAtomic(file, state);
      if (!written.ok) return fail(503, 'admin.config_unavailable', '配置存储写入失败，未生效');
      writeEnvValue(env, key, baseline);
      return {
        ok: true,
        action: op,
        key,
        value: after.value,
        revision,
        changedAt: at,
        before,
        after,
        previous,
      };
    }, { waitMs: LOCK_WAIT_MS });
  } catch (error) {
    return fail(503, 'admin.config_unavailable', '配置存储暂不可用：' + String((error && error.message) || error));
  }
}

// 回滚一次已落盘的变更（审计失败时由 L4 调用）：恢复状态文件原文 + 目标键 env 原值。
// 先恢复文件（失败则不动 env，保持文件与 env 一致地停在变更后），再恢复 env。
export function restoreRuntimeOverrides({ previous, key, env = process.env } = {}) {
  if (!previous || typeof previous !== 'object') return { ok: false, message: 'missing previous snapshot' };
  const file = adminOverridesPath(env);
  try {
    withFileLock(file, () => {
      if (previous.raw === null || previous.raw === undefined) {
        fs.rmSync(file, { force: true });
      } else {
        const written = writeTextAtomic(file, previous.raw);
        if (!written.ok) throw new Error(written.message || 'write failed');
      }
    }, { waitMs: LOCK_WAIT_MS });
  } catch (error) {
    return { ok: false, message: String((error && error.message) || error) };
  }
  const tunable = findTunable(key);
  if (tunable) {
    if (previous.envRaw === undefined || previous.envRaw === null) writeEnvValue(env, key, null);
    else writeEnvValue(env, key, previous.envRaw);
  }
  return { ok: true };
}
