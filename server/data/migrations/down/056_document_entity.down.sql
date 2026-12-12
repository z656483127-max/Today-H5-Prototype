-- DOWN for 056_document_entity.sql（D1 文档实体化，2026-12-12）。
-- 为什么不在 server/data/migrations/ 根目录：迁移器（server/store/sqlite.js#migrate）按文件名顺序执行
-- 目录下所有 *.sql，且不支持 down；把 .down.sql 放根目录会被当成新迁移在下次启动时执行（DROP 掉线上表）。
-- 因此 down 放在不会被执行的 down/ 子目录，回滚时手工执行：
--   node -e "const{DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.env.STORE_DATA_DIR+'/app.sqlite');db.exec(require('fs').readFileSync('server/data/migrations/down/056_document_entity.down.sql','utf8'))"
-- 幂等：IF EXISTS；不触碰其它域的表。依赖倒序：先 versions/migration，再 documents 的索引/表。
DROP TABLE IF EXISTS tomorrow_document_migration;
DROP INDEX IF EXISTS idx_tomorrow_document_versions_doc;
DROP TABLE IF EXISTS tomorrow_document_versions;
DROP INDEX IF EXISTS idx_tomorrow_documents_active_title;
DROP INDEX IF EXISTS idx_tomorrow_documents_owner;
DROP TABLE IF EXISTS tomorrow_documents;
-- P1-4：must 清迁移登记行，否则重启后迁移器认为 056 已应用、不会重建表（实体代码会查空表）
DELETE FROM schema_migrations WHERE version = '056_document_entity.sql';
