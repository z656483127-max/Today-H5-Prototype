// 傻瓜版（12-10 展示前轻量化）：收口只靠 html.lite + 外置 CSS，可一键关；关键收口项都在；不删功能入口。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../../public/tomorrow.html', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../../public/tomorrow-lite.css', import.meta.url), 'utf8');

test('开关：默认加 html.lite，tm-lite=0 可关；样式外置（不涨 tomorrow.html 行数门）', () => {
  assert.match(html, /localStorage\.getItem\('tm-lite'\) !== '0'\) document\.documentElement\.classList\.add\('lite'\)/);
  assert.match(html, /<link rel="stylesheet" href="\/tomorrow-lite\.css">/);
  assert.ok(html.split('\n').length <= 13634);
  for (const line of css.split('\n').filter((l) => l.includes('{display:none'))) assert.match(line, /^html\.lite /, '每条收口都只在 html.lite 下生效：' + line);
});

test('收口项：对话说明行/赞踩/情绪读数、今天页只留问候+卡、记忆计数条/来源切换/手动输入、我的页说明小字与演示入口', () => {
  for (const sel of ['.composer-note', '#chatBody .fb-row', '#emotionCue', '#page-today > *:not(.page-topbar):not(.hero):not(#tckToday):not(#todayBatches)',
    '#tckToday .tck-card ~ .tck-card ~ .tck-card ~ .tck-card', '#page-memory > .strip', '#memSourceTabs', '#factForm', '.mine-row .sub', '#collectSourcesOpen', '#healthOpen']) {
    assert.ok(css.includes(sel), '缺收口：' + sel);
  }
});

test('文案：候选区叫「我猜的，对吗？」、按钮「对，记下」；记忆显示把「用户」说成「你」（只改显示）', () => {
  assert.ok(html.includes('我猜的，对吗？'));
  assert.ok(html.includes('>对，记下</button>'));
  assert.match(html, /function youText\(t\)\{ return String\(t == null \? "" : t\)\.replace\(\/用户的\/g, "你的"\)\.replace\(\/用户\/g, "你"\); \}/);
  assert.match(html, /esc\(youText\(f\.text\)\)/);
});
