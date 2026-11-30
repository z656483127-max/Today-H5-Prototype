-- EVIDENCE: OWN —— 中间层源头事件表（定稿《宪法与架构定稿》§3.6/§3.7，2026-11-30）
-- 与 legacy events 表分离：那张表是 fixture 种子（ingestEvents 冷启注入），不装真实事件。
-- 红线 5：平时只追加；显式真删 = text 置 NULL + 留删除记录（墓碑 deleted_at），投影据此级联删除。
-- channel 语义 = 写入口/来源类型（10 值，定稿 §一③）；events.channel 与 tags.origin.channel 同一枚举。
CREATE TABLE IF NOT EXISTS tomorrow_events (
  event_id      TEXT PRIMARY KEY,              -- 'evt-' + sha256('evt|'+actor+'|'+identityKey)[:16]
  actor         TEXT NOT NULL,
  identity_key  TEXT NOT NULL,                 -- 同一件事的判定键（identity.js，含规则 5）
  channel       TEXT NOT NULL CHECK (channel IN ('chat','voice','plan','memory','taboo','calendar','relation','feedback','insight','system')),
  occurred_at   TEXT NOT NULL,                 -- 事情发生的时间（用户所指）
  recorded_at   TEXT NOT NULL,                 -- 系统记下的时间（照见"总在事后才想起"用两者差）
  text          TEXT,                          -- 原文（真删时置 NULL）
  tags_json     TEXT NOT NULL DEFAULT '{}',    -- 9 维标签 {T1..T9}，每维 {value, why, source}
  depth         TEXT NOT NULL CHECK (depth IN ('deep','mid','shallow')),
  supersedes    TEXT,                          -- 版本链/细化链接：本条取代的旧 event_id
  deleted_at    TEXT,                          -- 墓碑：非空 = 已真删，text 已清空
  delete_reason TEXT,                          -- 'user_explicit' | 'cascade'
  revision      INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_tev_actor_time   ON tomorrow_events(actor, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_tev_identity     ON tomorrow_events(actor, identity_key);
CREATE INDEX IF NOT EXISTS idx_tev_channel      ON tomorrow_events(actor, channel, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_tev_supersedes   ON tomorrow_events(supersedes);

-- 投影登记：哪条事件投到了哪里（级联删除与"改源头投影自动跟"的依据）
CREATE TABLE IF NOT EXISTS tomorrow_projections (
  event_id    TEXT NOT NULL,
  target      TEXT NOT NULL CHECK (target IN ('memory','relation','task','calendar','taboo','judgment','insight','state')),
  target_id   TEXT NOT NULL,                   -- factId / edgeId / taskId / entryId …
  created_at  TEXT NOT NULL,
  removed_at  TEXT,                            -- 级联删除时间
  PRIMARY KEY (event_id, target, target_id)
);
CREATE INDEX IF NOT EXISTS idx_tproj_target ON tomorrow_projections(target, target_id);
