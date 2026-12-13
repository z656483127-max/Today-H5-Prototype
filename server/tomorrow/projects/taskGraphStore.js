// L3 任务组织图存储（P0 任务系统，2026-12-12）：parent_id / project_id / priority / tags / depends_on /
// 看板列 board_status+board_order 的读写与事务内环检测。环检测放在同一写事务里，避免两个并发 PATCH
// 各自对着旧快照校验后互写成环（A→B 与 B→A 同时通过）。看板列与执行轴/处置轴分离，见迁移 052 注释。
import { ensureSqlite } from '../../store/sqlite.js';
import { projectOwnerKey } from './projectStore.js';
import {
  BOARD_STATUSES,
  dependencyCycle,
  parentCycle,
} from '../contracts/taskBoard.js';

function parseArray(text) {
  if (typeof text !== 'string' || !text) return [];
  try {
    const value = JSON.parse(text);
    return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [];
  } catch { return []; }
}

export function mapTaskRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    title: row.name,
    description: row.description ?? null,
    status: row.status ?? null,
    disposition: row.disposition || 'pending',
    projectId: row.project_id || null,
    parentId: row.parent_id || null,
    priority: row.priority || null,
    tags: parseArray(row.tags_json),
    dependsOn: parseArray(row.depends_on_json),
    boardStatus: row.board_status || 'todo',
    boardOrder: Number.isFinite(row.board_order) ? row.board_order : 0,
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null,
    dueAt: row.due_at ?? null,
    completedAt: row.completed_at ?? null,
    version: row.version ?? 1,
    sourceKind: row.source_kind || null,
  };
}

function readTask(db, owner, id) {
  return db.prepare('SELECT * FROM tasks WHERE id = ? AND owner_id IS ?').get(String(id || ''), owner);
}

function readGraph(db, owner) {
  const rows = db.prepare('SELECT id, parent_id, depends_on_json, board_status, disposition FROM tasks WHERE owner_id IS ?').all(owner);
  const byId = new Map();
  for (const row of rows) {
    byId.set(row.id, {
      id: row.id,
      parentId: row.parent_id || null,
      dependsOn: parseArray(row.depends_on_json),
      boardStatus: row.board_status || 'todo',
      disposition: row.disposition || 'pending',
    });
  }
  return byId;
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

function projectExists(db, owner, projectId) {
  return Boolean(db.prepare('SELECT id FROM tomorrow_projects WHERE id = ? AND owner_id IS ?').get(String(projectId), owner));
}

// 组织字段写入（项目/父任务/优先级/标签/依赖）。只处理传入的键；空对象由应用层拒绝。
export function updateTaskOrganization(actor, taskId, patch = {}, now = new Date().toISOString(), { expectedVersion = null } = {}) {
  const db = ensureSqlite();
  const owner = projectOwnerKey(actor);
  return withTx(db, () => {
    const cur = readTask(db, owner, taskId);
    if (!cur) return { ok: false, code: 'not_found' };
    // R5（2026-12-13 DSH）：组织字段可带 expectedVersion（内容版本 CAS）——多端编辑同一字段时旧版本显式 409，
    // 不是静默覆盖。看板列 boardStatus 不推进内容版本，按上一轮契约仍是 last-write-wins（由前端按列语义处理）。
    if (Number.isInteger(expectedVersion) && Number.isInteger(cur.version) && cur.version !== expectedVersion) {
      return { ok: false, code: 'version_conflict', expectedVersion, currentVersion: cur.version };
    }
    const graph = readGraph(db, owner);
    if (patch.projectId !== undefined && patch.projectId !== null && !projectExists(db, owner, patch.projectId)) {
      return { ok: false, code: 'project_not_found', projectId: patch.projectId };
    }
    if (patch.parentId !== undefined && patch.parentId !== null) {
      if (!graph.has(patch.parentId)) return { ok: false, code: 'parent_not_found', parentId: patch.parentId };
      const cycle = parentCycle(cur.id, patch.parentId, graph);
      if (cycle) return { ok: false, code: 'parent_cycle', cycle };
    }
    if (patch.dependsOn !== undefined) {
      for (const dep of patch.dependsOn) {
        if (dep === cur.id) return { ok: false, code: 'dependency_cycle', cycle: [cur.id, cur.id] };
        if (!graph.has(dep)) return { ok: false, code: 'dependency_not_found', dependencyId: dep };
      }
      const cycle = dependencyCycle(cur.id, patch.dependsOn, graph);
      if (cycle) return { ok: false, code: 'dependency_cycle', cycle };
    }
    const assignments = [];
    const params = [];
    const put = (column, value) => { assignments.push(column + ' = ?'); params.push(value); };
    if (patch.projectId !== undefined && (cur.project_id || null) !== patch.projectId) put('project_id', patch.projectId);
    if (patch.parentId !== undefined && (cur.parent_id || null) !== patch.parentId) put('parent_id', patch.parentId);
    if (patch.priority !== undefined && (cur.priority || null) !== patch.priority) put('priority', patch.priority);
    if (patch.tags !== undefined) {
      const next = JSON.stringify(patch.tags);
      if ((cur.tags_json || '[]') !== next) put('tags_json', next);
    }
    if (patch.dependsOn !== undefined) {
      const next = JSON.stringify(patch.dependsOn);
      if ((cur.depends_on_json || '[]') !== next) put('depends_on_json', next);
    }
    if (!assignments.length) return { ok: true, changed: false, task: mapTaskRow(cur) };
    const nextVersion = Number.isInteger(cur.version) && cur.version >= 1 ? cur.version + 1 : 1;
    assignments.push('version = ?'); params.push(nextVersion);
    assignments.push('updated_at = ?'); params.push(now);
    db.prepare('UPDATE tasks SET ' + assignments.join(', ') + ' WHERE id = ? AND owner_id IS ?').run(...params, cur.id, owner);
    return { ok: true, changed: true, task: mapTaskRow(readTask(db, owner, cur.id)) };
  });
}

// 拖拽看板列：只写用户处置维度（board_status/disposition/completed_at），不推进内容版本、不碰执行轴 status。
export function setBoardStatus(actor, taskId, status, now = new Date().toISOString()) {
  if (!BOARD_STATUSES.includes(status)) return { ok: false, code: 'invalid_input' };
  const db = ensureSqlite();
  const owner = projectOwnerKey(actor);
  return withTx(db, () => {
    const cur = readTask(db, owner, taskId);
    if (!cur) return { ok: false, code: 'not_found' };
    if (cur.disposition === 'cancelled' || cur.status === 'canceled') {
      return { ok: false, code: 'illegal_transition', disposition: cur.disposition || 'pending' };
    }
    let disposition = cur.disposition || 'pending';
    if (status === 'done') disposition = 'done';
    else if (disposition === 'done') disposition = 'pending';
    const wasDone = (cur.disposition || 'pending') === 'done';
    const completedAt = status === 'done' ? (wasDone && cur.completed_at ? cur.completed_at : now) : null;
    const maxOrder = db.prepare('SELECT COALESCE(MAX(board_order), 0) AS m FROM tasks WHERE owner_id IS ? AND board_status = ?').get(owner, status);
    const boardOrder = (Number(maxOrder && maxOrder.m) || 0) + 1;
    db.prepare('UPDATE tasks SET board_status = ?, board_order = ?, disposition = ?, completed_at = ?, updated_at = ? WHERE id = ? AND owner_id IS ?')
      .run(status, boardOrder, disposition, completedAt, now, cur.id, owner);
    return { ok: true, changed: true, task: mapTaskRow(readTask(db, owner, cur.id)) };
  });
}

// 看板候选任务：排除已取消（取消是终态，不参与看板流转）；项目筛选在 SQL 内完成。
export function boardTasks(actor, { projectId = null } = {}) {
  const db = ensureSqlite();
  const owner = projectOwnerKey(actor);
  const rows = projectId
    ? db.prepare('SELECT * FROM tasks WHERE owner_id IS ? AND project_id = ? ORDER BY rowid DESC').all(owner, projectId)
    : db.prepare('SELECT * FROM tasks WHERE owner_id IS ? ORDER BY rowid DESC').all(owner);
  return rows
    .filter((row) => (row.disposition || 'pending') !== 'cancelled' && row.status !== 'canceled')
    .map(mapTaskRow);
}

export function getTaskGraph(actor, taskId) {
  const db = ensureSqlite();
  return mapTaskRow(readTask(db, projectOwnerKey(actor), taskId));
}
