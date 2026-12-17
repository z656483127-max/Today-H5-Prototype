-- Phase 1 日历/提醒确定性内核（2026-12-17，phase0-1-stability）：日程乐观锁版本列。
-- 用途：tomorrow_schedule_events.version 作为内容/状态权威版本（create 默认 1；成功 update / soft delete 各 +1），
--       calendarKernel 的 update / cancel 在写入前核对 expectedVersion，陈旧版本返回 version_conflict 409。
-- 兼容：仅新增可空默认值的列，旧行自动取 1；旧库（只应用过 001–058）升级时由 migrate() 自动补本迁移；
--       手工建表缺 version 列的旧测试/旧路径：eventView 读取 row.version || 1，eventStore 仅在列存在时才读写 version。
-- 注意：SQLite 的 ALTER TABLE ADD COLUMN 不支持 IF NOT EXISTS；本文件只在 schema_migrations 未登记本版本时执行一次。
-- 回滚见 server/data/migrations/down/059_schedule_event_version.down.sql（手工执行；migrate 只前滚）。
ALTER TABLE tomorrow_schedule_events ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
