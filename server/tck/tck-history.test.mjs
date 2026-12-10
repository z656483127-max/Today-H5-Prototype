// 往期简报（12-10，对齐 Today「昨天 · 晚间简报」）：store.history 按批次列最近几批（不含今天正在显示那批、不含已隐藏的卡）；
// 路由 ?view=history；页面标签「昨天 · 晚间简报」；默认收起、点开才挂载卡（只读）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createTckBundleStore } from './store/index.mjs';

const H = (c) => c.repeat(64);
const ZIP = Buffer.from('zip');

function storeAt(dir, nowRef) {
  return createTckBundleStore({ dir, now: () => nowRef.t, dailyLimit: null, dayKey: (ms) => new Date(ms + 8 * 3600e3).toISOString().slice(0, 10) });
}

test('store.history：按批次新→旧，排除今天最新一批与已隐藏的卡，带 dayKey/slot', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tckh-'));
  const now = { t: Date.parse('2026-12-09T00:30:00Z') }; // 北京 12-09 早
  const s = storeAt(dir, now);
  s.save({ hash: H('a'), zip: ZIP, ownerId: 'own-1', title: '昨早 A', batchId: 'b1', meta: { slot: 'morning' } });
  s.save({ hash: H('b'), zip: ZIP, ownerId: 'own-1', title: '昨早 B', batchId: 'b1', meta: { slot: 'morning' } });
  now.t = Date.parse('2026-12-09T11:00:00Z'); // 北京 12-09 晚
  s.save({ hash: H('c'), zip: ZIP, ownerId: 'own-1', title: '昨晚 C', batchId: 'b2', meta: { slot: 'evening' } });
  s.save({ hash: H('d'), zip: ZIP, ownerId: 'own-1', title: '昨晚 D（不想看）', batchId: 'b2', meta: { slot: 'evening' } });
  s.save({ hash: H('x'), zip: ZIP, ownerId: 'own-2', title: '别人的', batchId: 'bx', meta: { slot: 'evening' } });
  now.t = Date.parse('2026-12-10T00:30:00Z'); // 北京 12-10 早：今天这批
  s.save({ hash: H('e'), zip: ZIP, ownerId: 'own-1', title: '今早 E', batchId: 'b3', meta: { slot: 'morning' } });
  const fb = s.feedback?.({ ownerId: 'own-1', hash: H('d'), action: 'dismiss' });
  assert.ok(!fb || fb.ok !== false);
  const h = s.history({ ownerId: 'own-1' });
  assert.equal(h.ok, true);
  assert.deepEqual(h.items.map((b) => b.batchId), ['b2', 'b1'], '今天那批 b3 不进往期；新→旧');
  assert.deepEqual(h.items[0].items.map((i) => i.title), ['昨晚 C'], '点了不想看的不再出现');
  assert.equal(h.items[0].slot, 'evening'); assert.equal(h.items[0].dayKey, '2026-12-09');
  assert.deepEqual(h.items[1].items.map((i) => i.title).sort(), ['昨早 A', '昨早 B']);
  assert.equal(s.history({ ownerId: 'own-1', limit: 1 }).items.length, 1);
  // 同一档刷新多次：只留最新那批；和今天正在显示的同档的不进往期
  now.t = Date.parse('2026-12-10T00:40:00Z');
  s.save({ hash: H('f'), zip: ZIP, ownerId: 'own-1', title: '今早刷新后 F', batchId: 'b4', meta: { slot: 'morning' } });
  assert.deepEqual(s.history({ ownerId: 'own-1' }).items.map((b) => b.batchId), ['b2', 'b1'], '今早被刷新替掉的 b3 不进往期');
  now.t = Date.parse('2026-12-09T11:30:00Z');
  s.save({ hash: H('g'), zip: ZIP, ownerId: 'own-1', title: '昨晚刷新 G', batchId: 'b5', meta: { slot: 'evening' } });
  now.t = Date.parse('2026-12-10T00:50:00Z');
  assert.deepEqual(s.history({ ownerId: 'own-1' }).items.map((b) => b.batchId), ['b5', 'b1'], '昨晚刷新过：只留最新的 b5');
  assert.deepEqual(s.history({ ownerId: 'own-3' }).items, []);
});

test('路由 ?view=history：返回 tckHistory；页面脚本有往期区、标签函数、点开才挂载', async () => {
  const route = fs.readFileSync(new URL('../../app/api/tomorrow/tck/today/route.js', import.meta.url), 'utf8');
  assert.match(route, /get\('view'\) === 'history'/);
  assert.match(route, /object: 'tckHistory'/);
  const src = fs.readFileSync(new URL('../../public/tck/today-tck.js', import.meta.url), 'utf8');
  assert.match(src, /TODAY_ENDPOINT \+ '\?view=history'/);
  assert.match(src, /d\.addEventListener\('toggle', function \(\) \{\r?\n\s+if \(!d\.open \|\| d\.dataset\.mounted\) return;/);
  const body = src.slice(src.indexOf('\n', src.indexOf('import { mountTck')) + 1);
  const ctx = vm.createContext({});
  vm.runInContext(body, ctx);
  assert.equal(ctx.historyLabel({ dayKey: '2026-12-09', slot: 'evening' }, '2026-12-10'), '昨天 · 晚间简报');
  assert.equal(ctx.historyLabel({ dayKey: '2026-12-08', slot: 'morning' }, '2026-12-10'), '前天 · 早间简报');
  assert.equal(ctx.historyLabel({ dayKey: '2026-12-07', slot: 'evening' }, '2026-12-10'), '12 月 7 日 · 周一 · 晚间简报');
  const v4 = fs.readFileSync(new URL('../../public/tomorrow-v4.js', import.meta.url), 'utf8');
  assert.match(v4, /'tckHistory'\]/, '往期区不被折进「更多」');
});
