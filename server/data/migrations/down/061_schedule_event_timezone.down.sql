-- DOWN for 061_schedule_event_timezone.sql（Phase 1.5B 日程时区持久化，2026-12-17）。
-- 为什么不在 server/data/migrations/ 根目录：迁移器（server/store/sqlite.js#migrate）按文件名顺序执行
-- 目录下所有 *.sql 且不支持 down；.down.sql 放根目录会被当正向迁移执行（把线上 time_zone 列删掉）。
-- 因此 down 放在不会被自动执行的 down/ 子目录，回滚时手工执行：
--   node -e "const{DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.env.STORE_DATA_DIR+'/app.sqlite');db.exec(require('fs').readFileSync('server/data/migrations/down/061_schedule_event_timezone.down.sql','utf8'))"
--
-- 原子性：全部步骤包在单个 BEGIN; … COMMIT; 中（SQLite 的 DDL 可事务化）。任何一步失败都不会留下
-- 「time_zone 列已删但登记行仍在 / 登记行已清但列仍在」这类半回滚状态：失败时事务保持未提交，
-- 调用方在同一连接执行 ROLLBACK（或直接关闭连接，未提交事务自动回滚）即可完全恢复；恢复后重跑本脚本即可。
-- 不要在多语句中间自行 COMMIT，也不要把本脚本包进外层事务。
--
-- 整体回滚顺序（Lead 文档口径）：061（本文件）→ 060 → 059 → 058；本 down 只回滚 061。
-- 依赖说明：060 的触发器只引用 NEW.version / NEW.operation_id / NEW.operation_action，不引用 time_zone，
-- 因此删 time_zone 列无需先 DROP TRIGGER；060 的表/列/触发器保持原样（由 060 down 负责）。
-- 注意：
--   · drop 列需 SQLite >= 3.35（ALTER TABLE DROP COLUMN；Node 24 内置 node:sqlite 满足）。
--   · 本 down 非幂等（SQLite 无 DROP COLUMN IF EXISTS，同 059 / 060）：只在确认 time_zone 列仍存在时执行一次。
--   · 回滚会丢失每个日程已持久化的时区（重新应用 061 后全部行回到默认 'Asia/Shanghai'）；日程行本身保留。
--     线上回滚前先停写并备份 app.sqlite。
--   · 必须清迁移登记行，否则重启后迁移器认为 061 已应用、不会重建 time_zone 列。
BEGIN;
ALTER TABLE tomorrow_schedule_events DROP COLUMN time_zone;
DELETE FROM schema_migrations WHERE version = '061_schedule_event_timezone.sql';
COMMIT;
