-- DOWN for 055_review_reports.sql（P1 复盘/统计，2026-12-12）。
-- 为什么不在 server/data/migrations/ 根目录：迁移器（server/store/sqlite.js#migrate）按文件名顺序执行
-- 目录下所有 *.sql，且不支持 down；把 .down.sql 放根目录会被当成新迁移在下次启动时执行（DROP 掉线上表）。
-- 因此 down 放在不会被执行的 down/ 子目录，回滚时手工执行：
--   node -e "const{DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.env.STORE_DATA_DIR+'/app.sqlite');db.exec(require('fs').readFileSync('server/data/migrations/down/055_review_reports.down.sql','utf8'))"
-- 幂等：IF EXISTS；不触碰其它域的表。
DROP INDEX IF EXISTS idx_tomorrow_review_reports_owner;
DROP TABLE IF EXISTS tomorrow_review_reports;
