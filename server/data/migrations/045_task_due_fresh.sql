-- A2 主动涌现式呈现（M3/O10）：任务行级到期时间与时效字段。
-- 契约（ds-post-proactive.test.mjs 文件头）：store.tasks.update(id, patch) 必须在 json 与 sqlite
-- 双后端持久化并可由 get/list 回读 dueAt / freshUntil（有限数字 epoch ms 或 null）。
ALTER TABLE tasks ADD COLUMN due_at INTEGER;
ALTER TABLE tasks ADD COLUMN fresh_until INTEGER;
