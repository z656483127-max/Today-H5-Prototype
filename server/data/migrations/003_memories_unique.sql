-- EVIDENCE: A —— memories 结构来自实测；此迁移仅做幂等约束
DELETE FROM memories WHERE id NOT IN (SELECT MIN(id) FROM memories GROUP BY kind, full_content);
CREATE UNIQUE INDEX IF NOT EXISTS ux_memories_kind_content ON memories(kind, full_content);
