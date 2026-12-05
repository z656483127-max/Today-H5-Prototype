// 批次A 修复验收（JSON 后端）：任务内容权威版本 + 显式迁移 + 同值写不推进。
// 验收口径：
//   ① create 基线 version=1；显式合法 version 保留；get/list 投影一致；
//   ② 内容变化（name/description/checkpoint/非空 result）→ +1；读取/心跳/租约/状态不推进；
//   ③ 同值写返回 changed:false 且版本不变；null 按契约清空；陈旧 expectedVersion 仍 409（不能用同值绕过 CAS）；
//   ④ 旧任务显式迁移：写锁内先备份、原子写入、校验、可重复；GET/list 永不补写；合法版本不被覆盖；
//   ⑤ JSON 后端 store 初始化时迁移一次；非 JSON 后端选中时导入不写文件。
// 隔离：临时目录 + JSON 文件；不读仓内 data/；不联网；不启动 Next 进程。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-version-json-'));
const storeDir = path.join(dir, 'store');
fs.mkdirSync(storeDir, { recursive: true });
process.env.STORE_BACKEND = 'json';
process.env.STORE_DATA_DIR = storeDir;

// 先导入模块再写入旧格式文件：模块初始化时文件不存在 → 不产生写入；随后读取也永远不补写。
const { jsonStore, migrateTaskVersions } = await import('./json.js');
const dbPath = path.join(storeDir, 'app.db.json');
const backupDir = path.join(storeDir, 'backups');

test.after(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function writeLegacyDb(tasks) {
  fs.mkdirSync(storeDir, { recursive: true });
  fs.writeFileSync(dbPath, JSON.stringify({ seeded: true, seq: 0, batches: [], widgets: [], briefs: [], brief_preferences: [], feedbacks: [], feature_flags: [], ws_tickets: [], events: [], tasks }, null, 2), 'utf8');
}
function readDbFile() { return JSON.parse(fs.readFileSync(dbPath, 'utf8')); }
function backupFiles() { try { return fs.readdirSync(backupDir).sort(); } catch { return []; } }
function legacyTask(id, extra = {}) {
  return { object: 'task', id, conversationId: null, name: '旧任务-' + id, description: '旧描述', status: 'queued', taskType: 'plan', threadId: null, labels: [], outputFiles: [], createdAt: '2026-01-01T00:00:00.000Z', ...extra };
}

test('④旧任务：GET/list 零补写；显式迁移先备份+原子写+校验；可重复且保留合法版本', () => {
  writeLegacyDb([
    legacyTask('legacy-1'),
    legacyTask('legacy-zero', { version: 0 }),
    legacyTask('legacy-string', { version: '2' }),
    legacyTask('keep-legal', { version: 3 }),
  ]);
  const before = fs.readFileSync(dbPath, 'utf8');
  const legacy = jsonStore.tasks.get('legacy-1');
  assert.equal(legacy && Object.hasOwn(legacy, 'version'), false, 'GET 不得为旧行补写 version');
  assert.equal(jsonStore.tasks.list().find((t) => t.id === 'legacy-1') && Object.hasOwn(jsonStore.tasks.list().find((t) => t.id === 'legacy-1'), 'version'), false, 'list 不得为旧行补写 version');
  assert.equal(fs.readFileSync(dbPath, 'utf8'), before, 'GET/list 必须零写入（字节不变）');
  assert.deepEqual(backupFiles(), [], '仅读取不得产生备份');

  const migrated = migrateTaskVersions();
  assert.equal(migrated.ok, true, JSON.stringify(migrated));
  assert.equal(migrated.migrated, 3, '仅 3 条无合法版本的行建立 1 号基线');
  assert.ok(migrated.backupPath && fs.existsSync(migrated.backupPath), '迁移必须先备份且备份文件存在');
  assert.equal(fs.readFileSync(migrated.backupPath, 'utf8'), before, '备份内容必须是迁移前的原文件');
  const after = readDbFile();
  const byId = new Map(after.tasks.map((t) => [t.id, t]));
  assert.equal(byId.get('legacy-1').version, 1, '旧行建立 1 号基线');
  assert.equal(byId.get('legacy-zero').version, 1, '非法版本（0）建立 1 号基线');
  assert.equal(byId.get('legacy-string').version, 1, '非整数版本不得当合法版本（避免时间戳/字符串冒充）');
  assert.equal(byId.get('keep-legal').version, 3, '已有合法版本必须保留');
  assert.equal(jsonStore.tasks.get('legacy-1').version, 1, '迁移后 GET 读到持久化基线');
  assert.equal(jsonStore.tasks.list().length, 4);
  const tmpLeftovers = fs.readdirSync(storeDir).filter((f) => f.includes('.tmp-'));
  assert.deepEqual(tmpLeftovers, [], '原子写不得遗留 tmp 文件');
  assert.equal(fs.existsSync(dbPath + '.lock'), false, '迁移结束必须释放写锁');

  const migratedFile = fs.readFileSync(dbPath, 'utf8');
  const again = migrateTaskVersions();
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(again.migrated, 0, '重复迁移不再改动');
  assert.equal(again.alreadyMigrated, true);
  assert.equal(fs.readFileSync(dbPath, 'utf8'), migratedFile, '重复迁移字节不变');
  assert.equal(backupFiles().length, 1, '无待迁移行时不再新增备份');
});

test('④写锁：迁移遇到其他持有者的锁时拒绝写入，释放锁后可重试', () => {
  writeLegacyDb([legacyTask('locked-legacy')]);
  const before = fs.readFileSync(dbPath, 'utf8');
  fs.writeFileSync(dbPath + '.lock', String(process.pid), 'utf8');
  try {
    const blocked = migrateTaskVersions();
    assert.equal(blocked.ok, false, '锁被占用时迁移必须失败而不是抢写');
    assert.equal(blocked.code, 'storage_error');
    assert.equal(fs.readFileSync(dbPath, 'utf8'), before, '未拿到锁不得写文件');
  } finally {
    fs.unlinkSync(dbPath + '.lock');
  }
  const retried = migrateTaskVersions();
  assert.equal(retried.ok, true, JSON.stringify(retried));
  assert.equal(retried.migrated, 1);
});

test('④初始化迁移：JSON 后端导入时迁移一次；非 JSON 后端选中时导入不写文件', async () => {
  // JSON 后端选中：模块初始化显式迁移一次（非 GET 路径补写）
  writeLegacyDb([legacyTask('auto-legacy')]);
  const beforeAuto = fs.readFileSync(dbPath, 'utf8');
  await import('./json.js?auto-migrate-' + Date.now());
  assert.notEqual(fs.readFileSync(dbPath, 'utf8'), beforeAuto, 'JSON 后端初始化必须完成迁移');
  assert.equal(readDbFile().tasks.find((t) => t.id === 'auto-legacy').version, 1);

  // 非 JSON 后端选中（显式 sqlite）：导入不得改写 JSON 文件
  writeLegacyDb([legacyTask('no-auto-legacy')]);
  const beforeNoAuto = fs.readFileSync(dbPath, 'utf8');
  const backupsBefore = backupFiles().length;
  const previousBackend = process.env.STORE_BACKEND;
  process.env.STORE_BACKEND = 'sqlite';
  try {
    const isolated = await import('./json.js?no-auto-migrate-' + Date.now());
    assert.equal(isolated.jsonStore.tasks.get('no-auto-legacy') && Object.hasOwn(isolated.jsonStore.tasks.get('no-auto-legacy'), 'version'), false);
    assert.equal(fs.readFileSync(dbPath, 'utf8'), beforeNoAuto, '非 JSON 后端导入不得迁移/写入 JSON 库');
    assert.equal(backupFiles().length, backupsBefore, '非 JSON 后端导入不得产生备份');
    const explicit = isolated.migrateTaskVersions();
    assert.equal(explicit.ok, true, JSON.stringify(explicit));
    assert.equal(explicit.migrated, 1, '显式迁移在任何后端模式下都可重试');
  } finally {
    process.env.STORE_BACKEND = previousBackend;
  }
});

test('①投影 + ②推进：create 基线 1；内容变化 +1；读取/心跳/租约/状态不推进', () => {
  const created = jsonStore.tasks.create({ id: 'j-bump-1', name: '整理报价', description: 'v1', status: 'queued', taskType: 'plan' });
  assert.equal(created.ok, true);
  assert.equal(created.version, 1);
  const t1 = jsonStore.tasks.get('j-bump-1');
  assert.equal(t1.version, 1);
  assert.equal(typeof t1.updatedAt, 'string');
  assert.equal(jsonStore.tasks.list().find((t) => t.id === 'j-bump-1').version, 1);
  assert.equal(jsonStore.tasks.create({ id: 'j-bump-1', name: '不应覆盖', status: 'failed' }).created, false, '重复 create 不覆写');
  assert.equal(jsonStore.tasks.get('j-bump-1').name, '整理报价', '重复 create 不覆写用户编辑');

  jsonStore.tasks.get('j-bump-1'); // 普通读取
  assert.equal(jsonStore.tasks.get('j-bump-1').version, 1, '读取不推进');
  jsonStore.tasks.update('j-bump-1', { status: 'running' });
  assert.equal(jsonStore.tasks.get('j-bump-1').version, 1, 'status 不是内容，不推进');
  jsonStore.tasks.update('j-bump-1', { dueAt: 1_800_000_000_000 });
  assert.equal(jsonStore.tasks.get('j-bump-1').version, 1, 'dueAt 不是内容，不推进');
  const claimed = jsonStore.tasks.claimQueued({ taskId: 'j-bump-1', now: Date.now() });
  assert.ok(claimed, '可认领');
  assert.equal(jsonStore.tasks.get('j-bump-1').version, 1, '认领（状态/租约迁移）不推进');
  assert.equal(jsonStore.tasks.heartbeat({ taskId: 'j-bump-1', leaseToken: claimed.lease_token, now: Date.now() }).ok, true);
  assert.equal(jsonStore.tasks.get('j-bump-1').version, 1, '心跳不推进');
  jsonStore.tasks.update('j-bump-1', { name: '整理报价（改名）' });
  assert.equal(jsonStore.tasks.get('j-bump-1').version, 2, 'name 变化推进');
  jsonStore.tasks.update('j-bump-1', { description: 'v2' });
  assert.equal(jsonStore.tasks.get('j-bump-1').version, 3, 'description 变化推进');
  jsonStore.tasks.update('j-bump-1', { disposition: 'done' });
  assert.equal(jsonStore.tasks.get('j-bump-1').version, 3, 'disposition 不是内容，不推进');
  assert.equal(typeof jsonStore.tasks.get('j-bump-1').completedAt, 'string');
  jsonStore.tasks.update('j-bump-1', { dueAt: null });
  assert.equal(jsonStore.tasks.get('j-bump-1').dueAt, null, 'null 按契约清空');
  assert.equal(jsonStore.tasks.get('j-bump-1').version, 3, '清空 dueAt 不是内容，不推进');
});

test('③同值写：changed:false 且版本不变；null 清空是变化；未传不改；陈旧 CAS 仍 409', () => {
  const id = 'j-same-1';
  jsonStore.tasks.create({ id, name: '整理供应商', description: '原文', status: 'queued', taskType: 'plan' });
  const stamp = jsonStore.tasks.get(id).updatedAt;
  const sameName = jsonStore.tasks.update(id, { name: '整理供应商' });
  assert.deepEqual({ ok: sameName.ok, changed: sameName.changed, version: sameName.version }, { ok: true, changed: false, version: 1 });
  assert.equal(jsonStore.tasks.get(id).updatedAt, stamp, '同值写不得刷新 updatedAt');
  assert.equal(jsonStore.tasks.update(id, {}).changed, false, '未传不改');
  assert.equal(jsonStore.tasks.update(id, { status: 'queued' }).changed, false, '同值 status 不写');

  const cleared = jsonStore.tasks.update(id, { description: null });
  assert.equal(cleared.changed, true);
  assert.equal(cleared.version, 2, 'null 按契约清空属于内容变化');
  assert.equal(jsonStore.tasks.get(id).description, null);
  assert.equal(jsonStore.tasks.update(id, { description: null }).changed, false, '再次 null 清空为同值');
  assert.equal(jsonStore.tasks.get(id).version, 2);

  const staleSame = jsonStore.tasks.update(id, { description: null }, null, { expectedVersion: 1 });
  assert.equal(staleSame.ok, false);
  assert.equal(staleSame.code, 'version_conflict');
  assert.equal(staleSame.status, 409);
  assert.equal(staleSame.currentVersion, 2);
  assert.equal(jsonStore.tasks.get(id).version, 2, '陈旧 CAS 失败不得改写');
  assert.equal(jsonStore.tasks.update(id, { description: null, expectedVersion: 1 }).code, 'version_conflict', 'patch.expectedVersion 同样受 CAS 约束');
  const sameUnderCas = jsonStore.tasks.update(id, { description: null }, null, { expectedVersion: 2 });
  assert.deepEqual({ ok: sameUnderCas.ok, changed: sameUnderCas.changed, version: sameUnderCas.version }, { ok: true, changed: false, version: 2 });

  assert.equal(jsonStore.tasks.update(id, { name: null }).code, 'invalid_input', 'name NOT NULL 不得清空');
  assert.equal(jsonStore.tasks.get(id).name, '整理供应商');
});

test('②双后端对齐：claimDraft 物化任务基线 1；worker 非空 result → +1', () => {
  jsonStore.runs.create({ id: 'run-contract', operationId: 'op-contract', actor: 'alice', text: '整理合同', payloadHash: 'h', status: 'previewing' });
  const claimedDraft = jsonStore.runs.claimDraft({ id: 'run-contract', draftVersion: 0, taskId: 'plan-contract', queuedTask: { name: '整理合同', description: '整理合同' } });
  assert.equal(claimedDraft.ok, true);
  const materialized = jsonStore.tasks.get('plan-contract');
  assert.equal(materialized.version, 1, 'Run 确认物化的任务必须有 1 号基线');
  assert.equal(typeof materialized.updatedAt, 'string');
  const worker = jsonStore.tasks.claimQueued({ taskId: 'plan-contract', now: Date.now() });
  assert.ok(worker);
  const done = jsonStore.tasks.finishRun({ taskId: 'plan-contract', leaseToken: worker.lease_token, status: 'succeeded', result: { title: '整理合同' }, now: Date.now() });
  assert.deepEqual({ ok: done.ok, changed: done.changed, version: done.version }, { ok: true, changed: true, version: 2 });
});

test('②checkpoint/finishRun：结构化内容稳定比较；同值不推进；空 result 不推进', () => {
  const id = 'j-run-1';
  jsonStore.tasks.create({ id, name: '核对进度', description: 'x', status: 'queued', taskType: 'plan' });
  const claimed = jsonStore.tasks.claimQueued({ taskId: id, now: Date.now() });
  assert.ok(claimed);
  const now = Date.now();
  const cp1 = jsonStore.tasks.checkpoint({ taskId: id, leaseToken: claimed.lease_token, data: { step: 'scan', detail: { b: 2, a: 1 } }, now });
  assert.equal(cp1.ok, true);
  assert.equal(cp1.changed, true);
  assert.equal(cp1.version, 2, 'checkpoint 内容写入推进');
  const cp2 = jsonStore.tasks.checkpoint({ taskId: id, leaseToken: claimed.lease_token, data: { detail: { a: 1, b: 2 }, step: 'scan' }, now });
  assert.equal(cp2.changed, false, '结构化同值（键序不同）不推进');
  assert.equal(cp2.version, 2);
  assert.equal(jsonStore.tasks.get(id).version, 2);
  const cp3 = jsonStore.tasks.checkpoint({ taskId: id, leaseToken: claimed.lease_token, data: { step: 'scan2' }, now });
  assert.equal(cp3.version, 3);

  const finish1 = jsonStore.tasks.finishRun({ taskId: id, leaseToken: claimed.lease_token, status: 'queued', result: { error: 'retry', retryable: true }, now });
  assert.equal(finish1.changed, true);
  assert.equal(finish1.version, 4, '非空 result 推进');
  const reclaimed = jsonStore.tasks.claimQueued({ taskId: id, now: Date.now() });
  assert.ok(reclaimed);
  const finish2 = jsonStore.tasks.finishRun({ taskId: id, leaseToken: reclaimed.lease_token, status: 'queued', result: { retryable: true, error: 'retry' }, now: Date.now() });
  assert.equal(finish2.changed, false, '同值 result 不再推进');
  assert.equal(finish2.version, 4);
  const reclaimed2 = jsonStore.tasks.claimQueued({ taskId: id, now: Date.now() });
  assert.ok(reclaimed2);
  const finish3 = jsonStore.tasks.finishRun({ taskId: id, leaseToken: reclaimed2.lease_token, status: 'failed', result: null, now: Date.now() });
  assert.equal(finish3.ok, true);
  assert.equal(finish3.changed, false, '空 result 状态回落不推进');
  assert.equal(finish3.version, 4);

  // checkpoint 数据未传 → 不写
  const id2 = 'j-run-2';
  jsonStore.tasks.create({ id: id2, name: '无数据', status: 'queued', taskType: 'plan' });
  const c2 = jsonStore.tasks.claimQueued({ taskId: id2, now: Date.now() });
  const noData = jsonStore.tasks.checkpoint({ taskId: id2, leaseToken: c2.lease_token, data: undefined, now: Date.now() });
  assert.equal(noData.changed, false);
  assert.equal(jsonStore.tasks.get(id2).version, 1);
});
