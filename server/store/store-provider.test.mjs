// store-provider.test.mjs —— 存储后端 provider 接口预留（cc 指派 ①）验收：
//   默认只注册 sqlite/json；STORE_BACKEND=webdav|s3 扩展位未注入 → 显式"未实现"错误（不静默回落）；
//   扩展位可注入（registerStoreProvider 后 resolveStore 返回注入实现）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const {
  RESERVED_STORE_BACKENDS,
  STORE_PROVIDER_METHODS,
  validateStoreProvider,
  storeUnimplementedError,
  createUnimplementedStore,
  registerStoreProvider,
  registeredStoreProvider,
  listRegisteredStoreProviders,
} = await import('./provider.js');

const saved = { STORE_BACKEND: process.env.STORE_BACKEND, STORE_DATA_DIR: process.env.STORE_DATA_DIR };
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-provider-'));

async function loadIndex(envPatch, tag) {
  for (const [key, value] of Object.entries(envPatch)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  return import(pathToFileURL(path.join(HERE, 'index.js')).href + '?case=' + encodeURIComponent(tag));
}

test('provider 契约形状：validateStoreProvider 拒绝缺 get/set/scan 的实现（显式，不静默）', () => {
  assert.deepEqual(STORE_PROVIDER_METHODS, ['get', 'set', 'scan']);
  assert.equal(validateStoreProvider(null).ok, false);
  assert.equal(validateStoreProvider({}).ok, false);
  assert.equal(validateStoreProvider({ get() {}, set() {} }).ok, false);
  assert.equal(validateStoreProvider({ get() {}, set() {}, scan: 'not-a-fn' }).ok, false);
  assert.equal(validateStoreProvider({ get() {}, set() {}, scan() {} }).ok, true);
});

test('registerStoreProvider 对非法实现抛显式 TypeError', () => {
  assert.throws(() => registerStoreProvider('bad', {}), TypeError);
  assert.throws(() => registerStoreProvider('bad2', { get() {} }), TypeError);
  assert.throws(() => registerStoreProvider('bad3', null), TypeError);
});

test('storeUnimplementedError 形状：ok:false + code + 人话 message（含后端名）', () => {
  const err = storeUnimplementedError('webdav');
  assert.equal(err.ok, false);
  assert.equal(err.code, 'store.unimplemented');
  assert.match(err.message, /webdav/);
  assert.match(err.message, /未实现/);
});

test('createUnimplementedStore：任意方法调用（含领域方法链）返回显式错误，不抛、不返回 undefined', () => {
  const s = createUnimplementedStore('s3');
  assert.equal(s.backend, 's3');
  assert.equal(s.unimplemented, true);
  assert.equal(typeof s.then, 'undefined');
  for (const r of [s.get('k'), s.set('k', { v: 1 }), s.scan({ prefix: 'a' }), s.batches.list(), s.briefs.list()]) {
    assert.equal(r.ok, false);
    assert.equal(r.code, 'store.unimplemented');
    assert.match(r.message, /s3/);
  }
});

test('扩展位枚举：RESERVED_STORE_BACKENDS = webdav|s3（冻结）', () => {
  assert.deepEqual(RESERVED_STORE_BACKENDS, ['webdav', 's3']);
  assert.ok(Object.isFrozen(RESERVED_STORE_BACKENDS));
});

test('默认注册不变：STORE_BACKEND=json → jsonStore；sqlite 解析与历史口径一致', async () => {
  process.env.STORE_DATA_DIR = tmpDir;
  const json = await loadIndex({ STORE_BACKEND: 'json' }, 'json');
  assert.equal(json.storeBackend, 'json');
  assert.equal(json.store, json.jsonStore);
  const sqlite = await loadIndex({ STORE_BACKEND: 'sqlite' }, 'sqlite');
  assert.equal(sqlite.resolveStoreBackend(), sqlite.sqliteAvailable() ? 'sqlite' : 'json');
  assert.equal(sqlite.resolveStoreBackend() === 'sqlite' ? sqlite.store : json.store, sqlite.sqliteAvailable() ? sqlite.sqliteStore : sqlite.jsonStore);
});

test('webdav 扩展位：未注入 → 显式未实现错误，不静默回落、不落盘', async () => {
  process.env.STORE_DATA_DIR = tmpDir;
  const mod = await loadIndex({ STORE_BACKEND: 'webdav' }, 'webdav');
  assert.equal(mod.storeBackend, 'webdav');
  assert.notEqual(mod.store, mod.sqliteStore);
  assert.notEqual(mod.store, mod.jsonStore);
  for (const r of [mod.store.get('k'), mod.store.set('k', 1), mod.store.scan({})]) {
    assert.equal(r.ok, false);
    assert.equal(r.code, 'store.unimplemented');
    assert.match(r.message, /webdav/);
  }
  assert.equal(fs.existsSync(path.join(tmpDir, 'app.db.json')), false, '未实现后端不得写 JSON 库');
});

test('s3 扩展位：同样显式未实现（不静默）', async () => {
  const mod = await loadIndex({ STORE_BACKEND: 's3' }, 's3');
  assert.equal(mod.storeBackend, 's3');
  const r = mod.store.get('x');
  assert.equal(r.ok, false);
  assert.equal(r.code, 'store.unimplemented');
  assert.match(r.message, /s3/);
});

test('未知后端也不静默回落（fail-closed）', async () => {
  const mod = await loadIndex({ STORE_BACKEND: 'invented' }, 'invented');
  assert.equal(mod.storeBackend, 'invented');
  assert.equal(mod.store.batches.list().code, 'store.unimplemented');
});

test('扩展位可注入：registerStoreProvider 后 resolveStore 返回注入实现（get/set/scan 委托）', async () => {
  const calls = [];
  const fake = {
    get(key) { calls.push(['get', key]); return { ok: true, value: 42 }; },
    set(key, value) { calls.push(['set', key]); return { ok: true, value }; },
    scan(query) { calls.push(['scan', query]); return { ok: true, rows: [] }; },
  };
  registerStoreProvider('webdav', fake);
  assert.equal(registeredStoreProvider('webdav'), fake);
  assert.ok(listRegisteredStoreProviders().includes('webdav'));
  const mod = await loadIndex({ STORE_BACKEND: 'webdav' }, 'webdav-injected');
  assert.equal(mod.store, fake, '注入后 store 即注入的 provider');
  assert.deepEqual(mod.store.get('k'), { ok: true, value: 42 });
  assert.deepEqual(calls[0], ['get', 'k']);
  assert.deepEqual(mod.store.scan({ prefix: 'a' }), { ok: true, rows: [] });
  assert.deepEqual(calls[1], ['scan', { prefix: 'a' }]);
});

test('收尾：还原进程环境（不影响同进程后续用例）', () => {
  for (const key of ['STORE_BACKEND', 'STORE_DATA_DIR']) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});
