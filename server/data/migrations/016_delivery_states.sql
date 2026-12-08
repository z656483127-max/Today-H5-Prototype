-- EVIDENCE: OWN —— B1b #51 九态投递状态表（规则版演示通道）。
-- 运行时读写走 JSON 域（server/tomorrow/deliveryStates.js createDeliveryStore；与 014 场景状态同模式），
-- 本表为后续 SQLite 统一落库预留：九态 push/no_delivery/deferred_dnd/suppressed/pending/quarantined/
-- canceled/not_run/unknown + 正交形态列 form（第二维，不参与状态枚举）。
CREATE TABLE IF NOT EXISTS delivery_states (
  actor TEXT NOT NULL,
  task_id TEXT NOT NULL,
  state TEXT NOT NULL,
  form TEXT,
  label TEXT,
  reason TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (actor, task_id)
);
