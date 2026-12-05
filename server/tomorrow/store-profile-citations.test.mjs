// P1 画像溯源（citations）：画像每条事实记录来源 factId（basis 溯源联结），
// 事实删除/更正 → 画像对应条目失效传播，storeContext 回喂判断层只喂"有效"条目。
// 反例组：①双向溯源可查（listProfile/getProfile/readMemoryProfileCitations）
//         ②删除来源事实 → 对应条目失效且不再回喂
//         ③全部来源删除 → 画像整体失效，判断层收到 unknown
//         ④更正来源（指纹变化）→ stale 撤下，查询全程只读
//         ⑤关态不读 store、读取失败显式 error、跨账号为空
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createMemoryStore} from './memory.js';
import {buildProfiles, saveProfile, listProfile, getProfile} from './memory/profile.js';
import {readMemoryProfileCitations} from './readModels/profile.js';
import {withStoreProfile} from './judge/storeContext.js';

const env = {STORE_PROFILE: '1'};
const nowMs = 1796374800000;

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'profile-citations-'));
  const filePath = path.join(dir, 'memory.json');
  const facts = [
    {factId: 'a', actor: 'u', text: 'likes tea', profileKey: 'drink', certainty: 'stated', type: 'fact', scope: 'global', version: 1, createdAt: new Date(nowMs).toISOString(), expiresAt: null},
    {factId: 'b', actor: 'u', text: 'works remotely', profileKey: 'work', certainty: 'stated', type: 'fact', scope: 'global', version: 1, createdAt: new Date(nowMs).toISOString(), expiresAt: null},
    {factId: 't', actor: 'u', text: 'no calls', certainty: 'confirmed', type: 'taboo', scope: 'global', version: 1, createdAt: new Date(nowMs).toISOString(), expiresAt: null},
  ];
  fs.writeFileSync(filePath, JSON.stringify({version: 1, facts}));
  const store = createMemoryStore({filePath, now: () => nowMs});
  const built = buildProfiles({actor: 'u', state: store.profileSnapshot('u').state, nowMs});
  assert.equal(saveProfile(store, built.userFacts, {env}).ok, true);
  return {dir, filePath, store, facts};
}

test('citations are queryable both directions and every profile fact cites its source factId', () => {
  const f = setup();
  try {
    const listed = listProfile(f.store, 'u', {env, nowMs}).items.find(p => p.kind === 'userFacts');
    assert.equal(listed.facts.length, 2);
    assert.deepEqual(listed.facts.map(x => x.key), ['drink', 'work']);
    // 正向溯源：每条画像事实的 basis 就是来源 factId
    assert.deepEqual(listed.facts.map(x => x.basis), [['a'], ['b']]);
    const state = f.store.profileSnapshot('u').state;
    for (const fact of listed.facts) for (const id of fact.basis) {
      assert.ok(state.facts.some(x => x.factId === id), 'basis cites an existing source fact');
    }
    // L3 getProfile 同样可查 basis（溯源可查，不只在 listProfile）
    const byId = getProfile(f.store, 'u', 'facts-u', {env, nowMs}).profile;
    assert.equal(byId.kind, 'userFacts');
    assert.deepEqual(byId.facts.map(x => x.basis), [['a'], ['b']]);
    // 反向溯源：来源事实 → 引用它的画像条目（citations 联结表语义）
    const c = readMemoryProfileCitations(f.store, 'u', {env, nowMs});
    assert.equal(c.ok, true);
    assert.equal(c.profileId, 'facts-u');
    assert.equal(c.profileStatus, 'provided');
    assert.deepEqual(c.entries, [
      {profileId: 'facts-u', key: 'drink', value: 'likes tea', basis: ['a'], certainty: 'stated'},
      {profileId: 'facts-u', key: 'work', value: 'works remotely', basis: ['b'], certainty: 'stated'},
    ]);
    assert.deepEqual(c.byFact, {
      a: [{profileId: 'facts-u', key: 'drink', value: 'likes tea'}],
      b: [{profileId: 'facts-u', key: 'work', value: 'works remotely'}],
    });
    assert.deepEqual(c.sourceStatus, {a: 'valid', b: 'valid', t: 'valid'});
    assert.deepEqual(c.tabooRefs, ['t']);
    assert.deepEqual(c.conflicts, []);
    assert.deepEqual(c.unknown, []);
  } finally { fs.rmSync(f.dir, {recursive: true, force: true}); }
});

test('deleting a source fact invalidates the cited profile entry and it is no longer fed back', () => {
  const f = setup();
  try {
    assert.equal(f.store.remove('u', 'a', 1).ok, true);
    // 失效传播：引用已删除事实的 drink 条目被撤下，只剩 work
    const listed = listProfile(f.store, 'u', {env, nowMs}).items.find(p => p.kind === 'userFacts');
    assert.deepEqual(listed.facts.map(x => x.value), ['works remotely']);
    assert.deepEqual(listed.unknown, ['drink']);
    const c = readMemoryProfileCitations(f.store, 'u', {env, nowMs});
    assert.equal(c.byFact['a'], undefined);
    assert.equal(c.sourceStatus.a, 'missing');
    assert.equal(c.sourceStatus.b, 'valid');
    assert.deepEqual(c.entries.map(x => x.value), ['works remotely']);
    // storeContext 回喂判断层：只喂有效条目；被删除来源的旧值不出现
    const context = withStoreProfile({}, {store: f.store, actor: 'u', nowMs, env});
    assert.equal(context.profileStatus, 'provided');
    assert.deepEqual(context.profile.facts.map(x => x.value), ['works remotely']);
    assert.ok(context.profile.facts.every(x => Array.isArray(x.basis) && x.basis.length), 'fed entries keep citations');
    assert.deepEqual(context.profileConstraints.tabooRefs, ['t']);
  } finally { fs.rmSync(f.dir, {recursive: true, force: true}); }
});

test('deleting every source invalidates the whole profile and the judge layer gets unknown', () => {
  const f = setup();
  try {
    for (const id of ['a', 'b', 't']) assert.equal(f.store.remove('u', id, 1).ok, true);
    const listed = listProfile(f.store, 'u', {env, nowMs}).items.find(p => p.kind === 'userFacts');
    assert.deepEqual(listed.facts, []);
    assert.deepEqual(listed.tabooRefs, []);
    const context = withStoreProfile({}, {store: f.store, actor: 'u', nowMs, env});
    assert.equal(context.profileStatus, 'unknown');
    assert.deepEqual(context.profile.facts, []);
    assert.deepEqual(context.profileConstraints.tabooRefs, []);
    const c = readMemoryProfileCitations(f.store, 'u', {env, nowMs});
    assert.equal(c.profileStatus, 'unknown');
    assert.deepEqual(c.entries, []);
    assert.deepEqual(c.byFact, {});
    assert.deepEqual(c.sourceStatus, {a: 'missing', b: 'missing', t: 'missing'});
  } finally { fs.rmSync(f.dir, {recursive: true, force: true}); }
});

test('correcting a source fact marks its citation stale and withdraws only that entry, read-only', () => {
  const f = setup();
  try {
    const data = JSON.parse(fs.readFileSync(f.filePath, 'utf8'));
    data.facts[0].text = 'prefers coffee'; // a 更正 → 指纹变化 → 失效传播
    fs.writeFileSync(f.filePath, JSON.stringify(data));
    const c = readMemoryProfileCitations(f.store, 'u', {env, nowMs});
    assert.equal(c.sourceStatus.a, 'stale');
    assert.equal(c.sourceStatus.b, 'valid');
    assert.equal(c.byFact['a'], undefined);
    assert.deepEqual(c.entries.map(x => x.key), ['work']);
    const context = withStoreProfile({}, {store: f.store, actor: 'u', nowMs, env});
    assert.deepEqual(context.profile.facts.map(x => x.value), ['works remotely']);
    assert.deepEqual(context.profile.unknown, ['drink']);
    // 查询与回喂全程只读：文件字节不变
    const before = fs.readFileSync(f.filePath, 'utf8');
    readMemoryProfileCitations(f.store, 'u', {env, nowMs});
    withStoreProfile({}, {store: f.store, actor: 'u', nowMs, env});
    assert.equal(fs.readFileSync(f.filePath, 'utf8'), before);
  } finally { fs.rmSync(f.dir, {recursive: true, force: true}); }
});

test('citations query is env-gated, read-free when disabled, explicit on failure, empty for other actors', () => {
  const throwing = new Proxy({}, {get() { throw Error('must not read'); }});
  assert.deepEqual(readMemoryProfileCitations(throwing, 'u', {env: {}}), {enabled: false});
  const bad = {profileSnapshot() { throw Error('bad'); }};
  assert.deepEqual(readMemoryProfileCitations(bad, 'u', {env, nowMs}), {ok: false, code: 'storage_error', profileStatus: 'unknown'});
  const f = setup();
  try {
    const other = readMemoryProfileCitations(f.store, 'v', {env, nowMs});
    assert.deepEqual(other, {ok: true, profileStatus: 'unknown', profileId: null, entries: [], byFact: {}, sourceStatus: {}});
  } finally { fs.rmSync(f.dir, {recursive: true, force: true}); }
});
