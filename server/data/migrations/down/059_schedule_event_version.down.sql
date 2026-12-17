-- DOWN for 059_schedule_event_version.sql（Phase 1 日程乐观锁版本列，2026-12-17）。
-- 为什么不在 server/data/migrations/ 根目录：迁移器（server/store/sqlite.js#migrate）按文件名顺序执行
-- 目录下所有 *.sql 且不支持 down；.down.sql 放根目录会被当正向迁移执行（把线上 version 列删掉）。
-- 因此 down 放在不会被自动执行的 down/ 子目录，回滚时手工执行：
--   node -e "const{DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.env.STORE_DATA_DIR+'/app.sqlite');db.exec(require('fs').readFileSync('server/data/migrations/down/059_schedule_event_version.down.sql','utf8'))"
-- 注意：
--   · 需 SQLite >= 3.35（ALTER TABLE DROP COLUMN；Node 24 内置 node:sqlite 满足）。
--   · 回滚会丢失全部日程的版本号（重新应用 059 后所有行回到 1），且新内核的 expectedVersion 乐观锁在此表上不可用；
--     线上回滚前先停写并备份 app.sqlite。
--   · 非幂等（SQLite 无 DROP COLUMN IF EXISTS）：只在确认列仍存在时执行一次。
--   · 必须清迁移登记行，否则重启后迁移器认为 059 已应用、不会重建列。
ALTER TABLE tomorrow_schedule_events DROP COLUMN version;
DELETE FROM schema_migrations WHERE version = '059_schedule_event_version.sql';
