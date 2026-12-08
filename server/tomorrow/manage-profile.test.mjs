// 管理旁路资料写口（P1-1）：MANAGE_BYPASS=1 时 profile 写口（称呼/身份）迁到新管理 CAS 权威，
// 与偏好写口同一模式：expectedVersion+expectedHash+operationId；缺 operationId→409 version_required；
// 撤权→403 capability_denied；版本/哈希失配→409 version_conflict（不静默 200、不静默覆盖）；
// 同 operationId 同载荷幂等重放。关态（MANAGE_BYPASS!=1）保持旧 explicitPrefs 直写，且不读写管理权威。
// 隔离：临时目录 + SQLite；不读仓内 .data/；不联网；不启动 Next 进程（路由/中间件直接调用）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'manage-profile-'));
const NOW = 1_800_000_000_000;
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_SCENE_PATH = path.join(dir, 'scene.json');
process.env.TOMORROW_PROFILE_PATH = path.join(dir, 'person-profile.json');
process.env.TOMORROW_SUPPRESSION_PATH = path.join(dir, 'suppression.json');
process.env.P5_SESSION_SECRET = 'manage-profile-secret';
process.env.TOMORROW_DEMO_SESSION = '1';
process.env.TOMORROW_AUTHN_ENABLED = '0';
process.env.MANAGE_BYPASS = '1';
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      if (specifier.startsWith('@/')) {
        const base = path.join(ROOT, specifier.slice(2));
        for (const candidate of [base + '.js', path.join(base, 'index.js')]) if (fs.existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true };
        return { url: pathToFileURL(base).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

const imp = (...parts) => import(pathToFileURL(path.join(ROOT, ...parts)).href);
const { store } = await imp('server', 'store', 'index.js');
const auth = await imp('server', 'p5', 'auth.js');
const profileApp = await imp('server', 'tomorrow', 'application', 'profile.js');
const profileRoute = await imp('app', 'api', 'tomorrow', 'profile', 'route.js');
const { writeManagedProfileFields } = await imp('server', 'tomorrow', 'readModels', 'profile.js');
const { storeForOwner } = await imp('server', 'tomorrow', 'authn', 'ownerStore.js');

test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } });

const TOKEN = auth.issueSession('demo-operator');
const snapshot = (actor) => store.managementPreferences.read(actor).snapshot;
const cas = (actor, operationId, payload, snap = snapshot(actor)) => store.managementPreferences.compareAndSet({
  actor, operationId, expectedVersion: snap.version, expectedHash: snap.contentHash, payload, nowMs: NOW,
});
const grant = (actor, operationId) => cas(actor, operationId, { type: 'grant', capabilityId: 'preferences.edit', state: 'granted', expectedCapabilityVersion: 0 });
const revoke = (actor, operationId) => cas(actor, operationId, {
  type: 'grant', capabilityId: 'preferences.edit', state: 'revoked',
  expectedCapabilityVersion: store.managementPreferences.read(actor).state.capabilities['preferences.edit'].version,
});
const pick = (snap) => ({ expectedVersion: snap.version, expectedHash: snap.contentHash });
const mk = (method, url, { body, token = TOKEN } = {}) => new Request('http://local' + url, {
  method,
  headers: { ...(token ? { 'x-p5-session': token } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
  body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
});
const call = async (res) => ({ status: res.status, body: await res.json().catch(() => null) });
const entriesOf = (actor) => snapshot(actor).content.preferenceEntries || {};

// ============ 1. 开态真生效（HTTP 真入口）：POST 200 且 GET/消费者真读到；旧表零写入 ============
test('开态真生效：profile POST 走新 CAS，GET 与旧读口都读到称呼/身份，旧 explicitPrefs 表零写入', async () => {
  const actor = 'demo-operator';
  assert.equal(grant(actor, 'profile-grant').ok, true);
  let stamp = snapshot(actor);
  const saved = await call(await profileRoute.POST(mk('POST', '/api/tomorrow/profile', {
    body: { userName: '小明', identity: '上班族', operationId: 'profile-save-1', ...pick(stamp) },
  })));
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.object, 'profile');
  assert.equal(saved.body.userName, '小明');
  assert.equal(saved.body.identity, '上班族');

  const after = snapshot(actor);
  assert.equal(after.version, stamp.version + 1, '一次资料保存只提交一个版本（两条条目原子同生）');
  assert.equal(entriesOf(actor)['profile-name'].text, '称呼：小明');
  assert.equal(entriesOf(actor)['profile-identity'].text, '身份：上班族');
  assert.equal(store.managementPreferences.read(actor).state.receipts['profile-save-1'].version, after.version, '留回执，可按 operationId 重放');

  const got = await call(await profileRoute.GET(mk('GET', '/api/tomorrow/profile')));
  assert.equal(got.status, 200);
  assert.equal(got.body.userName, '小明', 'GET 真读到新权威');
  assert.equal(got.body.identity, '上班族');
  assert.ok(Array.isArray(got.body.layers) && got.body.layers.length === 4, '四层读模型不因写口迁移而变化');
  assert.equal(store.explicitPrefs.get('profile-name'), null, '旧 explicitPrefs 表不写入（新权威不是旧表）');
  assert.ok(storeForOwner(actor).explicitPrefs.listByOwner(actor).some((row) => row.text === '称呼：小明'), 'chat 称呼消费的旧读口合并到新权威');

  // 显式清空 = 删（新权威里留墓碑 null），读回未设置
  stamp = snapshot(actor);
  const cleared = await call(await profileRoute.POST(mk('POST', '/api/tomorrow/profile', {
    body: { userName: null, operationId: 'profile-clear-1', ...pick(stamp) },
  })));
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.userName, '');
  assert.equal(entriesOf(actor)['profile-name'], null, '清空只留墓碑（null）');
  assert.equal((await call(await profileRoute.GET(mk('GET', '/api/tomorrow/profile')))).body.userName, '');
});

// ============ 2. 幂等重放 / 同 operationId 异载荷冲突 / 版本失配 ============
test('开态重放与冲突：同 operationId 同载荷幂等；异载荷 409；版本失配 409 且不改写', async () => {
  const actor = 'demo-operator';
  const stamp = snapshot(actor);
  const input = { userName: '小赵', identity: '自由职业', operationId: 'profile-replay-1', ...pick(stamp) };
  const first = await call(await profileRoute.POST(mk('POST', '/api/tomorrow/profile', { body: input })));
  assert.equal(first.status, 200);
  const versionAfter = snapshot(actor).version;

  const replay = await call(await profileRoute.POST(mk('POST', '/api/tomorrow/profile', { body: input })));
  assert.equal(replay.status, 200);
  assert.equal(replay.body.userName, '小赵');
  assert.equal(snapshot(actor).version, versionAfter, '同 operationId 同载荷重放不再加版本');

  const alt = await call(await profileRoute.POST(mk('POST', '/api/tomorrow/profile', { body: { ...input, userName: '冒名' } })));
  assert.equal(alt.status, 409);
  assert.equal(alt.body.code, 'operation_conflict');
  assert.equal(entriesOf(actor)['profile-name'].text, '称呼：小赵', '冲突不改写（不静默覆盖）');

  const raceStamp = snapshot(actor);
  const raced = { identity: '学生', ...pick(raceStamp), operationId: 'profile-race-1' };
  const one = await call(await profileRoute.POST(mk('POST', '/api/tomorrow/profile', { body: raced })));
  const two = await call(await profileRoute.POST(mk('POST', '/api/tomorrow/profile', { body: { ...raced, operationId: 'profile-race-2' } })));
  assert.equal(one.status, 200);
  assert.equal(two.status, 409);
  assert.equal(two.body.code, 'version_conflict');
  assert.equal(entriesOf(actor)['profile-identity'].text, '身份：学生', '同版本并发只允许一个成功');
});

// ============ 3. 权限拒绝：缺 CAS / 未授权 / 撤权 ============
test('开态权限拒绝：缺 operationId 409 version_required；未授权与撤权 403 capability_denied，均不写入', async () => {
  const actor = 'demo-operator';
  const before = snapshot(actor);
  const noCas = await call(await profileRoute.POST(mk('POST', '/api/tomorrow/profile', { body: { userName: '没版本' } })));
  assert.equal(noCas.status, 409);
  assert.equal(noCas.body.code, 'version_required');
  assert.equal(snapshot(actor).version, before.version, '缺 CAS 参数不再静默 200，也不写入');

  const deniedActor = 'profile-denied-owner';
  const empty = snapshot(deniedActor);
  const denied = profileApp.updateProfile(deniedActor, { userName: '未授权', operationId: 'profile-denied-1', ...pick(empty) });
  assert.equal(denied.status, 403, JSON.stringify(denied.body));
  assert.equal(denied.body.code, 'capability_denied', '未授权（默认拒绝）不得写资料');
  assert.equal(snapshot(deniedActor).version, 0);
  assert.deepEqual(entriesOf(deniedActor), {});

  assert.equal(grant(deniedActor, 'profile-denied-grant').ok, true);
  assert.equal(revoke(deniedActor, 'profile-denied-revoke').ok, true);
  const revoked = profileApp.updateProfile(deniedActor, { userName: '撤权后', operationId: 'profile-denied-2', ...pick(snapshot(deniedActor)) });
  assert.equal(revoked.status, 403);
  assert.equal(revoked.body.code, 'capability_denied', '撤权后拒绝（授权逐次核验，不靠总开关）');
  assert.deepEqual(entriesOf(deniedActor), {}, '拒绝不产生任何写入');
});

// ============ 4. 关态零变化：旧 explicitPrefs 直写路径原样，不读不写管理权威 ============
test('关态零变化：MANAGE_BYPASS 关 → 旧 explicitPrefs 直写/清除原样，管理权威一字节不动', () => {
  const original = process.env.MANAGE_BYPASS;
  try {
    process.env.MANAGE_BYPASS = '0';
    const actor = 'off-owner';
    const empty = snapshot(actor);
    const created = profileApp.updateProfile(actor, { userName: '小红' });
    assert.equal(created.status, 200);
    assert.equal(created.body.userName, '小红');
    assert.equal(store.explicitPrefs.get('profile-name').text, '称呼：小红', '关态仍写旧 explicitPrefs 表');
    assert.deepEqual(snapshot(actor), empty, '关态不触碰管理 CAS 权威');

    // 关态即使带 CAS 参数也不改道（不会因多传字段报错或迁移写入）
    const extra = profileApp.updateProfile(actor, { identity: '自由职业', operationId: 'off-op', expectedVersion: 0, expectedHash: 'h' });
    assert.equal(extra.status, 200);
    assert.equal(extra.body.identity, '自由职业');
    assert.equal(store.explicitPrefs.get('profile-identity').text, '身份：自由职业');
    assert.deepEqual(snapshot(actor), empty);

    const cleared = profileApp.updateProfile(actor, { userName: '' });
    assert.equal(cleared.body.userName, '');
    assert.equal(store.explicitPrefs.get('profile-name'), null, '关态显式清空仍走旧 delete 语义');
    assert.deepEqual(snapshot(actor), empty);
  } finally {
    if (original === undefined) delete process.env.MANAGE_BYPASS; else process.env.MANAGE_BYPASS = original;
  }
});

// ============ 5. 一次批量提交的原子性（新 CAS payload：多条 preferenceEntry） ============
test('批量偏好条目：整批校验后一次提交，非法/重复条目整批拒绝不留半写入；能力校验先于写入', () => {
  const actor = 'bundle-owner';
  assert.equal(grant(actor, 'bundle-grant').ok, true);
  const before = snapshot(actor);
  const snap = snapshot(actor);
  const badText = store.managementPreferences.compareAndSet({
    actor, operationId: 'bundle-bad-text', expectedVersion: snap.version, expectedHash: snap.contentHash,
    payload: { type: 'preferenceEntries', entries: [{ id: 'profile-name', text: '称呼：好' }, { id: 'profile-identity', text: '   ' }] }, nowMs: NOW,
  });
  assert.equal(badText.code, 'invalid_content');
  const duplicate = store.managementPreferences.compareAndSet({
    actor, operationId: 'bundle-dup', expectedVersion: snap.version, expectedHash: snap.contentHash,
    payload: { type: 'preferenceEntries', entries: [{ id: 'profile-name', text: '称呼：一' }, { id: 'profile-name', text: '称呼：二' }] }, nowMs: NOW,
  });
  assert.equal(duplicate.code, 'invalid_content', '同批重复 id 整批拒绝');
  assert.equal(snapshot(actor).version, before.version, '非法批量不产生任何版本/条目');
  assert.deepEqual(entriesOf(actor), {});

  const ok = store.managementPreferences.compareAndSet({
    actor, operationId: 'bundle-ok', expectedVersion: snap.version, expectedHash: snap.contentHash,
    payload: { type: 'preferenceEntries', entries: [{ id: 'profile-name', text: '称呼：原子' }, { id: 'profile-identity', text: '身份：一次成功' }] }, nowMs: NOW,
  });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(snapshot(actor).version, before.version + 1, '两条条目同一个版本号（原子）');
  assert.equal(entriesOf(actor)['profile-name'].text, '称呼：原子');
  assert.equal(entriesOf(actor)['profile-identity'].text, '身份：一次成功');

  // 缺 CAS 的写口直调：409 version_required，不写
  const missing = writeManagedProfileFields(actor, { userName: '缺参数' });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'version_required');
  assert.equal(missing.status, 409);
  assert.equal(entriesOf(actor)['profile-name'].text, '称呼：原子', '缺 CAS 拒绝且不改写');
});

// ============ 6. 读口合并边界：旧表行可见但不是权威；CAS 覆写/墓碑生效 ============
test('开态读合并：旧表行仍可读，新权威覆写优先，墓碑删除后不再显示', () => {
  const actor = 'merge-owner';
  assert.equal(grant(actor, 'merge-grant').ok, true);
  store.explicitPrefs.create({ id: 'profile-name', ownerId: actor, text: '称呼：旧表名' });
  assert.equal(profileApp.getProfile(actor).userName, '旧表名', '旧表行在开态仍可见（兼容读取）');
  const set = cas(actor, 'merge-set', { type: 'preferenceEntries', entries: [{ id: 'profile-name', text: '称呼：新权威' }] });
  assert.equal(set.ok, true);
  assert.equal(profileApp.getProfile(actor).userName, '新权威', '同 id 新权威覆写旧表行');
  const remove = cas(actor, 'merge-remove', { type: 'preferenceEntries', entries: [{ id: 'profile-name', remove: true }] });
  assert.equal(remove.ok, true);
  assert.equal(profileApp.getProfile(actor).userName, '', '墓碑删除后旧表行不再显示');
  assert.ok(store.explicitPrefs.get('profile-name'), '旧表行本身不被新权威改写（只是读时被墓碑覆盖）');
});

// ============ 7. 真实路由补充：无会话 401；非法字段仍 400（迁移不破坏既有入口语义） ============
test('真实入口：无会话 401；非法字段类型 400；未知字段不写', async () => {
  const anon = await call(await profileRoute.POST(mk('POST', '/api/tomorrow/profile', { token: null, body: { userName: 'x' } })));
  assert.equal(anon.status, 401);
  const stamp = snapshot('demo-operator');
  const bad = await call(await profileRoute.POST(mk('POST', '/api/tomorrow/profile', { body: { userName: 42, operationId: 'profile-bad-type', ...pick(stamp) } })));
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, 'demo.invalid_input');
  assert.equal(snapshot('demo-operator').version, stamp.version, '参数非法不写');
});
