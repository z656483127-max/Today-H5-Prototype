-- D1 文档实体化（2026-12-12，DSH）：把"无状态渲染产物"升级为"文档实体"。
-- 三层：Document（文档身份）→ DocumentVersion（版本快照）→ Artifact（内容寻址产物，存 generate/service 的 artifacts/，本表只存 hash）。
--
-- 为什么需要：
--   现状每次"改 PPT"都重新渲染成新文件（旧版同名并存、无历史），用户分不清版本——
--   文档需要"身份"（名字）和"生命周期"（版本），这是信息架构问题，不是存储问题。
--
-- 关键约束：
--   · 同标题只允许一个 active 文档（归档/删除不占位）→ 唯一索引 WHERE status='active'；
--   · 版本号单调递增，current_version 恒为最大版本（恢复 = append-only 生成 vN+1）；
--   · versions 表无 owner_id，owner 过滤靠 JOIN today_documents（查询层保证，见 entityStore）；
--   · 迁移映射表带 owner_key 维度（同内容 hash 跨 owner 可能相同，不能全局唯一）。
--
-- 本组表只由 server/tomorrow/documents/entityStore.js 读写（L3），开关 TOMORROW_DOC_ENTITY=0 时整体不读写。
-- 迁移器只正向执行；回滚见 server/data/migrations/down/056_document_entity.down.sql（手工执行）。

CREATE TABLE IF NOT EXISTS tomorrow_documents (
  doc_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  title TEXT NOT NULL,
  format TEXT NOT NULL CHECK (format IN ('pptx', 'docx', 'xlsx', 'pdf')),
  current_version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived', 'deleted')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tomorrow_documents_owner
  ON tomorrow_documents(owner_id, status, updated_at DESC);

-- 同标题只允许一个 active（归档/删除释放唯一位）
CREATE UNIQUE INDEX IF NOT EXISTS idx_tomorrow_documents_active_title
  ON tomorrow_documents(owner_id, title, format) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS tomorrow_document_versions (
  doc_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  artifact_hash TEXT NOT NULL,
  format TEXT NOT NULL CHECK (format IN ('pptx', 'docx', 'xlsx', 'pdf')),
  filename TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (doc_id, version),
  FOREIGN KEY (doc_id) REFERENCES tomorrow_documents(doc_id)
);

CREATE INDEX IF NOT EXISTS idx_tomorrow_document_versions_doc
  ON tomorrow_document_versions(doc_id, version DESC);

-- 迁移映射（旧 artifact → 文档版本；带 owner 维度，可重跑幂等）
CREATE TABLE IF NOT EXISTS tomorrow_document_migration (
  owner_key TEXT NOT NULL,
  artifact_hash TEXT NOT NULL,
  doc_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  migrated_at TEXT NOT NULL,
  PRIMARY KEY (owner_key, artifact_hash)
);
