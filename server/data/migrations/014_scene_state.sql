-- EVIDENCE: OWN —— B1a #38 场景判定状态表（规则版演示通道）。
-- 与 server/tomorrow/sceneContext.js 的 JSON 域 scene-state 并存：本表为后续 SQLite 统一落库预留，
-- 当前运行时读写走 JSON 域（sceneContext.createSceneStore），迁移仅建表不搬数据。
CREATE TABLE IF NOT EXISTS scene_state (
  actor TEXT PRIMARY KEY,
  scene TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
