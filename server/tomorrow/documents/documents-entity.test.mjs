// D1 文档实体化契约测试（2026-12-12 DSH，S2：17 用例，覆盖 S0 v4 §四）。
// 守什么：
//   contract：标题归一/格式白名单/文件名/版本推进/状态机；
//   store：新建 v1 / 新版本 v2v3 / 恢复 append-only / 改名冲突 / 软删 410 / 归档可重建 / owner 隔离 / 并发连续 / deleted 全端点 410；
//   service：真实渲染建文档 / 改正文同 docId / 恢复复刻 / 未知字段 400 / format 不可改 400 / 空正文 422。
// 隔离：全部临时目录（STORE_DATA_DIR + GENERATE_ARTIFACTS_DIR）；不启动 HTTP。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-entity-'));
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: path.join(dir, 'store'),
  GENERATE_ARTIFACTS_DIR: path.join(dir, 'artifacts'),
  TOMORROW_DOC_ENTITY: '1',
});
fs.mkdirSync(process.env.STORE_DATA_DIR, { recursive: true });
fs.mkdirSync(process.env.GENERATE_ARTIFACTS_DIR, { recursive: true });

const { ensureSqlite } = await import('../../store/sqlite.js');
const { normalizeTitle, isFormat, docFilename, nextVersion, transitionStatus } = await import('./entityContract.js');
const store = await import('./entityStore.js');
const service = await import('./entityService.js');

const OWNER = 'own-doc-test';
const OWNER_B = 'own-doc-test-b';
const MD = '# 标题\n\n- 第一项\n- 第二项\n\n正文一段。';

test('① contract：标题归一/格式白名单/文件名', () => {
  assert.equal(normalizeTitle('  周报.pptx  '), '周报');
  assert.equal(normalizeTitle('a   b'), 'a b');
  assert.equal(normalizeTitle(''), null);
  assert.equal(normalizeTitle('x'.repeat(200)), null);
  assert.equal(isFormat('pptx'), true);
  assert.equal(isFormat('html'), false);
  assert.equal(docFilename('周报', 'pptx'), '周报.pptx');
});

test('② contract：版本推进/状态机（deleted 终态）', () => {
  assert.equal(nextVersion(0), 1);
  assert.equal(nextVersion(1), 2);
  assert.equal(nextVersion(undefined), 1);
  assert.equal(transitionStatus('active', 'archived'), 'archived');
  assert.equal(transitionStatus('archived', 'active'), 'active');
  assert.equal(transitionStatus('deleted', 'active'), null);
  assert.equal(transitionStatus('active', 'deleted'), 'deleted');
});

test('③ store：新建文档 + v1', () => {
  const r = store.createDocWithFirstVersion({ owner: OWNER, title: '测试文档A', format: 'docx', artifactHash: 'hash-a1', filename: '测试文档A.docx' });
  assert.equal(r.ok, true);
  assert.equal(r.version, 1);
  assert.equal(r.doc.currentVersion, 1);
  assert.equal(r.doc.status, 'active');
});

test('④ store：追加 v2/v3 + 历史 3 条', () => {
  const created = store.createDocWithFirstVersion({ owner: OWNER, title: '测试文档B', format: 'pptx', artifactHash: 'hash-b1' });
  const docId = created.doc.docId;
  const v2 = store.appendVersion({ owner: OWNER, docId, artifactHash: 'hash-b2' });
  const v3 = store.appendVersion({ owner: OWNER, docId, artifactHash: 'hash-b3' });
  assert.equal(v2.version, 2);
  assert.equal(v3.version, 3);
  const detail = store.getDoc({ owner: OWNER, docId });
  assert.equal(detail.versions.length, 3);
  assert.equal(detail.doc.currentVersion, 3);
  assert.deepEqual(detail.versions.map((v) => v.version), [3, 2, 1]);
});

test('⑤ store：恢复 = append-only 新版本指向旧 hash', () => {
  const created = store.createDocWithFirstVersion({ owner: OWNER, title: '测试文档C', format: 'pdf', artifactHash: 'hash-c1' });
  const docId = created.doc.docId;
  store.appendVersion({ owner: OWNER, docId, artifactHash: 'hash-c2' });
  const v1 = store.getVersion({ owner: OWNER, docId, version: 1 });
  assert.equal(v1.ok, true);
  const restored = store.appendVersion({ owner: OWNER, docId, artifactHash: v1.version.artifactHash, note: 'restoredFrom=1' });
  assert.equal(restored.version, 3);
  assert.equal(restored.doc.currentVersion, 3);
  const v3 = store.getVersion({ owner: OWNER, docId, version: 3 });
  assert.equal(v3.version.artifactHash, 'hash-c1');
  assert.equal(v3.version.note, 'restoredFrom=1');
});

test('⑥ store：改名冲突 409', () => {
  store.createDocWithFirstVersion({ owner: OWNER, title: '重名测试1', format: 'docx', artifactHash: 'h1' });
  const b = store.createDocWithFirstVersion({ owner: OWNER, title: '重名测试2', format: 'docx', artifactHash: 'h2' });
  const r = store.renameDoc({ owner: OWNER, docId: b.doc.docId, title: '重名测试1' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'doc.title_conflict');
});

test('⑦ store：软删 → 410（getDoc/gone）', () => {
  const created = store.createDocWithFirstVersion({ owner: OWNER, title: '删除测试', format: 'docx', artifactHash: 'h-del' });
  const docId = created.doc.docId;
  const del = store.setStatus({ owner: OWNER, docId, status: 'deleted' });
  assert.equal(del.ok, true);
  const after = store.getDoc({ owner: OWNER, docId });
  assert.equal(after.ok, false);
  assert.equal(after.code, 'doc.gone');
});

test('⑧ store：归档 → 同标题可新建（新 docId）', () => {
  const a = store.createDocWithFirstVersion({ owner: OWNER, title: '归档测试', format: 'docx', artifactHash: 'h-arc1' });
  const arc = store.setStatus({ owner: OWNER, docId: a.doc.docId, status: 'archived' });
  assert.equal(arc.ok, true);
  const b = store.createDocWithFirstVersion({ owner: OWNER, title: '归档测试', format: 'docx', artifactHash: 'h-arc2' });
  assert.equal(b.ok, true);
  assert.notEqual(b.doc.docId, a.doc.docId);
});

test('⑨ store：owner 隔离（A 的 docId 在 B 全 404）', () => {
  const a = store.createDocWithFirstVersion({ owner: OWNER, title: '隔离测试', format: 'docx', artifactHash: 'h-iso' });
  const docId = a.doc.docId;
  assert.equal(store.getDoc({ owner: OWNER_B, docId }).code, 'doc.not_found');
  assert.equal(store.getVersion({ owner: OWNER_B, docId, version: 1 }).code, 'doc.not_found');
  assert.equal(store.renameDoc({ owner: OWNER_B, docId, title: 'x' }).code, 'doc.not_found');
  assert.equal(store.setStatus({ owner: OWNER_B, docId, status: 'archived' }).code, 'doc.not_found');
  assert.equal(store.appendVersion({ owner: OWNER_B, docId, artifactHash: 'h-x' }).code, 'doc.not_found');
});

test('⑩ store：并发追加 → 版本连续不重复', async () => {
  const created = store.createDocWithFirstVersion({ owner: OWNER, title: '并发测试', format: 'docx', artifactHash: 'h-con1' });
  const docId = created.doc.docId;
  const results = await Promise.all([
    Promise.resolve().then(() => store.appendVersion({ owner: OWNER, docId, artifactHash: 'h-con2' })),
    Promise.resolve().then(() => store.appendVersion({ owner: OWNER, docId, artifactHash: 'h-con3' })),
  ]);
  const okVersions = results.filter((r) => r.ok).map((r) => r.version).sort();
  const detail = store.getDoc({ owner: OWNER, docId });
  const versions = detail.versions.map((v) => v.version).sort((a, b) => a - b);
  assert.deepEqual(versions, [1, 2, 3], '版本必须 1..3 连续');
  assert.equal(detail.doc.currentVersion, 3);
  assert.ok(okVersions.length >= 1);
});

test('⑪ store：deleted 全端点 410', () => {
  const created = store.createDocWithFirstVersion({ owner: OWNER, title: '全端点删除', format: 'docx', artifactHash: 'h-g1' });
  const docId = created.doc.docId;
  store.setStatus({ owner: OWNER, docId, status: 'deleted' });
  assert.equal(store.getDoc({ owner: OWNER, docId }).code, 'doc.gone');
  assert.equal(store.getVersion({ owner: OWNER, docId, version: 1 }).code, 'doc.gone');
  assert.equal(store.appendVersion({ owner: OWNER, docId, artifactHash: 'h-g2' }).code, 'doc.gone');
  assert.equal(store.renameDoc({ owner: OWNER, docId, title: 'y' }).code, 'doc.gone');
  assert.equal(store.setStatus({ owner: OWNER, docId, status: 'active' }).code, 'doc.gone');
});

test('⑫ service：真实渲染建文档（pptx）', async () => {
  const r = await service.createDocument({ owner: OWNER, body: { format: 'pptx', title: '服务测试PPT', markdown: MD } });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.version, 1);
  assert.match(r.artifactHash, /^[A-Za-z0-9_-]+$/);
  const detail = service.getDocument({ owner: OWNER, docId: r.doc.docId });
  assert.equal(detail.ok, true);
  assert.equal(detail.versions.length, 1);
});

test('⑬ service：改正文 → 同 docId 新版本（标题不变）', async () => {
  const created = await service.createDocument({ owner: OWNER, body: { format: 'docx', title: '服务改版', markdown: MD } });
  assert.equal(created.ok, true, JSON.stringify(created));
  const docId = created.doc.docId;
  const updated = await service.updateDocument({ owner: OWNER, docId, body: { markdown: MD + '\n追加一段。', note: '加了结论' } });
  assert.equal(updated.ok, true, JSON.stringify(updated));
  assert.equal(updated.doc.docId, docId);
  assert.equal(updated.version, 2);
  assert.equal(updated.doc.title, '服务改版');
});

test('⑭ service：恢复复刻（append-only）', async () => {
  const created = await service.createDocument({ owner: OWNER, body: { format: 'pdf', title: '服务恢复', markdown: MD } });
  const docId = created.doc.docId;
  await service.updateDocument({ owner: OWNER, docId, body: { markdown: MD + '\n第二次。' } });
  const restored = service.restoreVersion({ owner: OWNER, docId, version: 1 });
  assert.equal(restored.ok, true, JSON.stringify(restored));
  assert.equal(restored.version, 3);
  assert.equal(restored.restoredFrom, 1);
  const v3 = store.getVersion({ owner: OWNER, docId, version: 3 });
  assert.equal(v3.version.note, 'restoredFrom=1');
});

test('⑮ service：未知字段 400', async () => {
  const r = await service.createDocument({ owner: OWNER, body: { format: 'docx', title: 'x', markdown: MD, evil: 1 } });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'doc.invalid_input');
  assert.equal(r.status, 400);
});

test('⑯ service：format 不可改（400）', async () => {
  const created = await service.createDocument({ owner: OWNER, body: { format: 'docx', title: '格式不可改', markdown: MD } });
  const r = await service.updateDocument({ owner: OWNER, docId: created.doc.docId, body: { markdown: MD, format: 'pptx' } });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'doc.format_immutable');
});

test('⑰ service：空正文 422', async () => {
  const r = await service.createDocument({ owner: OWNER, body: { format: 'docx', title: '空正文', markdown: '   ' } });
  assert.equal(r.ok, false);
  assert.equal(r.status, 422);
});

test('⑱ 开关关（TOMORROW_DOC_ENTITY=0）→ 不实体化（加性回归）', () => {
  // 用真实产物 hash（测试内已生成的任一文档版本）
  const any = store.listDocs({ owner: OWNER, status: 'active' });
  assert.equal(any.ok, true);
  const hash = (() => {
    const d = store.getDoc({ owner: OWNER, docId: any.items[0].docId });
    return d.versions[0].artifactHash;
  })();
  const before = store.listDocs({ owner: OWNER, status: 'active' }).count;
  const prev = process.env.TOMORROW_DOC_ENTITY;
  process.env.TOMORROW_DOC_ENTITY = '0';
  try {
    const r = service.persistToEntity({ owner: OWNER, format: 'docx', title: '开关关测试', artifactHash: hash });
    assert.equal(r.ok, true);
    assert.equal(r.skipped, true, '开关关必须 skipped');
    const after = store.listDocs({ owner: OWNER, status: 'active' }).count;
    assert.equal(after, before, '开关关不得新建文档');
  } finally {
    process.env.TOMORROW_DOC_ENTITY = prev;
  }
});

test.after(() => {
  try { globalThis.__todaySqlite?.close(); } catch { /* ignore */ }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});
