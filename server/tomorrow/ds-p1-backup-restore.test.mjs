// ds-p1-backup-restore.test.mjs —— P1-5 冻结反例（TDD 红灯）：备份选库与恢复范围不一致
// 基线：c278c1c（给定基线：全量 1795 绿）。Codex 全局复盘（全局复盘-ed57a2a/全局复盘-结论与修复顺序.md）
//   P1「备份与恢复」行：当运行目录和配置的数据目录均有 SQLite，业务端取配置目录，备份却取运行目录。
//   独立往返测试还显示，快照含主库、账号库和记忆 JSON；恢复退出 0 后仅主库回到快照，后两者仍为新值。
//   修复验收条件（报告原文）：「两个数据目录填入不同标记，备份必须选中业务实际使用的目录。
//   按清单恢复到空实例，再读取任务、账号和记忆，三者应对应同一份备份；任何缺项都应显式报错。」
// 用途：TDD 红灯——现在应失败（缺陷存在且可复现）；Codex 按本文件头契约修复后，同一命令应转绿。
//       本文件只冻结验收口径：只写测试文件，不改产品代码、不改 package.json、不启服务、不联网、
//       不写仓库 data/（全部落临时目录；备份/恢复脚本以子进程 + 临时 cwd/STORE_DATA_DIR 执行）。
//
// 【现状（只读确认 @c278c1c）——为什么本文件现在应红】
//   · scripts/backup-db.mjs:26-28 选目录：dataDir 优先 <cwd>/data（存在 app.sqlite 即选它），仅当
//     cwd/data 无主库才回退 STORE_DATA_DIR；而业务端 server/store/sqlite.js:8 是 STORE_DATA_DIR 优先。
//     两个目录都有库 → 备份选默认库（业务实际写的配置库没有被备份）。
//     配套组件采集 collectCompanionSqlite / collectJsonSources 只扫选中的 dataDir →
//     账号库、记忆 JSON 同样取错目录（collectCompanionSqlite 仅额外认 TOMORROW_AUTHN_DB/
//     TOMORROW_BILLING_DB 两个 env 直指路径）。
//   · scripts/restore-db.mjs:9 恢复目标硬编码 <cwd>/data/app.sqlite（不认 STORE_DATA_DIR）；
//     :17 只 copyFileSync 主库，完全无视同名 .assets/ 目录与 manifest.json（账号库 authn.sqlite、
//     记忆 JSON 等清单组件都不恢复）→ 退出 0 的静默部分恢复。
//   · 业务组件路径口径：主库 server/store/sqlite.js:8-9（STORE_DATA_DIR||cwd/data + app.sqlite）；
//     账号库 server/tomorrow/authn/config.js:11（TOMORROW_AUTHN_DB || STORE_DATA_DIR||cwd/data + authn.sqlite）；
//     记忆 server/tomorrow/memory.js:111（TOMORROW_MEMORY_PATH || STORE_DATA_DIR||cwd/data + memory.json）。
//   · 全仓不存在恢复后校验函数（预期新模块 server/tomorrow/restoreVerify.js）→ D 组红。
//
// 【冻结契约（Codex 按此实现；本文件是 P1-5 的唯一验收口径）】
// 1) 备份选库与范围（scripts/backup-db.mjs）：
//    · 数据目录选择与业务一致：STORE_DATA_DIR 已设置时，即使 <cwd>/data/app.sqlite 存在，
//      备份也必须选 STORE_DATA_DIR（不得再“默认目录优先”）。manifest.json 的 source.dataDir
//      必须等于业务实际使用的数据目录（显式声明备份范围）。
//    · 同一份快照必须覆盖业务全部必要组件：主库 app.sqlite、账号库 authn.sqlite、
//      记忆 JSON memory.json，且组件内容来自业务目录（按上述业务路径口径解析）。
// 2) 恢复范围（scripts/restore-db.mjs）：
//    · 以备份主库文件路径按同名约定定位 .assets/ 目录与 manifest.json（备份既有命名约定）；
//      把主库与清单声明的全部组件（账号库、记忆 JSON）恢复到其业务路径（清单 source 声明处；
//      与当前业务配置一致的场景下即业务读写处），恢复后清理 -wal/-shm。
//    · 完整且范围一致的恢复：退出 0，且主库、账号库、记忆 JSON 三组件全部回到快照时点。
//    · 缺项/范围不符显式失败：清单声明的组件资产缺失、或清单不可用（无 .assets/manifest.json）
//      时，恢复必须非 0 退出并在 stderr 输出可见错误；不得退出 0 装成功、不得静默部分恢复。
// 3) 恢复后校验（新建 server/tomorrow/restoreVerify.js；纯 Node 模块，不依赖 next/server，
//    以便本测试直接动态导入；恢复脚本必须以同口径执行该校验）：
//    · 导出 verifyRestoredScope({ assetsDir, mainDbPath, components })
//        assetsDir  = 快照 .assets 目录（含 manifest.json 与资产文件）
//        mainDbPath = 业务主库绝对路径
//        components = 其余业务组件绝对路径数组（账号库、记忆 JSON…）
//      返回 { ok, reason?, missing, mismatched, uncovered }（后三者均为路径字符串数组，绝对路径）：
//        · 清单 main 条目对应 mainDbPath；companions.sqlite / companions.json 条目与组件按
//          path.resolve(source) === path.resolve(组件路径) 精确配对视为“覆盖”；
//        · missing   = 被清单声明/覆盖但当前文件不存在的路径（含主库）；
//        · mismatched= 当前文件存在但 sha256 ≠ 快照资产文件 sha256 的路径（逐字节口径，非行数口径）；
//        · uncovered = components 中未被任何清单条目覆盖的路径（范围不符；该路径是否有文件不影响判定）；
//        · ok === 三个数组全空；assetsDir 缺 manifest.json 或无法解析 →
//          { ok:false, reason:'invalid_manifest', missing:[], mismatched:[], uncovered:[] }；
//        · 不抛异常、纯函数、无随机数、不读墙钟。
//    · 若修复需扩展清单字段，必须保持 main.file/bytes/sha256 与
//      companions[].source/file/bytes/sha256 语义不变（本文件与校验契约依赖这些字段）。
//
// 【反例断言（18 个 test 块：预计 15 红 / 3 绿 @c278c1c）】
//   A0 备份可执行并产出快照+清单（护栏，应恒绿）
//   A1 多库并存（cwd/data 与 STORE_DATA_DIR 都有库）→ 快照主库 = 配置库标记 —— 现在红（实际默认库）
//   A2 清单 source.dataDir == STORE_DATA_DIR（显式声明范围）—— 现在红（实际 cwd/data）
//   A3 清单覆盖业务账号库（STORE_DATA_DIR/authn.sqlite）且内容来自业务目录 —— 现在红
//   A4 清单覆盖业务记忆 JSON（STORE_DATA_DIR/memory.json）且内容来自业务目录 —— 现在红
//   B0 快照含主库+账号库+记忆 JSON 三组件（护栏，应恒绿）
//   B1 快照后推进三组件→清空业务实例→恢复：进程退出 0 —— 现在绿（退出 0 掩盖部分恢复）
//   B2 恢复后主库（任务标记）回到快照时点 —— 现在红（业务目录未被恢复）
//   B3 恢复后账号库回到快照时点 —— 现在红（仍是新值/缺失）
//   B4 恢复后记忆 JSON 回到快照时点 —— 现在红（仍是新值/缺失）
//   C1 清单声明的账号库资产缺失 → 恢复必须非 0 退出且 stderr 可见 —— 现在红（退出 0 装成功）
//   C2 无清单裸主库文件 → 恢复必须显式失败 —— 现在红（退出 0）
//   D1 契约存在性：server/tomorrow/restoreVerify.js 可加载且导出 verifyRestoredScope —— 现在红
//   D2 校验函数：三组件与快照一致 → ok:true 且三个数组全空 —— 现在红
//   D3 校验函数：主库/组件内容被推进（字节不同）→ ok:false + mismatched 定位 —— 现在红
//   D4 校验函数：组件文件缺失 → ok:false + missing 定位 —— 现在红
//   D5 校验函数：业务组件不在清单（范围不符）→ ok:false + uncovered 定位 —— 现在红
//   D6 校验函数：缺/坏 manifest.json → { ok:false, reason:'invalid_manifest' } 且不抛 —— 现在红
//
// 与 Codex 验收条件对应：A 组 =「两个数据目录填入不同标记，备份必须选中业务实际使用的目录」；
//   B 组 =「按清单恢复到空实例，再读取任务、账号和记忆，三者应对应同一份备份」；
//   C 组 =「任何缺项都应显式报错」；D 组 =「恢复后校验：三组件数据都等于快照」的可复用校验口径。
// 运行（仓库根）：node --test server/tomorrow/ds-p1-backup-restore.test.mjs
// 接绿要求（Codex）：修复 backup/restore 与新建 restoreVerify.js 后，同一命令 18/18 绿。
// =========================================================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const NODE = process.execPath;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-p1-backup-restore-'));

const BACKUP_SCRIPT = path.join(ROOT, 'scripts', 'backup-db.mjs');
const RESTORE_SCRIPT = path.join(ROOT, 'scripts', 'restore-db.mjs');

test.after(() => {
  try {
    fs.rmSync(TMP, { recursive: true, force: true });
  } catch (_) {
    /* Windows 残留句柄时由系统回收临时目录 */
  }
});

const sqliteMod = process.getBuiltinModule && process.getBuiltinModule('node:sqlite');
if (!sqliteMod || !sqliteMod.DatabaseSync) {
  throw new Error('本文件需要 node:sqlite（Node >= 22.3）');
}

const firstLine = (value) => String((value && value.message) ? value.message : value).split('\n')[0].slice(0, 300);

// ---- 隔离工具 ----
function sha256File(p) {
  return createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

function seedMarkers(dbPath, rows) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new sqliteMod.DatabaseSync(dbPath);
  try {
    db.exec('CREATE TABLE IF NOT EXISTS markers(k TEXT PRIMARY KEY, v TEXT)');
    const ins = db.prepare('INSERT OR REPLACE INTO markers(k, v) VALUES(?, ?)');
    for (const [k, v] of rows) ins.run(k, v);
  } finally {
    db.close();
  }
}

function readMarker(dbPath, key) {
  if (!fs.existsSync(dbPath)) return null;
  let db = null;
  try {
    db = new sqliteMod.DatabaseSync(dbPath, { readOnly: true });
    const row = db.prepare('SELECT v FROM markers WHERE k = ?').get(key);
    return row ? String(row.v) : null;
  } catch (_) {
    return null;
  } finally {
    if (db) db.close();
  }
}

function readJsonMarker(p) {
  if (!fs.existsSync(p)) return null;
  try {
    const value = JSON.parse(fs.readFileSync(p, 'utf8'));
    return value && typeof value.marker === 'string' ? value.marker : null;
  } catch (_) {
    return null;
  }
}

// 子进程 env：显式收敛路径口径——业务组件路径一律从 STORE_DATA_DIR 派生
function childEnv(storeDataDir) {
  const env = { ...process.env };
  env.STORE_DATA_DIR = storeDataDir;
  delete env.TOMORROW_MEMORY_PATH;
  delete env.TOMORROW_AUTHN_DB;
  delete env.TOMORROW_BILLING_DB;
  delete env.BACKUP_FAIL_ON_BUSY_CHECKPOINT;
  return env;
}

function runScript(script, args, { cwd, storeDataDir }) {
  const r = spawnSync(NODE, [script, ...args], {
    cwd,
    env: childEnv(storeDataDir),
    encoding: 'utf8',
    timeout: 120000,
  });
  return { code: r.status, signal: r.signal, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? '') };
}

function findBackupMain(backupsDir) {
  if (!fs.existsSync(backupsDir)) return null;
  const names = fs.readdirSync(backupsDir)
    .filter((n) => /^app-.*\.sqlite$/i.test(n) && fs.statSync(path.join(backupsDir, n)).isFile())
    .sort();
  return names.length > 0 ? path.join(backupsDir, names[names.length - 1]) : null;
}

function runBackup(cwd, storeDataDir) {
  const r = runScript(BACKUP_SCRIPT, [], { cwd, storeDataDir });
  const mainFile = findBackupMain(path.join(cwd, 'backups'));
  let assetsDir = null;
  let manifest = null;
  if (mainFile) {
    assetsDir = mainFile.replace(/\.sqlite$/i, '.assets');
    const mp = path.join(assetsDir, 'manifest.json');
    if (fs.existsSync(mp)) {
      try { manifest = JSON.parse(fs.readFileSync(mp, 'utf8')); } catch (_) { manifest = null; }
    }
  }
  return { ...r, mainFile, assetsDir, manifest };
}

function companionFor(manifest, absolutePath) {
  if (!manifest || !manifest.companions) return null;
  const target = path.resolve(absolutePath);
  for (const list of [manifest.companions.sqlite, manifest.companions.json]) {
    if (!Array.isArray(list)) continue;
    for (const c of list) {
      if (path.resolve(c.source) === target) return c;
    }
  }
  return null;
}

// ---- A 组夹具：默认目录与配置目录都有库，业务实际读写配置目录 ----
let A = null;
function aFixture() {
  if (A) return A;
  const base = fs.mkdtempSync(path.join(TMP, 'a-select-'));
  const runDir = path.join(base, 'run');
  const cfgDir = path.join(base, 'cfg');
  const runData = path.join(runDir, 'data');
  fs.mkdirSync(runData, { recursive: true });
  fs.mkdirSync(cfgDir, { recursive: true });
  // 默认目录（业务不使用）与配置目录（业务实际读写）填入不同标记
  seedMarkers(path.join(runData, 'app.sqlite'), [['task', 'TASK-DEFAULT']]);
  seedMarkers(path.join(runData, 'authn.sqlite'), [['account', 'ACCOUNT-DEFAULT']]);
  fs.writeFileSync(path.join(runData, 'memory.json'), JSON.stringify({ marker: 'MEMORY-DEFAULT' }), 'utf8');
  seedMarkers(path.join(cfgDir, 'app.sqlite'), [['task', 'TASK-CONFIGURED']]);
  seedMarkers(path.join(cfgDir, 'authn.sqlite'), [['account', 'ACCOUNT-CONFIGURED']]);
  fs.writeFileSync(path.join(cfgDir, 'memory.json'), JSON.stringify({ marker: 'MEMORY-CONFIGURED' }), 'utf8');
  const backup = runBackup(runDir, cfgDir);
  A = { base, runDir, cfgDir, backup };
  return A;
}

test('A0 护栏：备份可执行并产出快照与清单（应恒绿）', () => {
  const { backup } = aFixture();
  assert.equal(backup.code, 0, '备份进程退出 0，stderr: ' + firstLine(backup.stderr));
  assert.ok(backup.mainFile, 'backups/ 下必须产出 app-*.sqlite 快照');
  assert.ok(backup.manifest, '快照旁必须写 manifest.json');
});

test('A1 多库并存：备份主库必须是业务实际使用的配置目录（STORE_DATA_DIR）', () => {
  const { backup } = aFixture();
  assert.ok(backup.mainFile, '前置失败：未产出快照（见 A0）');
  assert.equal(
    readMarker(backup.mainFile, 'task'),
    'TASK-CONFIGURED',
    '快照主库应含配置目录标记（实际含默认目录标记 → 备份选中了错误库）'
  );
});

test('A2 清单显式声明备份范围：source.dataDir 必须等于业务目录', () => {
  const { cfgDir, backup } = aFixture();
  assert.ok(backup.manifest, '前置失败：清单缺失（见 A0）');
  assert.equal(
    path.resolve(backup.manifest.source.dataDir),
    path.resolve(cfgDir),
    '清单声明的数据目录必须是业务实际使用的 STORE_DATA_DIR（实际声明 cwd/data）'
  );
});

test('A3 备份覆盖业务账号库：清单含 STORE_DATA_DIR/authn.sqlite 且内容来自业务目录', () => {
  const { cfgDir, backup } = aFixture();
  assert.ok(backup.manifest, '前置失败：清单缺失（见 A0）');
  const entry = companionFor(backup.manifest, path.join(cfgDir, 'authn.sqlite'));
  assert.ok(entry, '清单必须覆盖业务账号库 ' + path.join(cfgDir, 'authn.sqlite'));
  const asset = entry ? path.join(backup.assetsDir, entry.file) : null;
  assert.equal(
    asset && readMarker(asset, 'account'),
    'ACCOUNT-CONFIGURED',
    '快照账号库内容必须来自业务目录（实际来自默认目录/未覆盖）'
  );
});

test('A4 备份覆盖业务记忆 JSON：清单含 STORE_DATA_DIR/memory.json 且内容来自业务目录', () => {
  const { cfgDir, backup } = aFixture();
  assert.ok(backup.manifest, '前置失败：清单缺失（见 A0）');
  const entry = companionFor(backup.manifest, path.join(cfgDir, 'memory.json'));
  assert.ok(entry, '清单必须覆盖业务记忆 JSON ' + path.join(cfgDir, 'memory.json'));
  const asset = entry ? path.join(backup.assetsDir, entry.file) : null;
  assert.equal(
    asset && readJsonMarker(asset),
    'MEMORY-CONFIGURED',
    '快照记忆 JSON 内容必须来自业务目录（实际来自默认目录/未覆盖）'
  );
});

// ---- B 组夹具：快照含三组件 → 推进三组件 → 清空业务实例 → 恢复 ----
let B = null;
function bFixture() {
  if (B) return B;
  const base = fs.mkdtempSync(path.join(TMP, 'b-roundtrip-'));
  const runDir = path.join(base, 'run');
  const cfgDir = path.join(base, 'cfg');
  // runDir/data 空目录存在：复现报告「恢复退出 0」——restore 硬编码写 <cwd>/data，不会因目录缺失而崩
  fs.mkdirSync(path.join(runDir, 'data'), { recursive: true });
  fs.mkdirSync(cfgDir, { recursive: true });
  seedMarkers(path.join(cfgDir, 'app.sqlite'), [['task', 'TASK-V1']]);
  seedMarkers(path.join(cfgDir, 'authn.sqlite'), [['account', 'ACCOUNT-V1']]);
  fs.writeFileSync(path.join(cfgDir, 'memory.json'), JSON.stringify({ marker: 'MEMORY-V1' }), 'utf8');
  const backup = runBackup(runDir, cfgDir);
  // 快照后把三组件推进到 V2（模拟快照之后的新写入）
  seedMarkers(path.join(cfgDir, 'app.sqlite'), [['task', 'TASK-V2']]);
  seedMarkers(path.join(cfgDir, 'authn.sqlite'), [['account', 'ACCOUNT-V2']]);
  fs.writeFileSync(path.join(cfgDir, 'memory.json'), JSON.stringify({ marker: 'MEMORY-V2' }), 'utf8');
  // 验收口径：按清单恢复到空实例 → 清空业务目录
  fs.rmSync(cfgDir, { recursive: true, force: true });
  const restore = runScript(RESTORE_SCRIPT, [backup.mainFile], { cwd: runDir, storeDataDir: cfgDir });
  B = { base, runDir, cfgDir, backup, restore };
  return B;
}

test('B0 护栏：快照含主库+账号库+记忆 JSON 三组件（应恒绿）', () => {
  const { cfgDir, backup } = bFixture();
  assert.equal(backup.code, 0, '备份进程退出 0，stderr: ' + firstLine(backup.stderr));
  assert.ok(backup.mainFile && backup.manifest, '快照与清单必须存在');
  assert.ok(companionFor(backup.manifest, path.join(cfgDir, 'authn.sqlite')), '清单覆盖账号库');
  assert.ok(companionFor(backup.manifest, path.join(cfgDir, 'memory.json')), '清单覆盖记忆 JSON');
});

test('B1 范围一致的完整恢复必须退出 0（当前绿：退出 0 掩盖了部分恢复）', () => {
  const { restore } = bFixture();
  assert.equal(restore.code, 0, '恢复进程退出 0，stderr: ' + firstLine(restore.stderr));
});

test('B2 恢复后主库（任务标记）回到快照时点', () => {
  const { cfgDir } = bFixture();
  assert.equal(
    readMarker(path.join(cfgDir, 'app.sqlite'), 'task'),
    'TASK-V1',
    '主库必须是快照时点值（实际业务目录未被恢复，读不到 TASK-V1）'
  );
});

test('B3 恢复后账号库回到快照时点', () => {
  const { cfgDir } = bFixture();
  assert.equal(
    readMarker(path.join(cfgDir, 'authn.sqlite'), 'account'),
    'ACCOUNT-V1',
    '账号库必须是快照时点值（实际仍是新值/缺失）'
  );
});

test('B4 恢复后记忆 JSON 回到快照时点', () => {
  const { cfgDir } = bFixture();
  assert.equal(
    readJsonMarker(path.join(cfgDir, 'memory.json')),
    'MEMORY-V1',
    '记忆 JSON 必须是快照时点值（实际仍是新值/缺失）'
  );
});

// ---- C 组夹具：组件缺失 / 范围未声明 → 显式失败 ----
let C = null;
function cFixture() {
  if (C) return C;
  const base = fs.mkdtempSync(path.join(TMP, 'c-scope-'));
  const runDir = path.join(base, 'run');
  const cfgDir = path.join(base, 'cfg');
  fs.mkdirSync(path.join(runDir, 'data'), { recursive: true });
  fs.mkdirSync(cfgDir, { recursive: true });
  seedMarkers(path.join(cfgDir, 'app.sqlite'), [['task', 'TASK-V1']]);
  seedMarkers(path.join(cfgDir, 'authn.sqlite'), [['account', 'ACCOUNT-V1']]);
  fs.writeFileSync(path.join(cfgDir, 'memory.json'), JSON.stringify({ marker: 'MEMORY-V1' }), 'utf8');
  const backup = runBackup(runDir, cfgDir);
  // C1：清单声明账号库，但快照资产被移除（模拟组件缺失）
  const authnEntry = backup.manifest ? companionFor(backup.manifest, path.join(cfgDir, 'authn.sqlite')) : null;
  const authnAsset = authnEntry ? path.join(backup.assetsDir, authnEntry.file) : null;
  if (authnAsset && fs.existsSync(authnAsset)) fs.rmSync(authnAsset, { force: true });
  const restoreMissing = runScript(RESTORE_SCRIPT, [backup.mainFile], { cwd: runDir, storeDataDir: cfgDir });
  // C2：裸主库文件（无 .assets/manifest.json，范围未声明）
  const bare = path.join(base, 'bare.sqlite');
  fs.copyFileSync(backup.mainFile, bare);
  const restoreBare = runScript(RESTORE_SCRIPT, [bare], { cwd: runDir, storeDataDir: cfgDir });
  C = { base, runDir, cfgDir, backup, restoreMissing, restoreBare };
  return C;
}

test('C1 清单声明的组件资产缺失：恢复必须非 0 退出并显式报错（当前退出 0 装成功）', () => {
  const { restoreMissing } = cFixture();
  assert.notEqual(restoreMissing.code, 0, '缺项恢复必须非 0 退出（实际退出 0，静默部分恢复）');
  assert.ok(
    (restoreMissing.stderr ?? '').trim().length > 0,
    '失败必须显式可见：stderr 非空（实际无任何报错）'
  );
});

test('C2 无清单裸主库文件（范围未声明）：恢复必须显式失败（当前退出 0）', () => {
  const { restoreBare } = cFixture();
  assert.notEqual(restoreBare.code, 0, '未声明范围的恢复必须非 0 退出（实际退出 0 装成功）');
});

// ---- D 组：恢复后校验函数契约（server/tomorrow/restoreVerify.js）----
const VERIFY_PATH = path.join(ROOT, 'server', 'tomorrow', 'restoreVerify.js');
let verifyMod = null;
let verifyLoadError = null;
if (fs.existsSync(VERIFY_PATH)) {
  try {
    verifyMod = await import(pathToFileURL(VERIFY_PATH).href);
  } catch (error) {
    verifyLoadError = error;
  }
}
const verifyRestoredScope = (verifyMod && typeof verifyMod.verifyRestoredScope === 'function')
  ? verifyMod.verifyRestoredScope
  : null;

function buildVerifyFixture() {
  const base = fs.mkdtempSync(path.join(TMP, 'd-verify-'));
  const assetsDir = path.join(base, 'snap.assets');
  const live = path.join(base, 'live');
  fs.mkdirSync(assetsDir, { recursive: true });
  fs.mkdirSync(live, { recursive: true });
  const mainSrc = path.join(base, 'src-main.sqlite');
  const authnSrc = path.join(base, 'src-authn.sqlite');
  const memSrc = path.join(base, 'src-memory.json');
  seedMarkers(mainSrc, [['task', 'TASK-V1']]);
  seedMarkers(authnSrc, [['account', 'ACCOUNT-V1']]);
  fs.writeFileSync(memSrc, JSON.stringify({ marker: 'MEMORY-V1' }), 'utf8');
  const put = (src, rel) => {
    const dst = path.join(assetsDir, rel);
    fs.copyFileSync(src, dst);
    return { file: rel, bytes: fs.statSync(dst).size, sha256: sha256File(dst) };
  };
  const mainEntry = put(mainSrc, 'main.sqlite');
  const authnEntry = { source: path.join(live, 'authn.sqlite'), ...put(authnSrc, 'authn.sqlite') };
  const memEntry = { source: path.join(live, 'memory.json'), ...put(memSrc, 'memory.json') };
  fs.copyFileSync(mainSrc, path.join(live, 'app.sqlite'));
  fs.copyFileSync(authnSrc, path.join(live, 'authn.sqlite'));
  fs.copyFileSync(memSrc, path.join(live, 'memory.json'));
  const manifest = {
    version: 1,
    source: { root: base, dataDir: live, mainDatabase: path.join(live, 'app.sqlite') },
    main: { file: 'main.sqlite', bytes: mainEntry.bytes, sha256: mainEntry.sha256 },
    companions: { sqlite: [authnEntry], json: [memEntry] },
  };
  fs.writeFileSync(path.join(assetsDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  return { base, assetsDir, live };
}

function requireVerify() {
  assert.ok(
    verifyRestoredScope,
    'server/tomorrow/restoreVerify.js 必须导出 verifyRestoredScope（现在缺失 → 红）'
  );
  return verifyRestoredScope;
}

test('D1 契约存在性：server/tomorrow/restoreVerify.js 可加载且导出 verifyRestoredScope', () => {
  if (!fs.existsSync(VERIFY_PATH)) {
    assert.fail('server/tomorrow/restoreVerify.js 不存在（契约要求新建该模块并导出 verifyRestoredScope）');
    return;
  }
  if (verifyLoadError) {
    assert.fail('restoreVerify.js 加载失败: ' + firstLine(verifyLoadError));
    return;
  }
  assert.equal(typeof verifyRestoredScope, 'function', '必须导出 verifyRestoredScope 函数');
});

test('D2 校验函数：三组件与快照一致 → ok:true 且 missing/mismatched/uncovered 全空', () => {
  const verify = requireVerify();
  if (!verify) return;
  const fx = buildVerifyFixture();
  const r = verify({
    assetsDir: fx.assetsDir,
    mainDbPath: path.join(fx.live, 'app.sqlite'),
    components: [path.join(fx.live, 'authn.sqlite'), path.join(fx.live, 'memory.json')],
  });
  assert.equal(r.ok, true, '一致时必须 ok:true，实际: ' + JSON.stringify(r));
  assert.deepEqual(r.missing, []);
  assert.deepEqual(r.mismatched, []);
  assert.deepEqual(r.uncovered, []);
});

test('D3 校验函数：主库与账号库内容被推进（字节不同）→ ok:false + mismatched 定位', () => {
  const verify = requireVerify();
  if (!verify) return;
  const fx = buildVerifyFixture();
  seedMarkers(path.join(fx.live, 'app.sqlite'), [['task', 'TASK-V2']]);
  seedMarkers(path.join(fx.live, 'authn.sqlite'), [['account', 'ACCOUNT-V2']]);
  const r = verify({
    assetsDir: fx.assetsDir,
    mainDbPath: path.join(fx.live, 'app.sqlite'),
    components: [path.join(fx.live, 'authn.sqlite'), path.join(fx.live, 'memory.json')],
  });
  assert.equal(r.ok, false, '内容不一致时必须 ok:false');
  assert.deepEqual(
    [...r.mismatched].sort(),
    [path.join(fx.live, 'app.sqlite'), path.join(fx.live, 'authn.sqlite')].sort(),
    'mismatched 必须定位主库与账号库'
  );
  assert.deepEqual(r.missing, []);
  assert.deepEqual(r.uncovered, []);
});

test('D4 校验函数：组件文件缺失 → ok:false + missing 定位', () => {
  const verify = requireVerify();
  if (!verify) return;
  const fx = buildVerifyFixture();
  fs.rmSync(path.join(fx.live, 'memory.json'), { force: true });
  const r = verify({
    assetsDir: fx.assetsDir,
    mainDbPath: path.join(fx.live, 'app.sqlite'),
    components: [path.join(fx.live, 'authn.sqlite'), path.join(fx.live, 'memory.json')],
  });
  assert.equal(r.ok, false, '组件缺失时必须 ok:false');
  assert.deepEqual(
    [...r.missing].sort(),
    [path.join(fx.live, 'memory.json')],
    'missing 必须定位缺失的记忆 JSON'
  );
  assert.deepEqual(r.mismatched, []);
  assert.deepEqual(r.uncovered, []);
});

test('D5 校验函数：业务组件不在清单（范围不符）→ ok:false + uncovered 定位', () => {
  const verify = requireVerify();
  if (!verify) return;
  const fx = buildVerifyFixture();
  const billing = path.join(fx.live, 'billing.sqlite');
  seedMarkers(billing, [['ledger', 'BILLING-V1']]);
  const r = verify({
    assetsDir: fx.assetsDir,
    mainDbPath: path.join(fx.live, 'app.sqlite'),
    components: [path.join(fx.live, 'authn.sqlite'), path.join(fx.live, 'memory.json'), billing],
  });
  assert.equal(r.ok, false, '范围不符时必须 ok:false');
  assert.deepEqual(
    [...r.uncovered].sort(),
    [billing],
    'uncovered 必须定位未覆盖的账本组件'
  );
  assert.deepEqual(r.missing, []);
  assert.deepEqual(r.mismatched, []);
});

test('D6 校验函数：缺/坏 manifest.json → { ok:false, reason:"invalid_manifest" } 且不抛异常', () => {
  const verify = requireVerify();
  if (!verify) return;
  const fxA = buildVerifyFixture();
  fs.rmSync(path.join(fxA.assetsDir, 'manifest.json'), { force: true });
  const r1 = verify({ assetsDir: fxA.assetsDir, mainDbPath: path.join(fxA.live, 'app.sqlite'), components: [] });
  assert.equal(r1.ok, false);
  assert.equal(r1.reason, 'invalid_manifest');
  assert.deepEqual(r1.missing, []);
  assert.deepEqual(r1.mismatched, []);
  assert.deepEqual(r1.uncovered, []);
  const fxB = buildVerifyFixture();
  fs.writeFileSync(path.join(fxB.assetsDir, 'manifest.json'), '{ 坏 JSON', 'utf8');
  assert.doesNotThrow(() => {
    const r2 = verify({ assetsDir: fxB.assetsDir, mainDbPath: path.join(fxB.live, 'app.sqlite'), components: [] });
    assert.equal(r2.ok, false);
    assert.equal(r2.reason, 'invalid_manifest');
  }, '坏清单必须返回 invalid_manifest 而不是抛异常');
});
