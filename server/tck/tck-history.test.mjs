// 往期简报（12-10，对齐 Today「昨天 · 晚间简报」）：页面读 DSH 的稳定契约 GET /tck/batches（store.batches，按 dayKey+slot 成期 + 游标）；
// 交叉验：真 store.batches 的输出经页面的 historyBatches 映射后——今天正在显示那期不列、同档被刷新替掉的不列、点了不想看的卡不列；
// 页面标签「昨天 · 晚间简报」；默认收起、点开才挂载卡（只读）；「更早的简报」按 nextCursor 往下翻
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

function pageCtx() {
  const src = fs.readFileSync(new URL('../../public/tck/today-tck.js', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('\n', src.indexOf('import { mountTck')) + 1);
  const ctx = vm.createContext({});
  vm.runInContext(body, ctx);
  return { src, ctx };
}
const hist = (s, ctx) => JSON.parse(JSON.stringify(ctx.historyBatches(s.batches({ ownerId: 'own-1', limit: 7 }).items)));

test('store.batches → 页面 historyBatches：新→旧，排除今天正在显示那期与已隐藏的卡，带 dayKey/slot', () => {
  const { ctx } = pageCtx();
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
  const h = { items: hist(s, ctx) };
  assert.deepEqual(h.items.map((b) => b.batchId), ['b2', 'b1'], '今天那批 b3 不进往期；新→旧');
  assert.deepEqual(h.items[0].items.map((i) => i.title), ['昨晚 C'], '点了不想看的不再出现');
  assert.equal(h.items[0].slot, 'evening'); assert.equal(h.items[0].dayKey, '2026-12-09');
  assert.deepEqual(h.items[1].items.map((i) => i.title).sort(), ['昨早 A', '昨早 B']);
  // 同一档刷新多次：只留最新那批；和今天正在显示的同档的不进往期
  now.t = Date.parse('2026-12-10T00:40:00Z');
  s.save({ hash: H('f'), zip: ZIP, ownerId: 'own-1', title: '今早刷新后 F', batchId: 'b4', meta: { slot: 'morning' } });
  assert.deepEqual(hist(s, ctx).map((b) => b.batchId), ['b2', 'b1'], '今早被刷新替掉的 b3 不进往期');
  now.t = Date.parse('2026-12-09T11:30:00Z');
  s.save({ hash: H('g'), zip: ZIP, ownerId: 'own-1', title: '昨晚刷新 G', batchId: 'b5', meta: { slot: 'evening' } });
  now.t = Date.parse('2026-12-10T00:50:00Z');
  assert.deepEqual(hist(s, ctx).map((b) => b.batchId), ['b5', 'b1'], '昨晚刷新过：只留最新的 b5');
  assert.deepEqual(ctx.historyBatches(s.batches({ ownerId: 'own-3' }).items), []);
});

test('页面读 /tck/batches（游标翻「更早的简报」）；标签函数；点开才挂载', async () => {
  const src = fs.readFileSync(new URL('../../public/tck/today-tck.js', import.meta.url), 'utf8');
  assert.match(src, /const BATCHES_ENDPOINT = '\/api\/tomorrow\/tck\/batches'/);
  assert.match(src, /fetchBatches\(HISTORY_PAGE, cursor\)/, '「更早的简报」用上一页的 nextCursor 往下翻');
  assert.match(src, /data\.hasMore && data\.nextCursor/);
  assert.match(src, /d\.addEventListener\('toggle', function \(\) \{\r?\n\s+if \(!d\.open \|\| d\.dataset\.mounted\) return;/);
  const body = src.slice(src.indexOf('\n', src.indexOf('import { mountTck')) + 1);
  const ctx = vm.createContext({});
  vm.runInContext(body, ctx);
  assert.equal(ctx.historyLabel({ dayKey: '2026-12-09', slot: 'evening' }, '2026-12-10'), '昨天 · 晚间简报');
  assert.equal(ctx.historyLabel({ dayKey: '2026-12-08', slot: 'morning' }, '2026-12-10'), '前天 · 早间简报');
  assert.equal(ctx.historyLabel({ dayKey: '2026-12-07', slot: 'evening' }, '2026-12-10'), '12 月 7 日 · 周一 · 晚间简报');
  const v4 = fs.readFileSync(new URL('../../public/tomorrow-v4.js', import.meta.url), 'utf8');
  /* 2026-12-14 Today 对齐（lead 真机修正）：往期简报 #tckHistory 原留在主滚动流（beta05 实测 584px，把简报/日程往下顶），
     产品目标是「历史/往期收进折叠」→ tckHistory 不再留在 TODAY_KEEP，异步出现后收进 #todayMore「更多」折叠。
     旧断言「往期区不被折进更多」按新契约替换（不是削弱：改为同时校验不在白名单 + 进更多折叠）。 */
  assert.doesNotMatch(v4, /var TODAY_KEEP = \[[^\]]*'tckHistory'\]/, '往期区不再留在首屏白名单（收进「更多」折叠）');
  assert.match(v4, /hist[^;]*todayMore|tm\.contains\(hist\)/, '往期区异步出现后收进 todayMore「更多」折叠');
});

test('今天这批最多 3 张（对齐 Today）；更早几期跨月也标日期', () => {
  const { src, ctx } = pageCtx();
  assert.match(src, /const MAX_TODAY_CARDS = 3;/);
  assert.match(src, /data\.items\.slice\(0, MAX_TODAY_CARDS\)/);
  const four = ctx.historyBatches([{ dayKey: '2026-12-09', slot: 'evening', batchId: 'b', current: false, cards: ['a', 'b', 'c', 'd'].map((c) => ({ hash: c.repeat(64), title: c })) }]);
  assert.equal(four[0].items.length, 3, '往期每期也是 3 张封顶（封顶前生成的旧批）');
  assert.equal(ctx.historyLabel({ dayKey: '2026-11-28', slot: null }, '2026-12-01'), '11 月 28 日 · 周六 · 简报');
  assert.equal(ctx.historyLabel({ dayKey: '2026-12-31', slot: 'evening' }, '2027-01-01'), '昨天 · 晚间简报', '跨年也按天差算');
});
