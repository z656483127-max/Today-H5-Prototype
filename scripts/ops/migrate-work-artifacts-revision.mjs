// 一次性/可重入迁移：把 work-artifacts.json 里的旧 revisionMarkdown 正文挪到 revisionStore。
// R9.0 曾把 revision 底稿写进登记表；2026-12-16 起新代码只写 revisionStored 标记 + 独立内容文件。
// 用法（默认 dry-run，不写盘）：
//   node scripts/ops/migrate-work-artifacts-revision.mjs [--file <work-artifacts.json>] [--store-dir <STORE_DATA_DIR>] [--apply]
// 备份：--apply 时先写 <file>.bak-<stamp>；写入用临时文件 + rename；可重复运行（已迁移条目跳过）。
import fs from 'node:fs';
import path from 'node:path';
import { workArtifactsPath } from '../../server/tomorrow/workArtifactStore.js';
import { saveRevisionMarkdown } from '../../server/tomorrow/revisionStore.js';

const args = process.argv.slice(2);
const getArg = (name, def = '') => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const apply = args.includes('--apply');
if (args.includes('--store-dir')) process.env.STORE_DATA_DIR = getArg('--store-dir');
if (args.includes('--revisions-dir')) process.env.TOMORROW_REVISIONS_DIR = getArg('--revisions-dir');
const file = path.resolve(getArg('--file', workArtifactsPath(process.env)));
if (!fs.existsSync(file)) { console.error('work-artifacts 不存在: ' + file); process.exit(2); }
let data;
try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { console.error('JSON 读取失败: ' + file); process.exit(2); }
const items = Array.isArray(data) ? data : (Array.isArray(data.items) ? data.items : null);
if (!items) { console.error('不认识的 work-artifacts 形状（缺 items[]）'); process.exit(2); }

let migrated = 0, already = 0, skipped = 0, savedItems = 0;
const skippedReasons = {};
const touch = (reason) => { skippedReasons[reason] = (skippedReasons[reason] || 0) + 1; };
for (const item of items) {
  if (!item || typeof item !== 'object') continue;
  const hasLegacy = typeof item.revisionMarkdown === 'string' && item.revisionMarkdown.trim();
  if (item.revisionStored === true && !hasLegacy) { already++; continue; }
  if (!hasLegacy) continue;
  if (typeof item.owner !== 'string' || !item.owner.trim() || typeof item.hash !== 'string' || !item.hash) { skipped++; touch('missing owner/hash'); continue; }
  if (apply) {
    const r = saveRevisionMarkdown({ actor: item.owner, hash: item.hash, markdown: item.revisionMarkdown, env: process.env });
    if (!r || r.ok !== true) { skipped++; touch(r && r.code || 'revision.storage_error'); continue; }
    item.revisionStored = true;
    delete item.revisionMarkdown;
    migrated++;
  } else {
    migrated++;
  }
}
savedItems = items.filter((x) => x && x.revisionStored === true).length;
const summary = { file, apply, totalItems: items.length, wouldMigrateOrMigrated: migrated, alreadyStored: already, skipped, savedItems, skippedReasons };
if (!apply) { console.log(JSON.stringify({ ...summary, note: 'dry-run；加 --apply 才写入 revisionStore 与 work-artifacts' }, null, 2)); process.exit(0); }
if (migrated > 0) {
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  const backup = file + '.bak-' + stamp;
  fs.copyFileSync(file, backup);
  const out = Array.isArray(data) ? items : { ...data, items };
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(out, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
  summary.backup = backup;
}
console.log(JSON.stringify(summary, null, 2));
