-- P0 任务系统（2026-12-12，dsh/feature-p0-task-board）：项目实体 + 父子任务 + 优先级 + 标签 + 依赖 + 看板列。
-- 对齐 Today 的 project / task 组织结构：项目是任务的归属维度（不是新任务类型），
-- 父子任务用 parent_id 自引用；depends_on_json 存任务 id 数组，环检测在应用事务内做（见 contracts/taskBoard.js）。
-- board_status 是用户可见看板列轴（todo/in_progress/done），与执行轴 status、处置轴 disposition 分离：
--   进 done 列同时把 disposition 置 done，出 done 列恢复 pending；这是用户处置动作，不改 worker 执行轴。
-- 开关：TOMORROW_TASK_BOARD（默认 1，=0 关闭项目/看板端点）。
CREATE TABLE IF NOT EXISTS tomorrow_projects (
  id TEXT PRIMARY KEY,
  owner_id TEXT,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#5B8DEF',
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tomorrow_projects_owner ON tomorrow_projects(owner_id, status);

ALTER TABLE tasks ADD COLUMN project_id TEXT;
ALTER TABLE tasks ADD COLUMN parent_id TEXT;
ALTER TABLE tasks ADD COLUMN priority TEXT;
ALTER TABLE tasks ADD COLUMN tags_json TEXT;
ALTER TABLE tasks ADD COLUMN depends_on_json TEXT;
ALTER TABLE tasks ADD COLUMN board_status TEXT NOT NULL DEFAULT 'todo';
ALTER TABLE tasks ADD COLUMN board_order INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_tasks_owner_board ON tasks(owner_id, board_status);
CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id);

-- down（人工回滚，不由 migrate 执行）：
--   ALTER TABLE tasks DROP COLUMN board_order;
--   ALTER TABLE tasks DROP COLUMN board_status;
--   ALTER TABLE tasks DROP COLUMN depends_on_json;
--   ALTER TABLE tasks DROP COLUMN tags_json;
--   ALTER TABLE tasks DROP COLUMN priority;
--   ALTER TABLE tasks DROP COLUMN parent_id;
--   ALTER TABLE tasks DROP COLUMN project_id;
--   DROP INDEX IF EXISTS idx_tasks_project;
--   DROP INDEX IF EXISTS idx_tasks_owner_board;
--   DROP TABLE IF EXISTS tomorrow_projects;
--   DROP INDEX IF EXISTS idx_tomorrow_projects_owner;
--   DELETE FROM schema_migrations WHERE version = '052_task_projects_board.sql';
