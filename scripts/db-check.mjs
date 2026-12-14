// 用法: node scripts/db-check.mjs
// 断言 SQLite 已建表并种入 A 级 fixture 数据；失败退出码 1。
import fs from 'node:fs';
import path from 'node:path';
// 与 server/store 同口径：STORE_DATA_DIR 优先，回退 cwd/data（否则从仓库根跑会校验到错误的 dev 库）。
const p = path.join(process.env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'app.sqlite');
if (!fs.existsSync(p)) {
  // fresh-clone：按运行期方式初始化（connect→migrate→seed），再校验
  const { sqliteStore } = await import('../server/store/sqlite.js');
  sqliteStore.briefs.list();
}
const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
const db = new DatabaseSync(p);
const q = (sql) => db.prepare(sql).get().c;
const checks = {
  batches: q('SELECT COUNT(*) AS c FROM batches'),
  widgets: q('SELECT COUNT(*) AS c FROM widgets'),
  briefs: q('SELECT COUNT(*) AS c FROM briefs'),
  preferences: q('SELECT COUNT(*) AS c FROM brief_preferences'),
  flags: q('SELECT COUNT(*) AS c FROM feature_flags'),
  migrations: q('SELECT COUNT(*) AS c FROM schema_migrations'),
  events: q('SELECT COUNT(*) AS c FROM events'),
  historyWidgets: q("SELECT COUNT(*) AS c FROM widgets WHERE source='history'"),
  generatedWidgets: q("SELECT COUNT(*) AS c FROM widgets WHERE source='generated'"),
  tasks: q('SELECT COUNT(*) AS c FROM tasks'),
  diaries: q('SELECT COUNT(*) AS c FROM diaries'),
  memories: q('SELECT COUNT(*) AS c FROM memories'),
};
console.log(JSON.stringify(checks));
const ok = checks.batches >= 10 && checks.widgets >= 44 && checks.briefs === 2 && checks.preferences === 2 && checks.migrations >= 4 && checks.tasks >= 8 && checks.diaries >= 10 && checks.memories >= 1 && checks.events >= 21 && checks.historyWidgets === 44;
console.log(ok ? 'PASS db-check' : 'FAIL db-check');
process.exit(ok ? 0 : 1);
