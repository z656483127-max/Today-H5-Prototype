-- R7.1 P0-1 写侧来源：scheduleEvents 真实来源/锚点列（仅新增可空列；旧行保持 NULL）。
ALTER TABLE tomorrow_schedule_events ADD COLUMN source_kind TEXT;
ALTER TABLE tomorrow_schedule_events ADD COLUMN source_basis TEXT;
ALTER TABLE tomorrow_schedule_events ADD COLUMN source_conversation_id TEXT;
ALTER TABLE tomorrow_schedule_events ADD COLUMN source_message_id TEXT;
ALTER TABLE tomorrow_schedule_events ADD COLUMN source_turn_id TEXT;
ALTER TABLE tomorrow_schedule_events ADD COLUMN task_id TEXT;
ALTER TABLE tomorrow_schedule_events ADD COLUMN project_id TEXT;
ALTER TABLE tomorrow_schedule_events ADD COLUMN event_id TEXT;
