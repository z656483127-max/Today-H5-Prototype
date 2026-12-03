// 内测前测试数据清理脚本
// 用法：node scripts/clean-test-data.mjs [--yes]
// 默认 dry-run（只报告会删什么）；加 --yes 才真正执行。
// 安全：保留 admin 账号；只清"测试账号 + 业务测试数据"；不动 .data/store.json。
//
// 清理范围：
// 1) authn.sqlite：删除所有非 admin 账号（含 deleted 状态残留），保留 admin；撤销全部会话
// 2) 业务 JSON（STORE_DATA_DIR 下）：messages/convos/extract-pending/push-subscriptions/
//    video-frames/engagement-quota/usage 等测试数据清零（保留结构，写空对象/数组）
// 3) 不动：.data/store.json（保护数据哈希不可变）、admin 账号本身
//
// 说明：这是"内测开门前清场"脚本；日常不要跑。
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const YES = process.argv.includes('--yes');
const authnDb = process.env.TOMORROW_AUTHN_DB
  || path.join(process.env.STORE_DATA_DIR || 'data', 'authn.sqlite');
const dataDir = process.env.STORE_DATA_DIR || 'data';

const report = [];
const log = (m) => { console.log(m); report.push(m); };

function findSqlite(p) {
  return fs.existsSync(p) ? p : null;
}

// ---------- 1) 账号清理 ----------
const dbPath = findSqlite(authnDb);
if (!dbPath) {
  log('⚠️ 未找到 authn.sqlite（' + authnDb + '），跳过账号清理');
} else {
  const db = new DatabaseSync(dbPath);
  const admins = db.prepare("SELECT username, owner_id FROM accounts WHERE role='admin'").all();
  const toDelete = db.prepare("SELECT username, status FROM accounts WHERE role != 'admin'").all();
  const deletedResidue = db.prepare("SELECT count(*) c FROM accounts WHERE status='deleted'").get().c;

  log('账号清理（' + dbPath + '）：');
  log('  保留 admin: ' + admins.map(a => a.username).join(', ') || '（无）');
  log('  待删非 admin 账号: ' + toDelete.length + ' 个');
  toDelete.forEach(r => log('    - ' + r.username + ' [' + r.status + ']'));
  log('  deleted 残留: ' + deletedResidue + ' 条');

  if (YES) {
    db.exec("DELETE FROM accounts WHERE role != 'admin'");
    db.exec("DELETE FROM sessions");  // 撤销全部会话
    const remain = db.prepare("SELECT count(*) c FROM accounts").get().c;
    log('  ✅ 已执行：剩余账号 ' + remain + ' 个（仅 admin）');
  }
  db.close();
}

// ---------- 2) 业务 JSON 清理 ----------
const JSON_FILES = ['messages.json', 'convos.json', 'extract-pending.json',
  'push-subscriptions.json', 'video-frames.json', 'engagement-quota.json', 'usage.json'];
const EMPTY = { messages: { messages: [], events: [] }, convos: [], 'extract-pending': [],
  'push-subscriptions': [], 'video-frames': { frames: [] }, 'engagement-quota': {}, usage: { records: [] } };

log('\n业务数据清理（' + dataDir + '）：');
for (const f of JSON_FILES) {
  const fp = path.join(dataDir, f);
  if (!fs.existsSync(fp)) { log('  ' + f + '：不存在，跳过'); continue; }
  const size = (fs.statSync(fp).size / 1024).toFixed(1) + 'KB';
  const key = f.replace('.json', '');
  log('  ' + f + '（' + size + '）');
  if (YES) {
    const empty = EMPTY[key] ?? {};
    fs.writeFileSync(fp, JSON.stringify(empty, null, 2), 'utf-8');
  }
}

if (!YES) {
  log('\n（dry-run：未做任何修改。确认无误后加 --yes 执行）');
} else {
  log('\n✅ 清理完成。提示：.data/store.json 未动；建议随后重建 admin 外的内测账号。');
}
