import {purgeAdditionalDomains,purgeSqlite} from './ownerPurge.js';
import {createTckBundleStore,defaultTckDir} from '../../tck/store/index.mjs';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { persistStateAtomic } from '../../../lib/atomicJson.js';
import { normalizeUsername, validPassword } from '../authn/config.js';
import { authenticateRequest } from '../authn/index.js';
import { withFileLock } from '../fileLock.js';
import {
  accountByOwnerId, accountFor, insertAuditLog, listAccounts, listAuditLogs, revokeSessions,
  transaction, updateAccountPassword, updateAccountStatus, withAuthDatabase,
} from '../authn/store.js';

export { listBillingRecords, reconcileBillingRecord } from '../billingLedger.js';

const BCRYPT_COST = 12;

const fail = (status, code, error) => ({ ok: false, status, code, error });
const invalidInput = (error) => fail(400, 'admin.invalid_input', error);
const notFound = () => fail(404, 'admin.not_found', '账号不存在');
const unavailable = () => fail(503, 'authn.unavailable', '登录服务暂时不可用');

function parsePagination({ page, pageSize }) {
  const parsedPage = page === undefined ? 1 : Number(page);
  const parsedSize = pageSize === undefined ? 20 : Number(pageSize);
  if (!Number.isInteger(parsedPage) || parsedPage < 1
    || !Number.isInteger(parsedSize) || parsedSize < 1 || parsedSize > 100) return null;
  return { page: parsedPage, pageSize: parsedSize };
}

function publicUser(row) {
  return {
    ownerId: row.owner_id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    status: row.status,
    createdAt: row.created_at ?? null,
    lastLoginAt: row.last_login_at,
  };
}

export function requireAdmin(request, { env = process.env, now = Date.now } = {}) {
  const session = authenticateRequest(request, { env, now });
  if (!session.ok) return session;
  try {
    const account = withAuthDatabase(env, (db) => accountByOwnerId(db, session.ownerId), { readOnly: true });
    if (!account) return notFound();
    if (account.role !== 'admin') return fail(403, 'admin.forbidden', '需要管理员权限');
    return { ok: true, ownerId: session.ownerId, username: session.username, role: 'admin' };
  } catch {
    return unavailable();
  }
}

export function listUsers({ search = '', page, pageSize } = {}, { env = process.env } = {}) {
  const pagination = parsePagination({ page, pageSize });
  if (!pagination) return invalidInput('分页参数无效');
  try {
    const { rows, total } = withAuthDatabase(env, (db) => listAccounts(db, {
      search: typeof search === 'string' ? search : '',
      limit: pagination.pageSize,
      offset: (pagination.page - 1) * pagination.pageSize,
    }), { readOnly: true });
    return { ok: true, users: rows.map(publicUser), total, page: pagination.page, pageSize: pagination.pageSize };
  } catch {
    return unavailable();
  }
}

export async function createUser({ username, password, displayName, role }, { env = process.env, actor, ip = null } = {}) {
  const account = normalizeUsername(username);
  if (!account) return invalidInput('账号格式无效');
  if (!validPassword(password)) return invalidInput('密码长度须为 8–72 个 UTF-8 字节');
  const finalRole = role === undefined ? 'user' : role;
  if (finalRole !== 'user' && finalRole !== 'admin') return invalidInput('角色须为 user 或 admin');
  let finalDisplayName = null;
  if (displayName !== undefined && displayName !== null && displayName !== '') {
    if (typeof displayName !== 'string') return invalidInput('名称格式无效');
    finalDisplayName = displayName.trim();
    if (!finalDisplayName) finalDisplayName = null;
    else if (finalDisplayName.length > 64) return invalidInput('名称最多 64 个字符');
  }
  const passwordHash = await bcrypt.hash(password, BCRYPT_COST);
  const ownerId = 'own-' + randomUUID();
  const createdAt = Date.now();
  try {
    return withAuthDatabase(env, (db) => transaction(db, () => {
      if (accountFor(db, account)) return fail(409, 'admin.account_exists', '账号已存在');
      db.prepare(
        'INSERT INTO accounts (owner_id, username, password_hash, role, status, display_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).run(ownerId, account, passwordHash, finalRole, 'active', finalDisplayName, createdAt);
      insertAuditLog(db, {
        at: Date.now(), actorOwnerId: actor || null, action: 'create', targetOwnerId: ownerId, detail: account, ip: ip ?? null,
      });
      return { ok: true, ownerId, username: account, displayName: finalDisplayName, role: finalRole, status: 'active', createdAt };
    }));
  } catch {
    return unavailable();
  }
}

export async function resetUserPassword({ ownerId, newPassword }, { env = process.env, actor, ip = null } = {}) {
  if (typeof ownerId !== 'string' || !ownerId) return invalidInput('账号不存在');
  if (!validPassword(newPassword)) return invalidInput('密码长度须为 8–72 个 UTF-8 字节');
  const passwordHash = await bcrypt.hash(newPassword, BCRYPT_COST);
  try {
    return withAuthDatabase(env, (db) => transaction(db, () => {
      const account = accountByOwnerId(db, ownerId);
      if (!account) return notFound();
      updateAccountPassword(db, ownerId, passwordHash);
      revokeSessions(db, ownerId);
      insertAuditLog(db, {
        at: Date.now(), actorOwnerId: actor || null, action: 'reset', targetOwnerId: ownerId, detail: account.username, ip: ip ?? null,
      });
      return { ok: true, ownerId, username: account.username };
    }));
  } catch {
    return unavailable();
  }
}

export function setUserStatus({ ownerId, status }, { env = process.env, actor, ip = null } = {}) {
  if (typeof ownerId !== 'string' || !ownerId) return invalidInput('账号不存在');
  if (status !== 'active' && status !== 'suspended') return invalidInput('状态须为 active 或 suspended');
  if (actor === ownerId && status === 'suspended') return invalidInput('不能停用自己的账号');
  try {
    return withAuthDatabase(env, (db) => transaction(db, () => {
      const account = accountByOwnerId(db, ownerId);
      if (!account) return notFound();
      updateAccountStatus(db, ownerId, status);
      if (status === 'suspended') revokeSessions(db, ownerId);
      insertAuditLog(db, {
        at: Date.now(),
        actorOwnerId: actor || null,
        action: status === 'suspended' ? 'suspend' : 'unsuspend',
        targetOwnerId: ownerId,
        detail: account.username,
        ip: ip ?? null,
      });
      return { ok: true, ownerId, username: account.username, status };
    }));
  } catch {
    return unavailable();
  }
}

export function listAudit({ action, actorOwnerId, page, pageSize } = {}, { env = process.env } = {}) {
  const pagination = parsePagination({ page, pageSize });
  if (!pagination) return invalidInput('分页参数无效');
  try {
    const { rows, total } = withAuthDatabase(env, (db) => listAuditLogs(db, {
      action: typeof action === 'string' && action ? action : undefined,
      actorOwnerId: typeof actorOwnerId === 'string' && actorOwnerId ? actorOwnerId : undefined,
      limit: pagination.pageSize,
      offset: (pagination.page - 1) * pagination.pageSize,
    }), { readOnly: true });
    return {
      ok: true,
      entries: rows.map((row) => ({
        id: row.id,
        at: row.at,
        actorOwnerId: row.actor_owner_id,
        action: row.action,
        targetOwnerId: row.target_owner_id,
        detail: row.detail,
        ip: row.ip,
      })),
      total,
      page: pagination.page,
      pageSize: pagination.pageSize,
    };
  } catch {
    return unavailable();
  }
}

// 删除用户（软删除）：status -> 'deleted'，撤销全部会话，写审计。
// 不允许删除自己；deleted 账号无法登录且不出现在默认列表（list 通过 status 过滤）。
export function deleteUser({ actor, ownerId, ip = null } = {}, { env = process.env } = {}) {
  const r = softDeleteAccount({ actor, ownerId, ip, action: 'delete' }, env);
  // 软删除后不再给该账号预生成今日卡（尽力而为，失败不影响删除结果）
  if (r.ok) { try { createTckBundleStore({ dir: defaultTckDir(env) }).markDormant({ ownerId }); } catch {} }
  return r;
}

// 软删账号 + 撤销会话 + 审计（deleteUser 与 purgeUser 共用；行为与冻结契约一致）。
// purge 的审计口径：action='purge'、detail='purge'（账号行保留 status='deleted'，
// target_owner_id 仍可回联 accounts 得到 username）。
function softDeleteAccount({ actor, ownerId, ip = null, action = 'delete' }, env) {
  if (typeof ownerId !== 'string' || !ownerId) return invalidInput('用户标识无效');
  if (ownerId === actor) return { ok: false, status: 400, code: "admin.cannot_delete_self", error: "不能删除当前登录的管理员账号" };
  try {
    return withAuthDatabase(env, (db) => {
      const account = accountByOwnerId(db, ownerId);
      if (!account) return { ok: false, status: 404, code: "admin.not_found", error: "用户不存在" };
      if (account.role === "admin") {
        // 仍允许删除其他管理员，但必须至少保留一个可用管理员
        const admins = listAccounts(db, { limit: 1000 }).rows.filter((row) => row.role === "admin" && row.status === "active");
        if (admins.length <= 1) return { ok: false, status: 400, code: "admin.last_admin", error: "不能删除最后一个管理员" };
      }
      const update = db.prepare("UPDATE accounts SET status = 'deleted' WHERE owner_id = ?");
      update.run(ownerId);
      revokeSessions(db, ownerId);
      insertAuditLog(db, {
        at: Date.now(),
        actorOwnerId: actor || null,
        action,
        targetOwnerId: ownerId,
        detail: action === 'purge' ? 'purge' : account.username,
        ip: ip ?? null,
      });
      return { ok: true, ownerId, username: account.username, status: "deleted" };
    });
  } catch {
    return { ok: false, status: 503, code: "admin.unavailable", error: "存储暂不可用" };
  }
}

// ---------- P1 账号 purge：业务数据逐域清除 ----------
// deleteUser 只改 authn.sqlite，业务数据残留。purgeUser 在软删（守卫/审计与 deleteUser
// 完全一致）之后，按 owner 清除各业务域：
//   SQLite —— owner/actor 行、管理 CAS 分区及事件/执行台账子行（仅运行时业务库）；
//   JSON —— 原五域（含 profiles）及 ownerPurge 显式登记的运行时域；
//   artifacts —— 新运行时 owner 目录与旧源码目录中的 owner 私有产物。
// 任一域文件损坏/版本不符/写入失败 → fail-closed 返回 502（账号软删与审计已保留，
// purge 幂等，修复后重试即可）。清理与 authn 分属不同存储，无法同事务。
// 路径推导与各域所属模块一致：env 覆盖 → STORE_DATA_DIR → cwd/data。

const dataDirOf = (env) => env.STORE_DATA_DIR || process.env.STORE_DATA_DIR || path.join(process.cwd(), 'data');

function actorRowBelongs(row, ownerId) {
  return !!row && typeof row === 'object' && row.actor === ownerId;
}

// 每个域：path 推导、最小结构校验（版本 + 容器数组）、按 owner 剥离分区行。
// 只删 actor === ownerId 的行，其他 owner 与无 actor 行原样保留。
const PURGE_JSON_DOMAINS = [
  {
    name: 'messages',
    path: (env) => env.TOMORROW_MESSAGES_PATH || path.join(dataDirOf(env), 'messages.json'),
    validate: (state) => state && state.version === 1 && Array.isArray(state.conversations),
    strip: (state, ownerId) => {
      const before = state.conversations.length;
      state.conversations = state.conversations.filter((row) => !actorRowBelongs(row, ownerId));
      return { removed: before - state.conversations.length };
    },
  },
  {
    name: 'conversations',
    path: (env) => env.TOMORROW_CONVERSATIONS_PATH || path.join(dataDirOf(env), 'conversations.json'),
    validate: (state) => state && state.version === 1 && Array.isArray(state.conversations),
    strip: (state, ownerId) => {
      const before = state.conversations.length;
      state.conversations = state.conversations.filter((row) => !actorRowBelongs(row, ownerId));
      return { removed: before - state.conversations.length };
    },
  },
  {
    name: 'memory',
    path: (env) => env.TOMORROW_MEMORY_PATH || path.join(dataDirOf(env), 'memory.json'),
    // 18 归档精华（state.archive，行带 actor）与 facts 同属 owner 域：purge 必须一并清除——
    // 此前漏清 archive，账号已删但归档行残留。archive 存在但非数组 → 域损坏 fail-closed（502）。
    validate: (state) => state && state.version === 1 && Array.isArray(state.facts) && (state.archive === undefined || Array.isArray(state.archive)) && ['profiles','histories','nightlyRuns','pendingProjectionDeletes'].every(k=>state[k]===undefined||Array.isArray(state[k])),
    strip: (state, ownerId) => {
      let removed = 0;
      for (const key of ['facts', 'histories', 'profiles', 'nightlyRuns', 'pendingProjectionDeletes', 'archive']) {
        if (!Array.isArray(state[key])) continue;
        const before = state[key].length;
        state[key] = state[key].filter((row) => !actorRowBelongs(row, ownerId));
        removed += before - state[key].length;
      }
      return { removed };
    },
  },
  {
    name: 'persona',
    path: (env) => env.TOMORROW_PERSONA_PATH || path.join(dataDirOf(env), 'persona.json'),
    validate: (state) => state && state.version === 1 && Array.isArray(state.personas),
    strip: (state, ownerId) => {
      const before = state.personas.length;
      state.personas = state.personas.filter((row) => !actorRowBelongs(row, ownerId));
      return { removed: before - state.personas.length };
    },
  },
  {
    name: 'relations',
    path: (env) => env.TOMORROW_RELATIONS_PATH || path.join(dataDirOf(env), 'relations.json'),
    validate: (state) => state && state.version === 1 && Array.isArray(state.edges),
    strip: (state, ownerId) => {
      const before = state.edges.length;
      state.edges = state.edges.filter((row) => !actorRowBelongs(row, ownerId));
      return { removed: before - state.edges.length };
    },
  },
];

function purgeJsonDomain(domain, ownerId, env) {
  const filePath = domain.path(env);
  if (!fs.existsSync(filePath)) return { name: domain.name, removed: 0, skipped: true };
  try {
    return withFileLock(filePath, () => {
      let state;
      try {
        state = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      } catch (error) {
        return { name: domain.name, failed: true, reason: error.code === 'ENOENT' ? 'missing' : 'corrupt' };
      }
      if (!domain.validate(state)) return { name: domain.name, failed: true, reason: 'unsupported' };
      const { removed } = domain.strip(state, ownerId);
      if (removed === 0) return { name: domain.name, removed: 0 };
      const write = persistStateAtomic(filePath, state);
      return write.ok
        ? { name: domain.name, removed }
        : { name: domain.name, failed: true, reason: String(write.message || write) };
    });
  } catch (error) {
    return { name: domain.name, failed: true, reason: error?.code === 'EEXIST' ? 'busy' : String(error?.message || error) };
  }
}

// Runtime SQLite inventory also covers actor partitions and owner-less dependent rows.

function purgeSqliteOwnerRows(ownerId, env) {
  return purgeSqlite(path.join(dataDirOf(env),'app.sqlite'),ownerId);
}

function purgeOwnerDomains(ownerId, env) {
  return [...PURGE_JSON_DOMAINS.map((domain) => purgeJsonDomain(domain, ownerId, env)), purgeSqliteOwnerRows(ownerId, env), ...purgeAdditionalDomains(ownerId,env)];
}

// 删除账号并清除业务数据（purge）：软删默认行为保留（守卫/状态/审计与 deleteUser 一致，
// 审计 action='purge'、detail='purge'），随后按 owner 逐域清除业务数据。
// 业务域失败 → 502 + 失败清单（authn 软删已生效，purge 幂等可重试）。
export function purgeUser({ actor, ownerId, ip = null } = {}, { env = process.env } = {}) {
  const soft = softDeleteAccount({ actor, ownerId, ip, action: 'purge' }, env);
  if (!soft.ok) return soft;
  const domains = purgeOwnerDomains(ownerId, env);
  const failed = domains.filter((domain) => domain.failed);
  if (failed.length) {
    return {
      ok: false,
      status: 502,
      code: 'admin.purge_partial',
      error: '账号已删除，但部分业务数据清除失败：' + failed.map((domain) => domain.name).join('、'),
      ownerId,
      username: soft.username,
      domains,
    };
  }
  return {
    ...soft,
    purged: true,
    domains: Object.fromEntries(domains.map((domain) => [domain.name, domain.removed])),
  };
}
