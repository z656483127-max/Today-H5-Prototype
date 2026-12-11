// 上线前体检（cc 2026-12-11，交接给 DSH 的最后一件工具）：一条命令把「能不能上线」的硬条件查一遍，全部本地只读。
// 用法（在部署机、数据目录上跑）：STORE_DATA_DIR=<数据目录> node scripts/ops/launch-preflight.mjs [--json]
// 退出码：0 = 全部通过；1 = 有红项（必须处理）；黄项只提示不拦。
// 查什么：
//   ① 运行环境：node 版本、node:sqlite 可用
//   ② 主库迁移：server/data/migrations 下每个 .sql 都已在 app.sqlite 应用（库存在时）
//   ③ 迁移热数据库 tomorrow.sqlite：完整性检查 + 已迁各域「JSON 条数 = SQLite 条数」（只在该域开了 dual / sqlite 时算红）
//   ④ 开关登记：功能开关都有 stage/owner/reviewBy，reviewBy 没过期
//   ⑤ 必备密钥是否配置（只看有没有，不打印值）：开了连接器就必须有 CONNECTOR_TOKEN_SECRET
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const env = process.env;
const dataDir = env.STORE_DATA_DIR || path.join(process.cwd(), 'data');
const out = [];
const add = (level, item, detail) => out.push({ level, item, detail });

// ① 运行环境
const major = Number(process.versions.node.split('.')[0]);
add(major >= 22 ? 'ok' : 'red', 'node 版本', process.versions.node + (major >= 22 ? '' : '（需要 ≥ 22，node:sqlite 依赖）'));
let DatabaseSync = null;
try { DatabaseSync = process.getBuiltinModule('node:sqlite').DatabaseSync; } catch { /* ignore */ }
add(DatabaseSync ? 'ok' : 'red', 'node:sqlite', DatabaseSync ? '可用' : '不可用（SQLite 存储与迁移都依赖它）');

// ② 主库迁移
const migDir = path.join(ROOT, 'server/data/migrations');
const files = fs.existsSync(migDir) ? fs.readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort() : [];
const appDb = path.join(dataDir, 'app.sqlite');
if (!fs.existsSync(appDb)) add('yellow', '主库迁移', 'app.sqlite 还不存在（首次启动会自动建库并跑全部 ' + files.length + ' 个迁移）');
else if (DatabaseSync) {
  try {
    const db = new DatabaseSync(appDb, { readOnly: true });
    const applied = new Set(db.prepare('SELECT version FROM schema_migrations').all().map((r) => r.version));
    const pending = files.filter((f) => !applied.has(f));
    add(pending.length ? 'yellow' : 'ok', '主库迁移', pending.length ? '待应用 ' + pending.join(', ') + '（启动时自动应用；上线前先在备份上试启动一次）' : '全部 ' + files.length + ' 个已应用');
    db.close();
  } catch (e) { add('red', '主库迁移', '读不了 app.sqlite：' + e.message); }
}

// ③ tomorrow.sqlite 与已迁各域
const tmDb = env.TOMORROW_SQLITE_PATH || path.join(dataDir, 'tomorrow.sqlite');
const modeOf = (name) => (['dual', 'sqlite'].includes(String(env[name] || '').trim()) ? String(env[name]).trim() : 'json');
const domains = [
  { name: '消息', flag: 'TOMORROW_STORE_MESSAGES', file: env.TOMORROW_MESSAGES_PATH || path.join(dataDir, 'messages.json'), table: 'tm_messages', count: (j) => j.conversations.reduce((n, c) => n + c.items.length, 0), script: 'migrate-messages-sqlite.mjs' },
  { name: '用量账', flag: 'TOMORROW_STORE_USAGE', file: env.TOMORROW_USAGE_PATH || path.join(dataDir, 'usage.json'), table: 'tm_usage', count: (j) => Object.values(j.actors || {}).reduce((n, a) => n + ((a && a.events) || []).length, 0), script: 'migrate-usage-sqlite.mjs' },
  { name: '后台任务', flag: 'TOMORROW_STORE_AGENT_TASKS', file: env.TOMORROW_AGENT_TASKS_PATH || path.join(dataDir, 'agent-tasks.json'), table: 'tm_agent_tasks', count: (j) => j.tasks.length, script: 'migrate-agent-tasks-sqlite.mjs' },
  // 记忆：tm_memory 一个集合一段行，条数口径 = facts 集合（其余集合由导入脚本逐集合核对）
  { name: '记忆', flag: 'TOMORROW_STORE_MEMORY', file: env.TOMORROW_MEMORY_PATH || path.join(dataDir, 'memory.json'), table: 'tm_memory', sql: "SELECT COUNT(*) AS n FROM tm_memory WHERE collection = 'facts'", count: (j) => (j.facts || []).length, script: 'migrate-memory-sqlite.mjs' },
];
let tm = null;
if (fs.existsSync(tmDb) && DatabaseSync) {
  try {
    tm = new DatabaseSync(tmDb, { readOnly: true });
    const ic = tm.prepare('PRAGMA integrity_check').get();
    const okIc = ic && Object.values(ic)[0] === 'ok';
    add(okIc ? 'ok' : 'red', 'tomorrow.sqlite 完整性', okIc ? 'ok' : JSON.stringify(ic));
  } catch (e) { add('red', 'tomorrow.sqlite', '打不开：' + e.message); tm = null; }
}
for (const d of domains) {
  const mode = modeOf(d.flag);
  if (mode === 'json') { add('ok', d.name + '存储', 'json（默认，未迁）'); continue; }
  if (!tm) { add('red', d.name + '存储', d.flag + '=' + mode + ' 但没有 tomorrow.sqlite：先跑 scripts/ops/' + d.script); continue; }
  let sqlN = null;
  try { sqlN = tm.prepare(d.sql || ('SELECT COUNT(*) AS n FROM ' + d.table)).get().n; } catch { add('red', d.name + '存储', '库里没有 ' + d.table + '：先跑 scripts/ops/' + d.script); continue; }
  if (mode === 'sqlite') { add('ok', d.name + '存储', 'sqlite（' + sqlN + ' 条）'); continue; }
  let jsonN = null;
  try { jsonN = fs.existsSync(d.file) ? d.count(JSON.parse(fs.readFileSync(d.file, 'utf8'))) : 0; } catch (e) { add('red', d.name + '存储', '读不了 ' + path.basename(d.file) + '：' + e.message); continue; }
  add(jsonN === sqlN ? 'ok' : 'red', d.name + '存储', 'dual：JSON ' + jsonN + ' 条 / SQLite ' + sqlN + ' 条' + (jsonN === sqlN ? '' : '（不一致：停服后跑 scripts/ops/' + d.script + (d.script.includes('agent') ? '' : ' --resync') + '）'));
}
if (tm) tm.close();

// ④ 开关登记
try {
  const reg = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/env-registry.json'), 'utf8'));
  const flags = reg.vars.filter((v) => v.category === 'feature-flag');
  const missing = flags.filter((v) => !v.stage || !v.owner || !v.reviewBy).map((v) => v.name);
  const today = new Date().toISOString().slice(0, 10);
  const expired = flags.filter((v) => v.reviewBy && v.reviewBy < today).map((v) => v.name);
  add(missing.length ? 'red' : 'ok', '开关登记', flags.length + ' 个功能开关' + (missing.length ? '；缺治理字段：' + missing.join(', ') : '，治理字段齐'));
  if (expired.length) add('yellow', '开关复查到期', expired.join(', '));
} catch (e) { add('red', '开关登记', '读不了 docs/env-registry.json：' + e.message); }

// ⑤ 必备密钥（只看有没有）
if (env.TOMORROW_CONNECTORS_V1 === '1') add(String(env.CONNECTOR_TOKEN_SECRET || '').length >= 32 ? 'ok' : 'red', '连接器密钥', '开了 TOMORROW_CONNECTORS_V1，CONNECTOR_TOKEN_SECRET ' + (String(env.CONNECTOR_TOKEN_SECRET || '').length >= 32 ? '已配置' : '未配置或不足 32 字符'));
add(env.DEEPSEEK_API_KEY ? 'ok' : 'yellow', '模型密钥', env.DEEPSEEK_API_KEY ? 'DEEPSEEK_API_KEY 已配置' : 'DEEPSEEK_API_KEY 未配置（本机体检可忽略，部署机必须有）');

const red = out.filter((x) => x.level === 'red').length;
if (process.argv.includes('--json')) console.log(JSON.stringify({ ok: red === 0, items: out }, null, 2));
else {
  for (const x of out) console.log({ ok: '✅', yellow: '⚠️ ', red: '❌' }[x.level], x.item.padEnd(14, '　'), x.detail);
  console.log(red ? '\n有 ' + red + ' 个红项，处理后再上线' : '\n可以上线（黄项看一眼即可）');
}
process.exit(red ? 1 : 0);
