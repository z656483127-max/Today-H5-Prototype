-- Phase 1 持久化执行账本（2026-12-17，phase0-1-stability）：一次带外部副作用的操作一行。
-- 用途：beginOperation 先冻结请求身份（owner + idempotency_key 唯一 + request_hash / kind），再执行副作用；
--       completeOperation 落终态（succeeded / failed / unknown / cancelled）；结果未知保持 unknown，不自动重试。
-- 幂等：UNIQUE(owner_id, idempotency_key)；id 为全局主键（operationId；其他 owner 复用同一 id 拒绝且不泄漏原记录）。
-- 状态机：pending → succeeded | failed | unknown | cancelled；终态不可再改（重复同一终态幂等回原记录）。
-- 只由 server/tomorrow/execution/operationLedger.js 读写（L3）；不改动任何既有表，旧库升级只新增本表。
-- 回滚见 server/data/migrations/down/058_operation_ledger.down.sql（手工执行；migrate 只前滚）。
CREATE TABLE IF NOT EXISTS tomorrow_operation_ledger (
  id              TEXT PRIMARY KEY,
  owner_id        TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  kind            TEXT NOT NULL,
  request_hash    TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'failed', 'unknown', 'cancelled')),
  result_json     TEXT,
  error_code      TEXT,
  error_message   TEXT,
  attempts        INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  UNIQUE (owner_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_tomorrow_operation_ledger_owner_status
  ON tomorrow_operation_ledger(owner_id, status);
CREATE INDEX IF NOT EXISTS idx_tomorrow_operation_ledger_owner_updated
  ON tomorrow_operation_ledger(owner_id, updated_at);
