-- B1a 记住域：#46 遗忘衰减 + #47 记忆三档删除（与 JSON 记忆库字段对齐，SQLite memories 表为并列台账）。
-- type：'fact'（默认）| 'taboo'（不想再提→保留可恢复，永不衰减）；last_refreshed_at：最近刷新时间（ISO）；
-- decay：弱记忆衰减系数（NULL=不衰减）。taboo 行由应用层保证 decay 不生效。
ALTER TABLE memories ADD COLUMN type TEXT NOT NULL DEFAULT 'fact';
ALTER TABLE memories ADD COLUMN last_refreshed_at TEXT;
ALTER TABLE memories ADD COLUMN decay REAL;
