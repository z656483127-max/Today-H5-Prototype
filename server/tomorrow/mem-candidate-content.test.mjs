// mem-candidate-content.test.mjs —— 候选具体内容（cc 2026-12-06 指派，替代原 memory.updated 前端展示）静态契约 + 纯函数重放。
// 背景：记忆 tab 的红点只给「有 N 条待确认」（笼统），用户看不到「具体是什么」。本测试锁住三件事——
//   ① 数字红点保留（0/读失败隐藏，不误清零），并补 title 指向记忆页看具体内容；
//   ② 记忆页「这些要记住吗」候选列表每条显示：text 摘要（前 60 字）+ 类别（type/domain）+ 来源；
//   ③ 摘要只用于显示，确认回写进记忆的必须是完整原文（data-ex-text）。
// 不启浏览器/不联网：对 public/tomorrow.html 源码做结构断言（同 extractBatchUi / mem-badge-viz-unified 范式），
// 摘要/类别两个纯函数按 everyday-intent 范式从 HTML 原样提取重放。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tomorrowPageSource } from '../../scripts/lib/page-source.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const html = tomorrowPageSource();
// E1 瘦身：候选区样式原样搬到 public/tomorrow-core.css，样式断言查样式源。
const pageCss = fs.readFileSync(path.join(root, 'public', 'tomorrow-core.css'), 'utf8');

// 摘要/类别是页面内纯函数：原样切片后重放，行为断言不依赖浏览器。
function loadHelpers() {
  const start = html.indexOf('  function exSummary(t)');
  const end = html.indexOf('  function renderExtract(');
  assert.ok(start > 0 && end > start, '找不到 exSummary/exCategory 纯函数（候选摘要/类别）');
  return Function(html.slice(start, end) + '\nreturn { exSummary: exSummary, exCategory: exCategory };')();
}

test('候选列表显示具体内容：每条候选 = text 摘要 + 类别 + 来源，完整原文随身带', () => {
  const idx = html.indexOf('function renderExtract(');
  assert.ok(idx > 0, '记忆页候选列表渲染函数 renderExtract 必须存在');
  const block = html.slice(idx, idx + 6000);
  // ② 条目行：完整原文放 data-ex-text（供确认回写）；.txt 显示摘要；.cat 显示类别；.src 显示来源
  assert.match(block, /data-ex-text="' \+ esc\(c\.text\)/, '每条候选必须带完整原文 data-ex-text');
  assert.match(block, /class="txt" title="' \+ esc\(c\.text\) \+ '">' \+ esc\(exSummary\(c\.text\)\)/, '.txt 必须显示 text 摘要、title 给全文');
  assert.match(block, /class="cat">类别：' \+ esc\(exCategory\(c\)\)/, '.cat 必须显示类别');
  assert.match(block, /来源：' \+ esc\(c\.source/, '.src 必须显示来源');
  // 列表仍挂在确认区；12-10 傻瓜版起标题改为「我猜的，对吗？」（直写开着后这里只剩推断）
  assert.ok(html.includes('我猜的，对吗？'), '记忆页必须保留候选区标题「我猜的，对吗？」');
  assert.ok(html.includes('id="extractList"'), '候选列表容器 extractList 必须存在');
});

test('候选摘要行为：前 60 字，超出加省略号；短句/空值原样安全', () => {
  const { exSummary } = loadHelpers();
  assert.equal(exSummary('我对花生过敏'), '我对花生过敏', '短句不截断');
  assert.equal(exSummary(''), '', '空串安全');
  assert.equal(exSummary(null), '', 'null 安全');
  assert.equal(exSummary(undefined), '', 'undefined 安全');
  const long = '我'.repeat(100);
  const cut = exSummary(long);
  assert.equal(cut, '我'.repeat(60) + '…', '超过 60 字取前 60 字 + 省略号');
  assert.equal(cut.length, 61, '摘要长度 = 60 + 1');
  assert.equal(exSummary(long).startsWith('我'.repeat(60)), true);
  assert.ok(exSummary(long).length < long.length, '摘要必须比原文短，列表才不会堆长文');
  assert.equal(exSummary('我'.repeat(60)), '我'.repeat(60), '恰好 60 字不截断');
});

test('候选类别行为：type → 事实/禁忌；domain → 中文类别；缺/未知 domain 如实回退', () => {
  const { exCategory } = loadHelpers();
  assert.equal(exCategory({ type: 'fact' }), '事实');
  assert.equal(exCategory({ type: 'taboo' }), '禁忌');
  assert.equal(exCategory({ type: 'fact', domain: 'work' }), '事实 · 工作');
  assert.equal(exCategory({ type: 'fact', domain: 'life' }), '事实 · 生活');
  assert.equal(exCategory({ type: 'fact', domain: 'health' }), '事实 · 健康');
  assert.equal(exCategory({ type: 'fact', domain: 'projects' }), '事实 · 项目');
  assert.equal(exCategory({ type: 'taboo', domain: 'people' }), '禁忌 · 人物');
  assert.equal(exCategory({ type: 'fact', domain: 'custom-zone' }), '事实 · custom-zone', '未知 domain 原样显示，不编造');
  assert.equal(exCategory(null), '事实', '缺字段回退到「事实」');
  assert.equal(exCategory({}), '事实');
});

test('确认回写用完整原文：data-ex-text 优先，摘要只用于显示、绝不写进记忆', () => {
  const anchor = html.indexOf("closest('#extractList [data-ex-confirm]");
  assert.ok(anchor > 0, '确认按钮事件委托必须存在');
  const seg = html.slice(anchor, anchor + 2200);
  assert.match(seg, /var text = card \? \(card\.getAttribute\('data-ex-text'\)/, '确认必须优先读 data-ex-text 完整原文');
  assert.match(seg, /card\.querySelector\('\.txt'\) \? card\.querySelector\('\.txt'\)\.textContent : ''/, '旧数据回退读 .txt，保证兼容');
  // 反向锁：不得把 data-ex-text 摘掉后继续用截断的 .txt 当原文（旧写法）
  assert.doesNotMatch(seg, /var text = card && card\.querySelector\('\.txt'\) \? card\.querySelector\('\.txt'\)\.textContent : '';/);
});

test('数字红点保留：仍取 extract 条数上数字、0/读失败隐藏；title 指向「点开记忆页看具体内容」', () => {
  // ① 红点数字逻辑不动：0/读失败不误清零，>99 显示 99+
  assert.match(html, /b\.hidden = !\(n > 0\)/, '红点 0/读失败隐藏');
  assert.match(html, /n > 99 \? "99\+" : String\(n\)/, '红点数字仍保留（>99 收敛）');
  assert.match(html, /function refreshMemTabBadge\(\)/, '红点取数函数仍在');
  assert.match(html, /apiSend\("GET", "\/api\/tomorrow\/extract\?limit=100"\)/, '红点仍取 extract 条数');
  // 红点与候选列表同一份响应：数字 + 列表一起刷新（只看数字不够，要看得到具体内容）
  assert.match(html, /S\.extractCount = d\.items\.length;[^\n]*paintMemTabBadge\(S\.extractCount\)/, '记忆页渲染同时刷新红点');
  assert.match(html, /box\.innerHTML = \(d\.items\.length \? bar : ''\) \+ d\.items\.map/, '同一响应渲染候选列表');
  // 红点语义提示：hover 告诉你点开记忆页看具体内容
  assert.match(html, /点开记忆页看具体内容/, '红点 title 必须把「具体内容在哪看」说清楚');
});

test('候选类别/摘要样式：cat 独立成行、文本侧可收缩（长候选不溢出）', () => {
  assert.match(pageCss, /\.mem-item \.cat\{[^}]*font-size:var\(--text-xs\)[^}]*color:var\(--color-brand-ink\)/, '类别用品牌色小字，和来源区分');
  assert.match(pageCss, /#extractList \.mem-item \.src,#extractList \.mem-item \.cat\{display:block\}/, '类别与来源各占一行');
  assert.match(pageCss, /\.ex-check \.ex-txt\{min-width:0;flex:1\}/, '文本侧 min-width:0 可收缩（三档不溢出）');
});
