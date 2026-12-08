-- EVIDENCE: OWN —— M05 三计数热度：observation / evidence / unique 分开记
-- 同一个源头被反复看到几次 → observation_count（recordEvent 幂等命中时 +1）
-- 有多少证据条目 → evidence_count；真有几个独立条目 → unique_count
-- （后两者由投影/举证侧写入，默认 1 = 事件自身即 1 份证据、1 个独立条目。）
ALTER TABLE tomorrow_events ADD COLUMN observation_count INTEGER NOT NULL DEFAULT 1;
ALTER TABLE tomorrow_events ADD COLUMN evidence_count    INTEGER NOT NULL DEFAULT 1;
ALTER TABLE tomorrow_events ADD COLUMN unique_count      INTEGER NOT NULL DEFAULT 1;
-- 热度榜读路径：按 actor 取 observation_count 降序（counts.js topObserved 用）
CREATE INDEX IF NOT EXISTS idx_tev_obs ON tomorrow_events(actor, observation_count DESC);
