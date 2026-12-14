// sqlite-opener-ratchet.test.mjs —— 直接 new DatabaseSync 的模块棘轮：只减不增。
// 主库（app.sqlite）连接只能由 server/store/sqlite.js 创建（WAL/foreign_keys/迁移）；
// 独立域库（authn/billing/p5/记忆 FTS）与运维探针/清除是已登记的例外，新增例外必须评审后加入白名单。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
// 文件 → 允许的 DatabaseSync 构造次数与原因
const ALLOWED = {
  'server/store/sqlite.js': [1, '主库唯一创建点'],
  'server/tomorrow/authn/store.js': [1, '独立域库 authn'],
  'server/tomorrow/billingLedger.js': [1, '独立域库 billing'],
  'server/p5/store.js': [1, '独立域库 p5'],
  'server/tomorrow/application/ownerPurge.js': [1, '运维清除：按文件路径逐库打开'],
  'server/tomorrow/application/adminMetrics.js': [1, '内测看数：只读上报任务/文件（F2，2026-12-11）'],
  'app/api/auth/login/password/route.js': [1, '登录读 authn 库（待收口到 authn/store）'],
  'app/api/health/route.js': [2, '健康探针只读主库 + 热数据库 tomorrow.sqlite（2026-12-13 扩库）'],
  'server/tomorrow/application/workHealth.js': [1, '健康探针 work 观测只读主库 tomorrow_schedule_events（2026-12-14 P0-6）'],
  'server/tomorrow/application/workOverview.js': [1, 'P0 全来源覆盖扫描：只读打开 app.sqlite/tomorrow.sqlite（coverage/overview，不写；2026-12-14 第七轮评审登记）'],
  'server/tomorrow/storage/tomorrowDb.js': [1, 'E0 迁移热数据库 tomorrow.sqlite 唯一创建点（2026-12-11）'],
};
// memory.js 的 FTS 旁库用 sqliteDatabaseSync 别名构造，单独登记
const ALIAS = { 'server/tomorrow/memory.js': [1, '独立旁库 memory.json.fts.sqlite'] };

function walk(dir, out = []) {
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules' && !e.name.startsWith('.')) walk(rel, out); }
    else if (/\.(js|mjs|jsx)$/.test(e.name) && !/\.test\.(js|mjs)$/.test(e.name)) out.push(rel);
  }
  return out;
}
const files = ['server', 'lib', 'app'].flatMap((d) => walk(d));
const count = (src, re) => (src.match(re) || []).length;

test('直接构造 DatabaseSync 的文件与次数不超过白名单（新增开库点 = 红）', () => {
  const found = {};
  for (const f of files) {
    const src = fs.readFileSync(path.join(root, f), 'utf8');
    const n = count(src, /new\s+DatabaseSync\s*\(/g) + count(src, /new\s+sqliteDatabaseSync\s*\(/g);
    if (n) found[f] = n;
  }
  const allowed = { ...Object.fromEntries(Object.entries(ALLOWED).map(([k, v]) => [k, v[0]])), ...Object.fromEntries(Object.entries(ALIAS).map(([k, v]) => [k, v[0]])) };
  const extra = Object.entries(found).filter(([f, n]) => !(f in allowed) || n > allowed[f]).map(([f, n]) => f + ' ×' + n);
  assert.deepEqual(extra, [], '新增了未登记的直接开库点：' + extra.join(', '));
});

test('白名单无陈旧项：登记的开库点仍存在（收口后须同步下调）', () => {
  const all = { ...ALLOWED, ...ALIAS };
  const stale = Object.keys(all).filter((f) => {
    const p = path.join(root, f);
    if (!fs.existsSync(p)) return true;
    const src = fs.readFileSync(p, 'utf8');
    return count(src, /new\s+DatabaseSync\s*\(/g) + count(src, /new\s+sqliteDatabaseSync\s*\(/g) === 0;
  });
  assert.deepEqual(stale, []);
});

test('events/state 与 discovery/graduate 不得自行开库（共享连接只由 store 创建）', () => {
  for (const f of ['server/tomorrow/events/state.js', 'server/tomorrow/discovery/graduate.js']) {
    const src = fs.readFileSync(path.join(root, f), 'utf8');
    assert.equal(count(src, /new\s+\w*DatabaseSync\s*\(/g), 0, f);
  }
});
