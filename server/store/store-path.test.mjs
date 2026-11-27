import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

test('F5 json 后端注入 STORE_DATA_DIR（写临时目录，不碰 cwd/data）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'json-path-'));
  process.env.STORE_DATA_DIR = dir;
  process.env.STORE_BACKEND = 'json';
  const { jsonStore } = await import('../store/json.js');
  jsonStore.briefs.list(); // 触发 seedIfEmpty → 写入 app.db.json
  assert.ok(fs.existsSync(path.join(dir, 'app.db.json')), 'JSON 写到注入目录，而非 cwd/data');
});
