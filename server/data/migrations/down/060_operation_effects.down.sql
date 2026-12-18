-- DOWN for 060_operation_effects.sql（Phase 1.5A 原子操作凭证 + 核实记录，2026-12-17）。
-- 为什么不在 server/data/migrations/ 根目录：迁移器（server/store/sqlite.js#migrate）按文件名顺序执行
-- 目录下所有 *.sql 且不支持 down；.down.sql 放根目录会被当正向迁移执行（把线上列/触发器/凭证表删掉）。
-- 因此 down 放在不会被自动执行的 down/ 子目录，回滚时手工执行：
--   node -e "const{DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.env.STORE_DATA_DIR+'/app.sqlite');db.exec(require('fs').readFileSync('server/data/migrations/down/060_operation_effects.down.sql','utf8'))"
--
-- 原子性（复审 B5：整段事务化）：
--   全部步骤包在单个 BEGIN; … COMMIT; 中（SQLite 的 DDL 可事务化）。任何一步失败都不会留下
--   「effect 表已删但 provenance 列仍在 / 触发器已删但表仍在 / 列已删但登记行仍在」这类半回滚状态：
--   失败时事务保持未提交，调用方在同一连接执行 ROLLBACK（或直接关闭连接，未提交事务自动回滚）即可完全恢复；
--   恢复后重跑本脚本即可。不要在多语句中间自行 COMMIT，也不要把本脚本包进外层事务。
--
-- 注意：
--   · 必须先 DROP TRIGGER 再 DROP COLUMN：SQLite 不允许删除仍被触发器引用的列（NEW.version/NEW.operation_id/...）。
--   · drop 列需 SQLite >= 3.35（ALTER TABLE DROP COLUMN；Node 24 内置 node:sqlite 满足）。
--   · 本 down 非幂等（SQLite 无 DROP COLUMN IF EXISTS；同 059）：只在确认 operation_id 列仍存在时执行一次。
--     若因注入的依赖对象等外部原因失败并 ROLLBACK，原状态完整保留，可修复后重跑。
--   · 回滚会永久删除全部操作凭证（tomorrow_calendar_operation_effects）与核实记录（tomorrow_operation_verifications），
--     并移除日程行的 last-write provenance 列；日程行本身保留。线上回滚前先停写并备份 app.sqlite。
--   · 必须清迁移登记行，否则重启后迁移器认为 060 已应用、不会重建列/表/触发器。
--   · 顺序（固定）：BEGIN → 先触发器 → 索引 → 凭证表 → 核实表 → 删 operation_action 列 → 删 operation_id 列 →
--     清 060 登记 → COMMIT。触发器删除必须在删列之前；登记行删除必须最后（与 COMMIT 同一事务）。
BEGIN;
DROP TRIGGER IF EXISTS trg_tomorrow_schedule_events_effect_insert;
DROP TRIGGER IF EXISTS trg_tomorrow_schedule_events_effect_update;
DROP INDEX IF EXISTS idx_tomorrow_calendar_operation_effects_entity;
DROP TABLE IF EXISTS tomorrow_calendar_operation_effects;
DROP TABLE IF EXISTS tomorrow_operation_verifications;
ALTER TABLE tomorrow_schedule_events DROP COLUMN operation_action;
ALTER TABLE tomorrow_schedule_events DROP COLUMN operation_id;
DELETE FROM schema_migrations WHERE version = '060_operation_effects.sql';
COMMIT;
