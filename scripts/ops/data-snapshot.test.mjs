// 回滚演练快照工具：只读、按 owner 统计、不输出正文；同一份数据两次快照一致，数据变了哈希就变。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./data-snapshot.mjs', import.meta.url)); // Windows 上 URL.pathname 会多出盘符前缀
const run = (dir, owner) => JSON.parse(execFileSync(process.execPath, ['--no-warnings', SCRIPT, '--data-dir', dir, '--owner', owner], { encoding: 'utf8' }));

test('按 owner 统计 SQLite 表和 JSON 文件；不输出正文；数据不变时两次一致，变了就不同', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snap-'));
  const db = new DatabaseSync(path.join(dir, 'app.sqlite'));
  db.exec("CREATE TABLE events (id TEXT, owner_id TEXT, title TEXT); INSERT INTO events VALUES ('e1','qa','交电费私密标题'),('e2','qa','x'),('e3','other','y');");
  db.close();
  fs.writeFileSync(path.join(dir, 'memory.json'), JSON.stringify({ version: 1, facts: [{ factId: 'f1', actor: 'qa', text: '他不吃辣' }, { factId: 'f2', actor: 'other', text: 'z' }] }));
  const a = run(dir, 'qa');
  assert.equal(a.sources['app.sqlite'].events.rows, 2);
  assert.equal(a.sources['memory.json'].facts.rows, 1);
  const text = JSON.stringify(a);
  assert.ok(!/交电费|不吃辣|qa/.test(text.replace(a.owner, '')), '不含正文，owner 只给哈希');
  const b = run(dir, 'qa');
  assert.deepEqual(b.sources, a.sources, '数据不变：快照一致');
  const db2 = new DatabaseSync(path.join(dir, 'app.sqlite'));
  db2.exec("DELETE FROM events WHERE id='e2'"); db2.close();
  const c = run(dir, 'qa');
  assert.equal(c.sources['app.sqlite'].events.rows, 1);
  assert.notEqual(c.sources['app.sqlite'].events.ids, a.sources['app.sqlite'].events.ids);
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows */ }
});
