import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { normalizeUsername, validPassword } from '../authn/config.js';
import { authenticateRequest } from '../authn/index.js';
import {
  accountByOwnerId, accountFor, insertAuditLog, listAccounts, listAuditLogs, revokeSessions,
  transaction, updateAccountPassword, updateAccountStatus, withAuthDatabase,
} from '../authn/store.js';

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
        action: "delete",
        targetOwnerId: ownerId,
        detail: account.username,
        ip: ip ?? null,
      });
      return { ok: true, ownerId, username: account.username, status: "deleted" };
    });
  } catch {
    return { ok: false, status: 503, code: "admin.unavailable", error: "存储暂不可用" };
  }
}
