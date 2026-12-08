// B3 #55 界面动态生成：块生成 / scene 排序 / capacity 密度 / 空态 / 非法输入。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { BLOCK_TYPES, layoutOf, validLayoutSugs, layoutProfile } = await import('./dynamicLayout.js');

const feeds = [
  { id: 't1', title: '整理项目方案', decision: 'give_now', deliveryState: 'push', tier: 'full' },
  { id: 't2', title: '联系供应商', decision: 'later', deliveryState: 'deferred_dnd', tier: null },
  { id: 't3', title: '复盘进度', decision: 'skip', deliveryState: 'suppressed', tier: null },
];

test('B3 layout：五个块齐全、priority 升序、id 唯一', () => {
  const r = layoutOf({ feedItems: feeds, scene: 'work', capacity: 'enough' });
  assert.equal(r.mode, 'rule');
  assert.equal(r.blocks.length, 5);
  assert.deepEqual(r.blocks.map((b) => b.type), ['greeting', 'insight-strip', 'feed-grid', 'silence', 'voice-entry'], 'work 默认序');
  assert.deepEqual(r.blocks.map((b) => b.priority), [0, 1, 2, 3, 4]);
  assert.equal(new Set(r.blocks.map((b) => b.id)).size, 5);
  assert.ok(r.note.includes('规则版界面生成') && r.note.includes('非模型'), '诚实标注');
  for (const t of BLOCK_TYPES) assert.ok(r.blocks.some((b) => b.type === t));
});

test('B3 layout：scene 排序——commute 语音入口首位、rest 沉默留痕首位', () => {
  assert.equal(layoutOf({ feedItems: feeds, scene: 'commute' }).blocks[0].type, 'voice-entry');
  assert.equal(layoutOf({ feedItems: feeds, scene: 'commute' }).blocks[1].type, 'greeting');
  assert.equal(layoutOf({ feedItems: feeds, scene: 'rest' }).blocks[0].type, 'silence');
  assert.equal(layoutOf({ feedItems: feeds, scene: 'rest' }).blocks[4].type, 'voice-entry');
});

test('B3 layout：capacity 密度——enough 双列全文 / tight 单列 / full 单列+摘要块', () => {
  const enough = layoutOf({ feedItems: feeds, capacity: 'enough' }).blocks.find((b) => b.type === 'feed-grid');
  assert.equal(enough.density, 'normal');
  assert.equal(enough.items.length, 3);
  assert.equal(enough.items[0].decision, 'give_now', 'normal 保留完整条目');
  const tight = layoutOf({ feedItems: feeds, capacity: 'tight' }).blocks.find((b) => b.type === 'feed-grid');
  assert.equal(tight.density, 'compact');
  const full = layoutOf({ feedItems: feeds, capacity: 'full' }).blocks.find((b) => b.type === 'feed-grid');
  assert.equal(full.density, 'minimal');
  assert.deepEqual(Object.keys(full.items[0]).sort(), ['id', 'tier', 'title'], '摘要块只保留 id/title/tier');
  assert.equal(layoutOf({ feedItems: feeds, capacity: 'full' }).density, 'minimal');
});

test('B3 layout：空态——无卡片仍出五块，feed 空、沉默计数 0/0', () => {
  const r = layoutOf({ feedItems: [], insightItems: [], scene: 'work', capacity: 'enough' });
  assert.equal(r.blocks.length, 5);
  const grid = r.blocks.find((b) => b.type === 'feed-grid');
  assert.equal(grid.items.length, 0);
  const silence = r.blocks.find((b) => b.type === 'silence');
  assert.deepEqual(silence.items, [{ later: 0, skip: 0 }]);
});

test('B3 layout：沉默计数派生正确（later/skip）', () => {
  const silence = layoutOf({ feedItems: feeds }).blocks.find((b) => b.type === 'silence');
  assert.deepEqual(silence.items, [{ later: 1, skip: 1 }]);
});

test('B3 layout：非法输入 fail-closed', () => {
  assert.equal(layoutOf({ scene: 'bogus' }).ok, false);
  assert.equal(layoutOf({ scene: 'bogus' }).error.code, 'layout.invalid_scene');
  assert.equal(layoutOf({ capacity: 'overflow' }).ok, false);
  assert.equal(layoutOf({ capacity: 'overflow' }).error.code, 'layout.invalid_capacity');
});

// —— B3 #55 追加（2026-11-30）：布局调整建议接真模型 ——
test('B3 layout 模型：validLayoutSugs 白名单（area 三值），非法 area/非对象被过滤', () => {
  const out = validLayoutSugs([
    { area: 'tab-order', change: '常用页提前', reason: '打开频率高' },
    { area: 'visibility', change: '隐藏从未打开的入口' },
    { area: 'emphasis', change: '首屏突出常用入口', reason: 42 },
    { area: 'bogus', change: '非法区域应被丢弃' },
    null,
    'not-an-object',
    { change: '缺少 area 应被丢弃' },
  ]);
  assert.equal(out.length, 3);
  assert.deepEqual(out.map((s) => s.area), ['tab-order', 'visibility', 'emphasis']);
  assert.equal(out[0].change, '常用页提前');
  assert.equal(out[0].reason, '打开频率高');
  assert.equal(out[2].reason, '', '非字符串 reason 清洗为空串');
});

test('B3 layout 模型：validLayoutSugs 非数组/空数组 → 空；trim 清洗；上限 10 条', () => {
  assert.deepEqual(validLayoutSugs(null), []);
  assert.deepEqual(validLayoutSugs('x'), []);
  assert.deepEqual(validLayoutSugs([]), []);
  assert.deepEqual(validLayoutSugs([{ area: '  tab-order  ', change: '  提前  ', reason: '  常用  ' }]),
    [{ area: 'tab-order', change: '提前', reason: '常用' }]);
  const many = Array.from({ length: 15 }, (_, i) => ({ area: 'visibility', change: 'c' + i, reason: 'r' + i }));
  const capped = validLayoutSugs(many);
  assert.equal(capped.length, 10, '上限 10 条');
  assert.equal(capped[9].change, 'c9');
});

test('B3 layout 模型：layoutProfile 规则路径（env 未开）→ mode rule / llmImplemented false / 空建议', async () => {
  const r = await layoutProfile({ usageText: '常用首页与任务页；语音页从不打开', env: {} });
  assert.equal(r.ok, true);
  assert.equal(r.mode, 'rule');
  assert.equal(r.llmImplemented, false);
  assert.deepEqual(r.suggestions, []);
  assert.equal(r.rule, '布局调整建议（规则基线）· 不猜测：无依据即空建议；真实模型未启用（llmImplemented:false）');
});
