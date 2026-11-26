ALTER TABLE widgets ADD COLUMN source TEXT NOT NULL DEFAULT 'generated';
CREATE INDEX IF NOT EXISTS idx_widgets_source ON widgets(source);
