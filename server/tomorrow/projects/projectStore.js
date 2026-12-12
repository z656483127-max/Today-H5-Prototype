// L3 项目存储（P0 任务系统，2026-12-12）：tomorrow_projects 单表 + 删除项目时把任务归属置空。
// owner 隔离沿用现有 SQLite 口径：demo 模式 owner 为空（owner_id IS NULL），账号模式按 actor 分区。
// 只做存储事实（查/建/改/删/重名探测），名称/颜色合法性由 contracts/taskBoard.js + L4 应用层裁决。
import { randomUUID } from 'node:crypto';
import { ensureSqlite } from '../../store/sqlite.js';
import { authnEnabled } from '../authn/index.js';

export function projectOwnerKey(actor) {
  return authnEnabled() ? actor : null;
}

function mapProject(row, taskCount) {
  return {
    id: row.id,
    name: row.name,
    color: row.color,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(Number.isFinite(taskCount) ? { taskCount } : {}),
  };
}

function withTx(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* 回滚失败不掩盖原始错误 */ }
    throw error;
  }
}

export function listProjects(actor, { status = null } = {}) {
  const db = ensureSqlite();
  const owner = projectOwnerKey(actor);
  const rows = status
    ? db.prepare('SELECT * FROM tomorrow_projects WHERE owner_id IS ? AND status = ? ORDER BY created_at ASC, rowid ASC').all(owner, status)
    : db.prepare('SELECT * FROM tomorrow_projects WHERE owner_id IS ? ORDER BY created_at ASC, rowid ASC').all(owner);
  const count = db.prepare("SELECT COUNT(*) AS c FROM tasks WHERE project_id = ? AND owner_id IS ? AND COALESCE(disposition, 'pending') <> 'cancelled'");
  return rows.map((row) => mapProject(row, Number(count.get(row.id, owner).c) || 0));
}

export function getProject(actor, id) {
  const db = ensureSqlite();
  const row = db.prepare('SELECT * FROM tomorrow_projects WHERE id = ? AND owner_id IS ?').get(String(id || ''), projectOwnerKey(actor));
  return row ? mapProject(row) : null;
}

export function findProjectByName(actor, name, { excludeId = null } = {}) {
  const db = ensureSqlite();
  const row = db.prepare('SELECT * FROM tomorrow_projects WHERE owner_id IS ? AND lower(name) = lower(?) LIMIT 1')
    .get(projectOwnerKey(actor), String(name || ''));
  if (!row || (excludeId && row.id === excludeId)) return null;
  return mapProject(row);
}

export function createProject(actor, { name, color, now = new Date().toISOString() } = {}) {
  const db = ensureSqlite();
  const id = 'prj-' + randomUUID();
  const stamp = typeof now === 'string' ? now : new Date(now).toISOString();
  db.prepare('INSERT INTO tomorrow_projects(id, owner_id, name, color, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?)')
    .run(id, projectOwnerKey(actor), name, color, 'active', stamp, stamp);
  return getProject(actor, id);
}

export function updateProject(actor, id, patch = {}, now = new Date().toISOString()) {
  const db = ensureSqlite();
  const owner = projectOwnerKey(actor);
  return withTx(db, () => {
    const cur = db.prepare('SELECT * FROM tomorrow_projects WHERE id = ? AND owner_id IS ?').get(String(id || ''), owner);
    if (!cur) return { ok: false, code: 'not_found' };
    const assignments = [];
    const params = [];
    if (patch.name !== undefined && patch.name !== cur.name) { assignments.push('name = ?'); params.push(patch.name); }
    if (patch.color !== undefined && patch.color !== cur.color) { assignments.push('color = ?'); params.push(patch.color); }
    if (patch.status !== undefined && patch.status !== cur.status) { assignments.push('status = ?'); params.push(patch.status); }
    if (!assignments.length) return { ok: true, changed: false, project: mapProject(cur) };
    assignments.push('updated_at = ?'); params.push(now);
    db.prepare('UPDATE tomorrow_projects SET ' + assignments.join(', ') + ' WHERE id = ? AND owner_id IS ?').run(...params, String(id), owner);
    return { ok: true, changed: true, project: getProject(actor, id) };
  });
}

// 删除项目不删任务：把归属置空（任务仍留在「全部」），与看板「项目筛选」口径一致。
export function deleteProject(actor, id) {
  const db = ensureSqlite();
  const owner = projectOwnerKey(actor);
  return withTx(db, () => {
    const cur = db.prepare('SELECT id FROM tomorrow_projects WHERE id = ? AND owner_id IS ?').get(String(id || ''), owner);
    if (!cur) return { ok: false, code: 'not_found' };
    db.prepare('UPDATE tasks SET project_id = NULL, updated_at = ? WHERE project_id = ? AND owner_id IS ?')
      .run(new Date().toISOString(), cur.id, owner);
    db.prepare('DELETE FROM tomorrow_projects WHERE id = ? AND owner_id IS ?').run(cur.id, owner);
    return { ok: true, removed: true, id: cur.id, unassignedTasks: true };
  });
}
