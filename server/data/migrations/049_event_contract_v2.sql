-- G3 ① 事件对象契约补齐（2026-12-11，g3/judgment-delivery）
-- Today 11_L5b §5.1「事件对象（23 字段）」的字段级对齐：全部为加性列，旧行保留 NULL/默认，
-- 读端按缺失归一（不把 NULL 当 0 条证据、不伪造 createdInWindow）。
-- 开关：TOMORROW_EVENT_CONTRACT_V2（默认 0）关闭时写入列全部为 NULL/0，行为逐字不变。
ALTER TABLE tomorrow_events ADD COLUMN trace_id TEXT;
ALTER TABLE tomorrow_events ADD COLUMN source_id TEXT;
ALTER TABLE tomorrow_events ADD COLUMN source_task_id TEXT;
ALTER TABLE tomorrow_events ADD COLUMN pipeline_version TEXT;
ALTER TABLE tomorrow_events ADD COLUMN source_set TEXT;
ALTER TABLE tomorrow_events ADD COLUMN source_definition_version TEXT;
ALTER TABLE tomorrow_events ADD COLUMN watermark_compatibility_key TEXT;
ALTER TABLE tomorrow_events ADD COLUMN phase TEXT;
ALTER TABLE tomorrow_events ADD COLUMN created_in_window INTEGER;
ALTER TABLE tomorrow_events ADD COLUMN evidences_json TEXT;
ALTER TABLE tomorrow_events ADD COLUMN router_json TEXT;
ALTER TABLE tomorrow_events ADD COLUMN merge_target_json TEXT;
ALTER TABLE tomorrow_events ADD COLUMN decision_task_ids_json TEXT;
ALTER TABLE tomorrow_events ADD COLUMN feedback_subject_id TEXT;
ALTER TABLE tomorrow_events ADD COLUMN feedback_json TEXT;
ALTER TABLE tomorrow_events ADD COLUMN importance_deferral_count INTEGER;
ALTER TABLE tomorrow_events ADD COLUMN importance_pending_since TEXT;
ALTER TABLE tomorrow_events ADD COLUMN importance_selection TEXT;

-- 候选事件（准入对象的 23 字段）：fact/evidences/freshUntil 已在 041，其余按契约补齐。
ALTER TABLE tomorrow_admission_candidates ADD COLUMN trace_id TEXT;
ALTER TABLE tomorrow_admission_candidates ADD COLUMN source_task_id TEXT;
ALTER TABLE tomorrow_admission_candidates ADD COLUMN pipeline_version TEXT;
ALTER TABLE tomorrow_admission_candidates ADD COLUMN source_set TEXT;
ALTER TABLE tomorrow_admission_candidates ADD COLUMN source_definition_version TEXT;
ALTER TABLE tomorrow_admission_candidates ADD COLUMN watermark_compatibility_key TEXT;
ALTER TABLE tomorrow_admission_candidates ADD COLUMN phase TEXT;
ALTER TABLE tomorrow_admission_candidates ADD COLUMN identity_key TEXT;
ALTER TABLE tomorrow_admission_candidates ADD COLUMN created_at TEXT;
ALTER TABLE tomorrow_admission_candidates ADD COLUMN created_in_window INTEGER;
ALTER TABLE tomorrow_admission_candidates ADD COLUMN merge_target_json TEXT;
ALTER TABLE tomorrow_admission_candidates ADD COLUMN decision_task_ids_json TEXT;
ALTER TABLE tomorrow_admission_candidates ADD COLUMN router_json TEXT;
ALTER TABLE tomorrow_admission_candidates ADD COLUMN feedback_subject_id TEXT;
ALTER TABLE tomorrow_admission_candidates ADD COLUMN feedback_json TEXT;
ALTER TABLE tomorrow_admission_candidates ADD COLUMN importance_deferral_count INTEGER;
ALTER TABLE tomorrow_admission_candidates ADD COLUMN importance_pending_since TEXT;

-- router{route,reasonCode,confidence}：route 仍以 lane 为准；这里补 confidence 与显式状态列。
ALTER TABLE tomorrow_candidate_routes ADD COLUMN confidence REAL;
ALTER TABLE tomorrow_candidate_routes ADD COLUMN routing_outcome TEXT;
ALTER TABLE tomorrow_candidate_routes ADD COLUMN admission_state TEXT;
ALTER TABLE tomorrow_candidate_routes ADD COLUMN state_updated_at TEXT;

CREATE INDEX IF NOT EXISTS idx_admission_actor_created ON tomorrow_admission_candidates(actor, created_at);
CREATE INDEX IF NOT EXISTS idx_candidate_routes_actor_state ON tomorrow_candidate_routes(actor, admission_state);
