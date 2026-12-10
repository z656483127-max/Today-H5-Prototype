-- G1 调度与心跳（2026-12-11）：分钟级打捆建议 + 天级调阈快照。
-- 写入端：server/tomorrow/bundleLoop.js（只写建议，不推送）/ server/tomorrow/thresholdTune.js（影子，开关打开才生效）。
-- 读取一律经 StorePort（server/store/sqlite.js | json.js 的 loopArtifacts 面），本表由 sqlite migrate 自动应用。
CREATE TABLE IF NOT EXISTS loop_bundles (
  bundle_id       TEXT PRIMARY KEY,              -- 稳定 id：actor + 捆 key + 事件 id 集合
  actor           TEXT NOT NULL,
  bundle_key      TEXT NOT NULL,                 -- 人物名或主题（bundlePlan 的 key）
  person          TEXT NOT NULL DEFAULT '',
  topic           TEXT NOT NULL DEFAULT '',
  event_count     INTEGER NOT NULL,              -- 本捆覆盖的事件条数
  channels_json   TEXT NOT NULL DEFAULT '[]',
  relation_reason TEXT NOT NULL DEFAULT '',
  note            TEXT NOT NULL DEFAULT '',      -- bundlePlan 的 note（人话说明）
  window_start    TEXT NOT NULL,                 -- 24h 打捆窗口起点（ISO）
  window_end      TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  run_id          TEXT NOT NULL DEFAULT '',
  mode            TEXT NOT NULL DEFAULT 'suggestion' CHECK (mode IN ('suggestion'))
);
CREATE INDEX IF NOT EXISTS idx_loop_bundles_actor ON loop_bundles(actor, created_at DESC);

-- 已打捆事件：下一次只处理还没进过任何建议的事件（pending 口径）。
CREATE TABLE IF NOT EXISTS loop_bundle_events (
  bundle_id TEXT NOT NULL REFERENCES loop_bundles(bundle_id) ON DELETE CASCADE,
  actor     TEXT NOT NULL,
  event_id  TEXT NOT NULL,
  PRIMARY KEY (bundle_id, event_id)
);
CREATE INDEX IF NOT EXISTS idx_loop_bundle_events_actor_event ON loop_bundle_events(actor, event_id);

-- 天级调阈快照：每人每天一条；shadow=1 只算不生效，applied=1 才被读端采用。
CREATE TABLE IF NOT EXISTS threshold_snapshots (
  snapshot_id     TEXT PRIMARY KEY,
  actor           TEXT NOT NULL,
  day             TEXT NOT NULL,                 -- 本地日历日 YYYY-MM-DD
  shadow          INTEGER NOT NULL DEFAULT 1,
  applied         INTEGER NOT NULL DEFAULT 0,
  thresholds_json TEXT NOT NULL,
  signals_json    TEXT NOT NULL DEFAULT '{}',    -- 反馈依据（打扰预算/口味/时机），便于复核
  created_at      TEXT NOT NULL,
  applied_at      TEXT,
  run_id          TEXT NOT NULL DEFAULT '',
  UNIQUE(actor, day)
);
CREATE INDEX IF NOT EXISTS idx_threshold_snapshots_day ON threshold_snapshots(day);
CREATE INDEX IF NOT EXISTS idx_threshold_snapshots_actor_applied ON threshold_snapshots(actor, applied, day DESC);
