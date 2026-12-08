import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createProfileStore, listSharedBy, revokeShare, shareProfile } from './personProfile.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'b4-owner-and-event-'));
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite', STORE_DATA_DIR: dir, LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  TOMORROW_PROFILE_PATH: path.join(dir, 'profiles.json'), SCHEDULER_ENABLED: '0',
  TOMORROW_CANDIDATE_PIPELINE_ENABLED: '0', TOMORROW_AUTHN_ENABLED: '1',
  TOMORROW_AUTHN_DB: path.join(dir, 'authn.sqlite'), TOMORROW_AUTHN_ORIGIN: 'https://tomorrow.test',
});
const root = fileURLToPath(new URL('../../', import.meta.url));
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === 'next/server') return { url: pathToFileURL(path.join(root, 'node_modules/next/server.js')).href, shortCircuit: true };
  if (specifier.startsWith('@/')) {
    const base = path.join(root, specifier.slice(2));
    for (const file of [base + '.js', path.join(base, 'index.js')]) {
      if (fs.existsSync(file)) return { url: pathToFileURL(file).href, shortCircuit: true };
    }
  }
  return nextResolve(specifier, context);
} });
const { recordPlanConfirmed } = await import('./events/ingest.js');
const { listEventsFor } = await import('./discovery/eventReader.js');
after(() => {
  globalThis.__todaySqlite?.close();
  delete globalThis.__todaySqlite;
  fs.rmSync(dir, { recursive: true, force: true });
});

test('旧版档案只读不改写，两人先后自述和观察后重开仍分别保留', () => {
  const alice = { version: 1, actor: 'alice', observations: [{ date: '2026-11-01', signals: { tone: 'mild' } }],
    selfStatements: { fourSelf: '原始自述' } };
  const file = process.env.TOMORROW_PROFILE_PATH;
  const old = JSON.stringify(alice, null, 2);
  fs.writeFileSync(file, old);
  const store = createProfileStore();
  assert.deepEqual(store.get('alice'), alice);
  assert.equal(fs.readFileSync(file, 'utf8'), old);
  const grant = shareProfile({ owner: 'alice', target: 'bob', fields: ['trait'] });
  assert.equal(grant.ok, true);
  assert.equal(store.setSelfStatements('bob', { fourSelf: '独立的第二份' }).ok, true);
  assert.equal(store.appendObservation('bob', { signals: { tone: 'strong' } }).ok, true);
  assert.deepEqual(store.get('alice'), alice);
  assert.equal(store.appendObservation('alice', { signals: { tone: 'mild' } }).ok, true);
  assert.equal(revokeShare({ owner: 'alice', shareId: grant.share.id }).ok, true);
  const reopened = createProfileStore();
  assert.equal(reopened.get('alice').observations.length, 2);
  assert.equal(reopened.get('bob').selfStatements.fourSelf, '独立的第二份');
  assert.deepEqual(reopened.get('bob').observations.map(o => o.signals.tone), ['strong']);
  assert.deepEqual(reopened.get('carol'), { actor: 'carol', observations: [], selfStatements: {} });
  assert.deepEqual(listSharedBy({ target: 'bob' }).items, []);
});

test('重复或无归属的档案不可被下一次写入覆盖', () => {
  const file = path.join(dir, 'ambiguous.json');
  const profile = { actor: 'alice', selfStatements: {}, observations: [] };
  for (const state of [
    { version: 2, profiles: [profile, profile], shares: [] },
    { version: 1, actor: null, observations: [{ signals: {} }], selfStatements: {} },
  ]) {
    const before = JSON.stringify(state);
    fs.writeFileSync(file, before);
    const store = createProfileStore({ filePath: file });
    assert.equal(store.setSelfStatements('bob', { fourSelf: '新写入' }).code, 'storage_error');
    assert.equal(fs.readFileSync(file, 'utf8'), before);
  }
});

test('老 Run 确认以后仍按原话打标，事件显示整理后的标题', () => {
  const title = '整理会议记录';
  const actor = 'old-plan-owner';
  const result = recordPlanConfirmed({ actor, run: { id: 'old-run', text: '明天上午开会', draft: { items: [{ what: title }] } },
    task: { id: 'old-plan', name: title } });
  assert.equal(result.ok, true, JSON.stringify(result));
  const event = listEventsFor(actor, { feedbackIds: '[]' }).find(row => row.event_id === result.eventId);
  assert.equal(event.text, title);
  assert.equal(event.tags.behavior?.value, 'inform');
  assert.match(event.tags.behavior.basis, /明天/);
});

test('两个登录会话从 atlas 写入并从 four-self 分别读回；存储故障两种写法均显式失败', async () => {
  const { provisionAccount, loginAccount } = await import('./authn/index.js');
  const atlas = await import('../../app/api/tomorrow/atlas/route.js');
  const fourSelf = await import('../../app/api/tomorrow/four-self/route.js');
  const pressure = await import('../../app/api/tomorrow/power-pressure/route.js');
  const password = 'test-only-review-password';
  const file = process.env.TOMORROW_PROFILE_PATH;
  const request = (endpoint, token, body) => new Request('https://tomorrow.test/api/tomorrow/' + endpoint, {
    method: body ? 'POST' : 'GET', headers: { cookie: 'tomorrow_session=' + token, 'x-requested-with': 'fetch',
      'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  });
  const sessions = [];
  for (const username of ['profile-a', 'profile-b']) {
    assert.equal((await provisionAccount({ username, password })).ok, true);
    const login = await loginAccount({ username, password });
    assert.equal(login.ok, true);
    sessions.push(login.token);
    assert.equal((await atlas.POST(request('atlas', login.token, { layer: 'L1', fourSelf: username }))).status, 200);
  }
  for (const [index, name] of ['profile-a', 'profile-b'].entries()) {
    const response = await fourSelf.GET(request('four-self', sessions[index]));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).fourSelf.value, name);
  }
  fs.writeFileSync(file + '.lock', String(process.pid));
  try {
    for (const body of [{ observation: { text: '整理笔记' } }, { layer: 'L1', fourSelf: '新自述' }]) {
      const response = await atlas.POST(request('atlas', sessions[0], body));
      assert.equal(response.status, 503);
      assert.equal((await response.json()).code, 'demo.storage_error');
    }
  } finally { fs.unlinkSync(file + '.lock'); }
  const good = fs.readFileSync(file);
  fs.writeFileSync(file, '{broken');
  try {
    const response = await pressure.GET(request('power-pressure', sessions[0]));
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, 'store.unavailable');
  } finally { fs.writeFileSync(file, good); }
});
