-- Phase 1.5A 原子操作凭证 + 独立核实记录（2026-12-17，phase0-1-stability）。
--
-- 1) 给 tomorrow_schedule_events 增加 last-write provenance 列：
--      operation_id     = 最近一次业务写入所属的 operationId（legacy 写入保持 NULL）
--      operation_action = 该次写入的动作：create | update | cancel
--    仅新增可空列，旧行保持 NULL，不影响任何既有读写/索引/视图。
--
-- 2) tomorrow_calendar_operation_effects：operationId → 真实业务实体的原子凭证（一操作一行，只增不改）。
--    · 由本迁移的 AFTER INSERT / AFTER UPDATE OF operation_id 触发器在「业务写同一条 SQL / 同一事务」内自动写入；
--      业务事务回滚时 effect 一并回滚；业务事务提交后 effect 必然已存在（独立证据，不依赖 ledger 状态或口头回执）。
--    · INSERT OR IGNORE：同一 operationId 只保留第一次生效的凭证（重复写/重放不覆盖）；operation_id 全局主键。
--    · 仅在 NEW.operation_id 非空 且 NEW.operation_action ∈ (create, update, cancel) 时生成；
--      legacy 写入（operation_id 为 NULL/空，或 action 缺失/非法）不生成任何 effect。
--    · entity_id = NEW.id；action = NEW.operation_action；
--      resulting_version = COALESCE(NEW.version, 1)（version 由 059 提供，旧行/缺省按 1）；
--      created_at = NEW.updated_at。
--    · 注意：AFTER UPDATE OF operation_id 只在 UPDATE 的 SET 列表包含 operation_id 时触发；
--      业务侧带 provenance 的 UPDATE / 软删取消必须在同一语句内同时 SET operation_id 与 operation_action
--      （取消：deleted_at + updated_at + version + operation_id + operation_action='cancel'；更新同理并 version+1）。
--
-- 3) tomorrow_operation_verifications：UNKNOWN 之后的独立核实记录（与 058 账本分离；不改写 ledger 的 unknown 终态）。
--    · operation_id PK（对应本 owner 的账本记录；写入前由 operationLedger.saveOperationVerification 校验存在性/owner）。
--    · verdict ∈ confirmed_committed | confirmed_not_committed；owner_id 用于隔离；evidence_json 为可序列化 JSON 文本。
--    · 同一 operation 重复核实由 API 覆盖为最新一条（最新核实为准）。
--
-- 只由 server/tomorrow/execution/operationLedger.js（核实记录 API）与 tomorrow_schedule_events 的写路径使用。
-- 回滚见 server/data/migrations/down/060_operation_effects.down.sql（手工执行；migrate 只前滚）。
-- 注意：SQLite 的 ALTER TABLE ADD COLUMN / DROP COLUMN 无 IF [NOT] EXISTS；本文件仅在 schema_migrations 未登记时执行一次。
ALTER TABLE tomorrow_schedule_events ADD COLUMN operation_id TEXT;
ALTER TABLE tomorrow_schedule_events ADD COLUMN operation_action TEXT;

CREATE TABLE IF NOT EXISTS tomorrow_calendar_operation_effects (
  operation_id      TEXT PRIMARY KEY,
  entity_id         TEXT NOT NULL,
  action            TEXT NOT NULL CHECK (action IN ('create', 'update', 'cancel')),
  resulting_version INTEGER NOT NULL,
  created_at        TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tomorrow_calendar_operation_effects_entity
  ON tomorrow_calendar_operation_effects(entity_id, created_at);

CREATE TRIGGER IF NOT EXISTS trg_tomorrow_schedule_events_effect_insert
AFTER INSERT ON tomorrow_schedule_events
WHEN NEW.operation_id IS NOT NULL
  AND trim(NEW.operation_id) <> ''
  AND NEW.operation_action IN ('create', 'update', 'cancel')
BEGIN
  INSERT OR IGNORE INTO tomorrow_calendar_operation_effects
    (operation_id, entity_id, action, resulting_version, created_at)
  VALUES
    (NEW.operation_id, NEW.id, NEW.operation_action, COALESCE(NEW.version, 1), NEW.updated_at);
END;

CREATE TRIGGER IF NOT EXISTS trg_tomorrow_schedule_events_effect_update
AFTER UPDATE OF operation_id ON tomorrow_schedule_events
WHEN NEW.operation_id IS NOT NULL
  AND trim(NEW.operation_id) <> ''
  AND NEW.operation_action IN ('create', 'update', 'cancel')
BEGIN
  INSERT OR IGNORE INTO tomorrow_calendar_operation_effects
    (operation_id, entity_id, action, resulting_version, created_at)
  VALUES
    (NEW.operation_id, NEW.id, NEW.operation_action, COALESCE(NEW.version, 1), NEW.updated_at);
END;

CREATE TABLE IF NOT EXISTS tomorrow_operation_verifications (
  operation_id      TEXT PRIMARY KEY,
  owner_id          TEXT NOT NULL,
  verdict           TEXT NOT NULL CHECK (verdict IN ('confirmed_committed', 'confirmed_not_committed')),
  entity_id         TEXT,
  resulting_version INTEGER,
  current_state     TEXT,
  current_version   INTEGER,
  verified_at       TEXT NOT NULL,
  evidence_json     TEXT NOT NULL
);
