-- EVIDENCE: A —— 字段来自实测响应
-- tasks: cloudprobe/tasks.json（8 条，taskType=background, outputFiles[], labels[]）
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  conversation_id TEXT,
  name TEXT NOT NULL,
  description TEXT,
  status TEXT,
  task_type TEXT,
  thread_id TEXT,
  labels_json TEXT,
  output_files_json TEXT,
  created_at TEXT
);
-- diaries: cloudprobe/diaries.json（10 条，date/title/diary/generatedAt）
CREATE TABLE IF NOT EXISTS diaries (
  date TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  diary TEXT NOT NULL,
  generated_at TEXT
);
-- memories: cloudprobe/memories-overview.json（memorySummary: type/state/fullContent/plainContent）
CREATE TABLE IF NOT EXISTS memories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  state TEXT,
  full_content TEXT,
  plain_content TEXT,
  updated_at TEXT
);
