-- A5 · 四哈希统一留痕（2026-12-02）
-- 事件写入时同事务落盘 {contentHash,parentHash,versionHash,auditHash}（fourHashes.computeFourHashes）。
-- 旧行 hashes_json 为 NULL：读取端不得因缺哈希拒绝事件（篡改识别归 fourHashes.verifyHashChain）。
ALTER TABLE tomorrow_events ADD COLUMN hashes_json TEXT;
