-- EVIDENCE: OWN —— 期二：tasks 加 event_id 列（投影回填，施工任务书 §三）
-- 记忆/关系/日历/反馈是 JSON 域走 additive；任务在 sqlite，需加一列回填 eventId。
-- ALTER TABLE ADD COLUMN 兼容旧行（event_id 默认 NULL = 历史任务无事件源，如实标注不回填）。
ALTER TABLE tasks ADD COLUMN event_id TEXT;
CREATE INDEX IF NOT EXISTS idx_tasks_event ON tasks(event_id);
