-- DOWN for 058_operation_ledger.sql（Phase 1 持久化执行账本，2026-12-17）。
-- 为什么不在 server/data/migrations/ 根目录：迁移器（server/store/sqlite.js#migrate）按文件名顺序执行
-- 目录下所有 *.sql，且不支持 down；把 .down.sql 放根目录会被当成新迁移在下次启动时执行（DROP 掉线上账本）。
-- 因此 down 放在不会被执行的 down/ 子目录，回滚时手工执行：
--   node -e "const{DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.env.STORE_DATA_DIR+'/app.sqlite');db.exec(require('fs').readFileSync('server/data/migrations/down/058_operation_ledger.down.sql','utf8'))"
-- 幂等：IF EXISTS；只触碰本域的表/索引/迁移登记行，不影响其它域。
-- 注意：回滚会丢失已记录的操作账本（含 unknown 待对账记录）；生产回滚前先备份 app.sqlite。
DROP INDEX IF EXISTS idx_tomorrow_operation_ledger_owner_updated;
DROP INDEX IF EXISTS idx_tomorrow_operation_ledger_owner_status;
DROP TABLE IF EXISTS tomorrow_operation_ledger;
-- 必须清迁移登记行，否则重启后迁移器认为 058 已应用、不会重建表（账本代码会查空表）。
DELETE FROM schema_migrations WHERE version = '058_operation_ledger.sql';
