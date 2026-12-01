// X9 动态/点子/资源库存储测试（2026-11-30）。
// 覆盖：validX9Item 纯校验（kind 白名单/空文本/超长/非对象，≥4 断言）；
//       按 actor 分区读写、追加、显式删除、重开持久化、setX9 整区覆盖；
//       读损坏/版本不符 fail-closed（storage_error）；写锁 busy 不丢更新。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createX9Store, validX9Item, X9_KINDS, X9_TEXT_MAX } from './x9Store.js';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'x9-'));
  return { dir, filePath: path.join(dir, 'x9.json') };
}

test('validX9Item：kind 白名单 / 空文本 / 超长 / 非对象', () => {
  assert.deepEqual(X9_KINDS, ['activity', 'idea', 'library']);
  // 合法
  assert.equal(validX9Item({ kind: 'activity', text: '晨跑' }), true);
  assert.equal(validX9Item({ kind: 'idea', text: '做App' }), true);
  assert.equal(validX9Item({ kind: 'library', text: '书单' }), true);
  assert.equal(validX9Item({ kind: 'activity', text: 'x'.repeat(X9_TEXT_MAX) }), true, '500 字恰好合法');
  // kind 白名单
  assert.equal(validX9Item({ kind: 'diary', text: 'x' }), false, 'kind 不在白名单');
  assert.equal(validX9Item({ kind: 'ACTIVITY', text: 'x' }), false, 'kind 大小写敏感');
  assert.equal(validX9Item({ kind: '', text: 'x' }), false, 'kind 空串');
  assert.equal(validX9Item({ kind: null, text: 'x' }), false, 'kind null');
  assert.equal(validX9Item({ kind: undefined, text: 'x' }), false, 'kind 缺失');
  // 空文本
  assert.equal(validX9Item({ kind: 'activity', text: '' }), false, 'text 空串');
  assert.equal(validX9Item({ kind: 'activity', text: '   ' }), false, 'text 纯空白');
  assert.equal(validX9Item({ kind: 'activity' }), false, 'text 缺失');
  assert.equal(validX9Item({ kind: 'activity', text: null }), false, 'text null');
  // 长度
  assert.equal(validX9Item({ kind: 'activity', text: 'x'.repeat(X9_TEXT_MAX + 1) }), false, '501 字超长');
  // 非对象
  assert.equal(validX9Item(null), false);
  assert.equal(validX9Item(undefined), false);
  assert.equal(validX9Item([]), false);
  assert.equal(validX9Item('activity'), false);
});

test('addX9Item → getX9 按 actor 分区 + 重开持久化 + removeX9Item 显式删除', () => {
  const { filePath } = setup();
  const store = createX9Store({ filePath, now: () => 1_700_000_000_000 });
  const a = store.addX9Item('alice', { kind: 'activity', text: ' 晨跑 ' });
  assert.equal(a.ok, true);
  assert.equal(a.item.text, '晨跑', 'text 已 trim');
  assert.match(a.item.id, /^x9-/);
  assert.equal(typeof a.item.createdAt, 'string');
  assert.equal(typeof a.item.updatedAt, 'string');
  assert.equal(store.addX9Item('bob', { kind: 'idea', text: '做个App' }).ok, true);
  const ra = store.getX9('alice');
  const rb = store.getX9('bob');
  assert.equal(ra.ok, true);
  assert.equal(ra.activities.length, 1);
  assert.equal(ra.ideas.length, 0);
  assert.equal(ra.library.length, 0);
  assert.equal(rb.ideas.length, 1, 'actor 分区隔离：bob 看不到 alice');
  assert.equal(rb.activities.length, 0);
  // 重开：持久化
  const reopened = createX9Store({ filePath });
  assert.equal(reopened.getX9('alice').activities[0].id, a.item.id);
  // 非法输入不落盘
  assert.equal(store.addX9Item('alice', { kind: 'activity', text: '' }).ok, false);
  assert.equal(store.addX9Item('alice', { kind: 'diary', text: 'x' }).ok, false);
  assert.equal(store.getX9('alice').activities.length, 1);
  // 显式删除
  const del = store.removeX9Item('alice', 'activity', a.item.id);
  assert.equal(del.ok, true);
  assert.equal(del.removed, a.item.id);
  assert.equal(store.getX9('alice').activities.length, 0);
  assert.equal(store.removeX9Item('alice', 'activity', 'x9-none').code, 'not_found');
  assert.equal(store.removeX9Item('alice', 'diary', a.item.id).code, 'invalid_input');
});

test('setX9 整区覆盖 + 非法条目不落盘', () => {
  const { filePath } = setup();
  const store = createX9Store({ filePath });
  const item = { id: 'x9-1', text: '已存条目', createdAt: '2026-11-30T00:00:00.000Z', updatedAt: '2026-11-30T00:00:00.000Z' };
  const s = store.setX9('carol', { activities: [item], ideas: [], library: [] });
  assert.equal(s.ok, true);
  assert.equal(store.getX9('carol').activities.length, 1);
  assert.equal(store.getX9('carol').activities[0].id, 'x9-1');
  // 非法条目 → invalid_input 且不落盘（原分区不变）
  assert.equal(store.setX9('carol', { activities: [{ id: 'x9-2' }], ideas: [], library: [] }).ok, false);
  assert.equal(store.getX9('carol').activities[0].id, 'x9-1');
});

test('读损坏/版本不符 fail-closed：读与写都返回 storage_error，不静默清空', () => {
  const { filePath } = setup();
  const store = createX9Store({ filePath });
  assert.equal(store.addX9Item('alice', { kind: 'library', text: '书单' }).ok, true);
  fs.writeFileSync(filePath, 'broken-json');
  const r = store.getX9('alice');
  assert.equal(r.ok, false);
  assert.equal(r.code, 'storage_error');
  assert.equal(store.addX9Item('alice', { kind: 'activity', text: 'x' }).code, 'storage_error', '写也 fail-closed');
  fs.writeFileSync(filePath, JSON.stringify({ version: 9, actors: {} }));
  assert.equal(store.getX9('alice').code, 'storage_error', '版本不符 fail-closed');
  assert.equal(store.removeX9Item('alice', 'activity', 'x9-none').code, 'storage_error');
});

test('写锁被持有时写失败（busy），不丢更新', () => {
  const { filePath } = setup();
  const store = createX9Store({ filePath });
  assert.equal(store.addX9Item('alice', { kind: 'activity', text: 'first' }).ok, true);
  // 用真实 PID（当前进程存在）模拟「被持有」——新锁格式写 PID；'held' 非数字会被 stale 检测清掉
  fs.writeFileSync(filePath + '.lock', String(process.pid));
  const r = store.addX9Item('alice', { kind: 'activity', text: 'second' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'storage_error');
  assert.equal(fs.existsSync(filePath + '.lock'), true, '外部锁不被误删');
  assert.equal(store.getX9('alice').activities.length, 1);
  fs.unlinkSync(filePath + '.lock');
  assert.equal(store.addX9Item('alice', { kind: 'activity', text: 'second' }).ok, true);
  assert.equal(store.getX9('alice').activities.length, 2);
});
