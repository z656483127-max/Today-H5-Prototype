// mem-badge-viz-unified.test.mjs —— ⑤ 记忆标签红点 + ⑩ isViz 同词三路统一（DSH 2026-12-06，任务 5+8）静态契约测试。
// 不启浏览器/不联网：对 public/tomorrow.html 源码做结构断言（同 extractBatchUi / qa-card-static 范式）；
// 另把 wantsPlan 从 HTML 里原样提取重放（同 everyday-intent 范式），行为断言「帮我做简报」这类句不再被本地劫持成草案。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tomorrowPageSource } from '../../scripts/lib/page-source.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const html = tomorrowPageSource();
// E1 瘦身：红点样式原样搬到 public/tomorrow-core.css，样式断言查样式源。
const pageCss = fs.readFileSync(path.join(root, 'public', 'tomorrow-core.css'), 'utf8');

// —— ⑤ 记忆红点：随确认卡下线移除（2026-12-11 自动记忆；2026-12-14 清理死代码）——
// 原「待确认候选数」红点已无数据来源，不得回归；页面不再挂 data-mem-badge 或取数/样式。

test('⑤ 记忆红点随确认卡下线移除：Tab/抽屉/边栏不再挂 data-mem-badge，也无取数/样式残留', () => {
  assert.equal((html.match(/data-mem-badge/g) || []).length, 0, '不再挂 data-mem-badge');
  assert.doesNotMatch(html, /function refreshMemTabBadge\(/);
  assert.doesNotMatch(html, /function paintMemTabBadge\(/);
  assert.doesNotMatch(pageCss, /\.mem-badge\{/);
});

// —— ⑩ isViz 同词三路统一：报告/汇报/简报族 → 服务端文档链路（开工具）；本地可视化只留「可视化/对比」专属词 ——

test('⑩ isViz 本地拦截收窄：只认「可视化」与「对比+生成动词」，报告/汇报/简报/早报不再本地出卡', () => {
  assert.match(html, /var isViz = \/可视化\/\.test\(text\) \|\| \(\/对比\/\.test\(text\) && \/生成\|做\|给我\|来\|页\|看看\/\.test\(text\)\)/);
  assert.doesNotMatch(html, /\(\/对比\|汇报\|报告\|简报\|早报\//, '旧五词组拦截必须移除');
});

test('⑩ wantsPlan 产出词族补齐：简报/早报也交服务端（本地不建草案）', () => {
  assert.match(html, /\/\(周报\|月报\|季度报告\|PPT\|ppt\|幻灯片\|演示文稿\|报告\|简报\|早报\|文档\|清单\|总结\|纪要\|表格\|可视化\|汇报\|方案\)\//);
  const wantsPlan = Function(html.slice(html.indexOf('  function wantsPlan(t)'), html.indexOf('  function serverRespond(')) + 'return wantsPlan;')();
  assert.equal(wantsPlan('帮我做简报'), false, '帮我做简报不建草案');
  assert.equal(wantsPlan('生成一份报告'), false, '生成一份报告不建草案');
  assert.equal(wantsPlan('做个汇报'), false, '做个汇报不建草案');
});

test('⑩ chatTurn 工具开关对齐：动词表补 交/写/翻译/整理/汇报/总结，制品表补 汇报/简报/早报/可视化，裸「汇报一下/总结一下」也开工具', () => {
  assert.match(html, /var wantsDoc = \/\(\?:做\|生成\|给我\|要\|整\|来\|弄\|交\|写\|翻译\|整理\|汇报\|总结\)\[\^。！？\]\{0,14\}\(\?:PPT\|ppt\|幻灯片\|演示文稿\|文档\|表格\|Excel\|PDF\|pdf\|周报\|月报\|季报\|日报\|报告\|简报\|早报\|汇报\|纪要\|总结\|清单\|方案\|可视化\)\//);
  assert.match(html, /\/\(\?:\^\|\[。！？，、\]\)\\s\*\(\?:汇报\|总结\|整理\)\[一下\]\?\(\?:吧\)\?\\s\*\$\/\.test\(text\)/);
});

test('⑩ 行为重放：同词族同一去处（都不再被本地 viz 拦截；wantsPlan 一律交服务端）', () => {
  const wantsPlan = Function(html.slice(html.indexOf('  function wantsPlan(t)'), html.indexOf('  function serverRespond(')) + 'return wantsPlan;')();
  for (const t of ['生成一份报告', '生成一份周报', '做个汇报', '汇报一下', '生成简报', '帮我写周报', '明天做简报']) {
    assert.equal(wantsPlan(t), false, t + ' 不建本地草案');
  }
});
