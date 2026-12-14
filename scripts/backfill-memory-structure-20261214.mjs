// 记忆结构化回填（2026-12-14 T1.3）：给存量 facts 只增 key / tags / importance（规则推导；不改正文/版本/时间/其它字段）。
// 幂等：已有字段的条目跳过（显式字段优先）；第二次运行 changes=0 不写盘。默认 dry-run；--apply 才写；写前自动备份。
// 安全：默认拒绝 C:\todaycap 生产目录（需 --allow-production；生产执行由 lead 决定）；只读源→先备份再写。
// 支持：--file <memory.json>（json 模式）；--data-dir <dir>（memory.json + 同目录 tomorrow.sqlite）；--mode json|dual|sqlite。
// 用法：
//   node scripts/backfill-memory-structure-20261214.mjs --file <副本>/memory.json            # 预演
//   node scripts/backfill-memory-structure-20261214.mjs --file <副本>/memory.json --apply  # 写（自动备份）
//   node scripts/backfill-memory-structure-20261214.mjs --data-dir <副本> --mode dual --apply
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deriveFactStructure, isPollutionFact, normalizeFactStructureFields } from '../server/tomorrow/memory/conceptLexicon.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function arg(name, fallback = null) { const i = process.argv.indexOf('--' + name); return i >= 0 ? (process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : true) : fallback; }
const has = (name) => process.argv.includes('--' + name);
const apply = has('apply');
const fileArg = arg('file');
const dirArg = arg('data-dir');
let mode = arg('mode') || process.env.TOMORROW_STORE_MEMORY || 'json';
if (!['json', 'dual', 'sqlite'].includes(mode)) mode = 'json';
const dataDir = dirArg || (fileArg ? path.dirname(path.resolve(fileArg)) : null);
const memFile = fileArg ? path.resolve(fileArg) : (dataDir ? path.join(path.resolve(dataDir), 'memory.json') : null);
const dbFile = dataDir ? path.join(path.resolve(dataDir), 'tomorrow.sqlite') : null;
const reportPath = arg('report');
const allowProd = has('allow-production');

const isProd = (p) => { try { return path.resolve(p).toLowerCase().startsWith('c:\\todaycap'); } catch { return false; } };
if ((memFile && isProd(memFile)) || (dbFile && isProd(dbFile))) {
  if (!allowProd) { console.error('拒绝把生产数据目录（C:\\todaycap）当回填目标：请先在副本演练；生产执行由 lead 加 --allow-production 决定。'); process.exit(2); }
}
if (!memFile) { console.error('用法：--file <memory.json> 或 --data-dir <dir> [--mode json|dual|sqlite] [--apply] [--report <json>]'); process.exit(2); }

function structureFor(fact) {
  // 已有字段（含显式 key/tags/importance）→ 保留；只补缺失。tags 为空数组也算缺（补规则词）吗？——尊重已有：空数组不补，除非 undefined。
  const hasKey = fact.key !== undefined && fact.key !== null && fact.key !== '';
  const hasTags = Array.isArray(fact.tags);
  const hasImp = Number.isInteger(fact.importance);
  if (hasKey && hasTags && hasImp) return null;
  const derived = deriveFactStructure(fact.text, { topic: fact.topic || null, type: fact.type || 'fact' });
  const add = {};
  if (!hasKey && derived.key) add.key = derived.key;
  if (!hasTags && Array.isArray(derived.tags) && derived.tags.length) add.tags = derived.tags;
  if (!hasImp) add.importance = derived.importance;
  return Object.keys(add).length ? add : null;
}

const report = { at: new Date().toISOString(), tool: 'backfill-memory-structure-20261214', mode, file: memFile, dbFile, dryRun: !apply, facts: 0, toChange: 0, changed: 0, fields: { key: 0, tags: 0, importance: 0 }, pollution: { count: 0, skippedAsFact: false }, samples: [], backup: null, warnings: [], idempotent: null };

function processFacts(facts, applyFn) {
  let toChange = 0;
  for (const f of Array.isArray(facts) ? facts : []) {
    report.facts += 1;
    if (isPollutionFact(f)) report.pollution.count += 1;
    if (!f || !f.factId || !f.text) continue;
    const add = structureFor(f);
    if (!add) continue;
    toChange += 1;
    for (const k of Object.keys(add)) report.fields[k] = (report.fields[k] || 0) + 1;
    if (report.samples.length < 8) report.samples.push({ factId: f.factId, text: String(f.text).slice(0, 34), add: { key: add.key, tags: add.tags, importance: add.importance } });
    if (apply && applyFn) applyFn(f, add);
  }
  report.toChange = toChange;
  return toChange;
}

// ── JSON（json / dual 的真相源）──
let jsonChanged = 0;
let jsonData = null;
if (fs.existsSync(memFile)) {
  jsonData = JSON.parse(fs.readFileSync(memFile, 'utf8'));
  const facts = Array.isArray(jsonData.facts) ? jsonData.facts : [];
  let mutated = false;
  processFacts(facts, (f, add) => { Object.assign(f, add); mutated = true; jsonChanged += 1; });
  if (apply && mutated) {
    const bak = memFile + '.bak-' + new Date().toISOString().replace(/[:.]/g, '-');
    fs.copyFileSync(memFile, bak); report.backup = bak;
    const tmp = memFile + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(jsonData, null, 2) + '\n');
    fs.renameSync(tmp, memFile);
    jsonChanged = report.toChange;
  } else if (apply) { jsonChanged = 0; }
} else if (mode !== 'sqlite') { console.error('找不到 memory.json：' + memFile); process.exit(2); }

// ── SQLite（dual 对齐 / sqlite 真相源）：tm_memory(collection='facts') 的 body JSON 里补同样字段 ──
let sqliteChanged = 0; let sqliteRows = 0;
if ((mode === 'dual' || mode === 'sqlite') && dbFile && fs.existsSync(dbFile)) {
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(dbFile);
    try {
      const hasTable = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='tm_memory'").get();
      if (hasTable) {
        const rows = db.prepare("SELECT key, actor, seq, body FROM tm_memory WHERE collection='facts'").all();
        sqliteRows = rows.length;
        if (rows.length) {
          const todo = [];
          for (const r of rows) {
            let body; try { body = JSON.parse(r.body); } catch { report.warnings.push('bad sqlite body: ' + r.key); continue; }
            const add = structureFor(body);
            if (!add) continue;
            if (!apply) { if (report.samples.length < 10) report.samples.push({ factId: body.factId, text: String(body.text || '').slice(0, 34), add, sqlite: true }); todo.push({ key: r.key, collection: 'facts', body: { ...body, ...add } }); continue; }
            Object.assign(body, add);
            todo.push({ key: r.key, collection: 'facts', body });
          }
          if (apply && todo.length) {
            const bak = dbFile + '.bak-' + new Date().toISOString().replace(/[:.]/g, '-');
            fs.copyFileSync(dbFile, bak); report.backup = bak;
            const upd = db.prepare("UPDATE tm_memory SET body = ? WHERE collection = 'facts' AND key = ?");
            db.exec('BEGIN');
            try { for (const t of todo) upd.run(JSON.stringify(t.body), t.key); db.exec('COMMIT'); } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
          }
          sqliteChanged = todo.length;
        }
      } else report.warnings.push('tm_memory 表不存在（该库未启用记忆镜像）');
    } finally { db.close(); }
  } catch (e) { report.warnings.push('sqlite: ' + String((e && e.message) || e).slice(0, 160)); }
}

report.changed = apply ? (jsonChanged + 0) : 0;
report.sqlite = { rows: sqliteRows, toChange: sqliteChanged, changed: apply ? sqliteChanged : 0 };
if (apply) {
  // 幂等自检：再读一次，应无新变化
  let remaining = 0;
  try {
    if (fs.existsSync(memFile)) {
      const j = JSON.parse(fs.readFileSync(memFile, 'utf8'));
      remaining += (j.facts || []).filter((f) => structureFor(f)).length;
    }
  } catch { report.warnings.push('verify reread failed'); }
  report.idempotent = { remainingToChange: remaining, ok: remaining === 0 };
}
report.ok = report.warnings.filter((w) => !/tm_memory 表不存在/.test(w)).length === 0;
if (reportPath) fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 1));
process.exitCode = report.ok ? 0 : 1;
