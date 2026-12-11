-- G3 ②③ 投递结果 + 重要度延迟账（2026-12-11，g3/judgment-delivery）
-- 复用 016 预留的 delivery_states 表（原注释即「九态投递状态 + 形态列」），只做加性列：
--   · state 仍是 Today 九态 actOutcome（push/no_delivery/deferred_dnd/suppressed/pending/
--     quarantined/canceled/not_run/unknown）；
--   · 同一行兼作「重要度二分 + 延迟记账」：importance / selection / deferral_count / pending_since；
--   · 开关关闭时不读写该表，016 原有 JSON 运行口径（deliveryStates.createDeliveryStore）不变。
-- 开关：TOMORROW_DELIVERY_OUTCOME_JOURNAL、TOMORROW_IMPORTANCE_LEDGER。
ALTER TABLE delivery_states ADD COLUMN item_kind TEXT;
ALTER TABLE delivery_states ADD COLUMN decision TEXT;
ALTER TABLE delivery_states ADD COLUMN importance TEXT;
ALTER TABLE delivery_states ADD COLUMN selection TEXT;
ALTER TABLE delivery_states ADD COLUMN deferral_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE delivery_states ADD COLUMN pending_since TEXT;
ALTER TABLE delivery_states ADD COLUMN reason_code TEXT;
ALTER TABLE delivery_states ADD COLUMN route_json TEXT;
ALTER TABLE delivery_states ADD COLUMN day_key TEXT;
ALTER TABLE delivery_states ADD COLUMN source TEXT;
ALTER TABLE delivery_states ADD COLUMN delivery_id TEXT;
ALTER TABLE delivery_states ADD COLUMN meta_json TEXT;
ALTER TABLE delivery_states ADD COLUMN created_at TEXT;

CREATE INDEX IF NOT EXISTS idx_delivery_states_day ON delivery_states(day_key, state);
CREATE INDEX IF NOT EXISTS idx_delivery_states_actor_selection ON delivery_states(actor, selection);
