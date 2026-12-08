import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createProfileStore, shareProfile, listSharedWith, listSharedBy, revokeShare } from './personProfile.js';
import { executorCapability } from './capabilities/executor/index.js';
import { nightlyRunnerCapability } from './capabilities/nightly-runner/index.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'b4-profile-extra-'));
const oldPath = process.env.TOMORROW_PROFILE_PATH;
const use = name => (process.env.TOMORROW_PROFILE_PATH = path.join(dir, name + '.json'));
const raw = file => fs.readFileSync(file, 'utf8');
const request = { owner: 'alice', target: 'bob', fields: ['userName', 'trait'] };
const readIn = target => listSharedBy({ target });
test.after(() => {
  if (oldPath === undefined) delete process.env.TOMORROW_PROFILE_PATH;
  else process.env.TOMORROW_PROFILE_PATH = oldPath;
  fs.rmSync(dir, { recursive: true, force: true });
});

test('B4 profile: legacy writers preserve grants and revocations; legacy get never leaks sharing metadata', () => {
  const file = use('legacy-writers');
  const store = createProfileStore({ filePath: file });
  assert.equal(store.appendObservation('alice', { signals: { tone: 'mild' } }).ok, true);
  assert.equal(store.setSelfStatements('alice', { fourSelf: '我的自述' }).ok, true);
  const before = store.get('alice');
  const grant = shareProfile(request);
  assert.equal(grant.ok, true);
  assert.deepEqual(store.get('alice'), before, 'adding a grant cannot change the legacy projection');
  assert.equal(Object.hasOwn(store.get('alice'), 'shares'), false);
  assert.equal(store.appendObservation('alice', { signals: { tone: 'strong' } }).ok, true);
  assert.equal(store.setSelfStatements('alice', { fourSelf: '新的自述' }).ok, true);
  assert.equal(readIn('bob').items[0].id, grant.share.id);
  assert.equal(revokeShare({ owner: 'alice', shareId: grant.share.id }).ok, true);
  assert.equal(store.appendObservation('carol', { signals: { tone: 'mild' } }).ok, true);
  assert.equal(store.setSelfStatements('carol', { fourSelf: '另一个人的自述' }).ok, true);
  assert.deepEqual(readIn('bob').items, []);
  assert.equal(JSON.parse(raw(file)).shares[0].revokedAt.length > 0, true);
  assert.equal(Object.hasOwn(store.get('carol'), 'shares'), false);
  const after = raw(file);
  assert.equal(revokeShare({ owner: 'alice', shareId: grant.share.id }).duplicate, true);
  assert.equal(raw(file), after, 'duplicate revoke is a read-only success');
});

test('B4 profile: invalid inputs including sparse fields create no storage or lock', () => {
  const file = use('invalid');
  const invalid = [undefined, null, {}, { ...request, owner: ' ' }, { ...request, target: '\t' },
    { ...request, fields: new Array(2) }, { ...request, fields: ['userName', , 'trait'] },
    { ...request, fields: [null] }, { ...request, fields: [' '] }];
  for (const input of invalid) {
    assert.equal(shareProfile(input).ok, false);
    assert.equal(fs.existsSync(file), false);
    assert.equal(fs.existsSync(file + '.lock'), false);
  }
  for (const input of [undefined, null, {}, { owner: '' }, { owner: 42 }, { target: ' ' }]) {
    assert.equal(listSharedWith(input).ok, false);
    assert.equal(listSharedBy(input).ok, false);
  }
});

test('B4 profile: corrupt JSON, invalid share records and duplicate ids fail closed without overwriting bytes', () => {
  const file = use('corrupt');
  const grant = shareProfile(request).share;
  const state = JSON.parse(raw(file));
  const corrupted = ['{broken', JSON.stringify({ ...state, shares: {} }),
    JSON.stringify({ ...state, shares: [grant, grant] }),
    JSON.stringify({ ...state, shares: [{ ...grant, revokedAt: null }] }),
    JSON.stringify({ ...state, shares: [{ ...grant, fields: [] }] })];
  for (const content of corrupted) {
    fs.writeFileSync(file, content);
    assert.equal(listSharedWith({ owner: 'alice' }).code, 'storage_error');
    assert.equal(readIn('bob').code, 'storage_error');
    assert.equal(shareProfile(request).code, 'storage_error');
    assert.equal(revokeShare({ owner: 'alice', shareId: grant.id }).code, 'storage_error');
    assert.equal(createProfileStore({ filePath: file }).appendObservation('alice', { signals: {} }).code, 'storage_error');
    assert.equal(raw(file), content);
  }
});

test('B4 profile: active and empty fresh locks prevent all writers from creating or reviving a share', () => {
  const file = use('locks');
  const grant = shareProfile(request).share;
  const before = raw(file);
  for (const lockValue of [String(process.pid), '']) {
    fs.writeFileSync(file + '.lock', lockValue);
    try {
      assert.equal(shareProfile(request).code, 'storage_error');
      assert.equal(revokeShare({ owner: 'alice', shareId: grant.id }).code, 'storage_error');
      assert.equal(createProfileStore({ filePath: file }).setSelfStatements('alice', { fourSelf: 'should-not-save' }).code, 'storage_error');
      assert.equal(raw(file), before);
      assert.equal(raw(file + '.lock'), lockValue, 'must not steal an uncertain/fresh lock');
    } finally { fs.unlinkSync(file + '.lock'); }
  }
  assert.equal(revokeShare({ owner: 'alice', shareId: grant.id }).ok, true);
});

test('B4 profile: failed atomic rename reports failure and preserves grants, revocations and profile content', () => {
  const file = use('atomic');
  const store = createProfileStore({ filePath: file });
  assert.equal(store.setSelfStatements('alice', { fourSelf: 'retain' }).ok, true);
  const first = shareProfile(request).share;
  const second = shareProfile({ ...request, target: 'carol' }).share;
  assert.equal(revokeShare({ owner: 'alice', shareId: second.id }).ok, true);
  const before = raw(file);
  const rename = fs.renameSync;
  fs.renameSync = (source, dest) => {
    if (dest === file) throw new Error('injected rename failure');
    return rename(source, dest);
  };
  try {
    assert.equal(shareProfile({ ...request, target: 'dave' }).code, 'storage_error');
    assert.equal(revokeShare({ owner: 'alice', shareId: first.id }).code, 'storage_error');
    assert.equal(store.setSelfStatements('alice', { fourSelf: 'should-not-save' }).code, 'storage_error');
  } finally { fs.renameSync = rename; }
  assert.equal(raw(file), before);
  assert.equal(readIn('bob').items[0].id, first.id);
  assert.deepEqual(readIn('carol').items, []);
  assert.equal(store.get('alice').selfStatements.fourSelf, 'retain');
  assert.equal(fs.existsSync(file + '.lock'), false);
  assert.deepEqual(fs.readdirSync(dir).filter(name => name.startsWith('atomic.json.tmp-')), []);
});

test('B4 profile: return values are detached and changing the configured path never mixes stores', () => {
  const file = use('first-path');
  const fields = ['field-one', 'field-two'];
  const grant = shareProfile({ ...request, fields });
  assert.equal(grant.ok, true);
  fields[0] = 'mutated-input';
  grant.share.fields.push('mutated-return');
  const before = raw(file);
  const list = readIn('bob');
  assert.deepEqual(list.items[0].fields, ['field-one', 'field-two']);
  list.items[0].fields[0] = 'mutated-read';
  assert.equal(raw(file), before);
  use('second-path');
  assert.deepEqual(readIn('bob').items, []);
  assert.equal(shareProfile({ ...request, target: 'carol' }).ok, true);
  process.env.TOMORROW_PROFILE_PATH = file;
  assert.deepEqual(readIn('bob').items[0].fields, ['field-one', 'field-two']);
  assert.deepEqual(readIn('carol').items, []);
  assert.equal(raw(file), before);
});

test('B4 ports: neither metadata mutation nor unreadable input can enable the reserved capabilities', async () => {
  const evil = new Proxy({}, { get() { throw Error('input must not be inspected'); } });
  for (const capability of [executorCapability, nightlyRunnerCapability]) {
    assert.equal(Object.isFrozen(capability), true);
    assert.equal(Object.isFrozen(capability.meta), true);
    assert.throws(() => { capability.meta.enabled = true; }, TypeError);
    const baseline = await capability.run();
    assert.equal(baseline.ok, false);
    assert.equal(baseline.code, 'unavailable');
    assert.deepEqual(await capability.run(evil), baseline);
    const description = capability.describe();
    description.inputs.action = 'changed';
    assert.notDeepEqual(capability.describe(), description);
    assert.equal(capability.meta.enabled, false);
  }
});
