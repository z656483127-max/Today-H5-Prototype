// 批次B：显式偏好持久化（创建/修改/删除/404/空态）+ 偏好对呈现生效规则
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pref-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

const { store } = await import('../store/index.js');
const { listPrefs, upsertPref, deletePref, applyPrefsToDecision } = await import('./preferences.js');

test('偏好：创建→列表→修改→删除→空态', () => {
  assert.deepEqual(listPrefs(store, 'demo-operator'), []);
  const c = upsertPref(store, { text: '默认简洁呈现', actor: 'demo-operator' });
  assert.equal(c.ok, true);
  assert.equal(c.created, true);
  const id = c.preference.id;
  assert.equal(listPrefs(store, 'demo-operator').length, 1);
  const m = upsertPref(store, { id, text: '默认简洁呈现（更新）', actor: 'demo-operator' });
  assert.equal(m.ok, true);
  assert.equal(m.modified, true);
  assert.equal(store.explicitPrefs.get(id).text, '默认简洁呈现（更新）');
  const d = deletePref(store, { id, actor: 'demo-operator' });
  assert.equal(d.ok, true);
  assert.equal(d.removed, true);
  assert.deepEqual(listPrefs(store, 'demo-operator'), []);
});

test('偏好失败路径：空文本 400 · 修改不存在 404 · 删除不存在 404 · 重复删除 404', () => {
  assert.equal(upsertPref(store, { text: '  ', actor: 'demo-operator' }).ok, false);
  assert.equal(upsertPref(store, { id: 'pref-nope', text: 'x', actor: 'demo-operator' }).status, 404);
  assert.equal(deletePref(store, { id: 'pref-nope', actor: 'demo-operator' }).status, 404);
  const c = upsertPref(store, { text: '临时', actor: 'demo-operator' });
  deletePref(store, { id: c.preference.id, actor: 'demo-operator' });
  assert.equal(deletePref(store, { id: c.preference.id, actor: 'demo-operator' }).status, 404, '重复删除 404');
});

test('偏好对呈现生效（OWN 规则）：含「简洁」→ give_now 降级 give_brief；删除后恢复', () => {
  assert.deepEqual(applyPrefsToDecision('give_now', []), { decision: 'give_now' });
  assert.deepEqual(applyPrefsToDecision('give_now', [{ text: '默认简洁' }]), { decision: 'give_brief', reasonSuffix: '（按偏好：默认简洁）' });
  assert.deepEqual(applyPrefsToDecision('give_brief', [{ text: '默认简洁' }]), { decision: 'give_brief' }, '非 give_now 不受影响');
  assert.deepEqual(applyPrefsToDecision('give_now', [{ text: '晚上少推送' }]), { decision: 'give_now' }, '无匹配偏好不生效');
});
