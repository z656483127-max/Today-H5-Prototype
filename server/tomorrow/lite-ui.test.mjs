// 傻瓜版（12-10 展示前轻量化）：收口只靠 html.lite + 外置 CSS，可一键关；关键收口项都在；不删功能入口。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tomorrowPageSource, tomorrowHtmlSource } from '../../scripts/lib/page-source.mjs';

const html = tomorrowPageSource();
const css = fs.readFileSync(new URL('../../public/tomorrow-lite.css', import.meta.url), 'utf8');

test('只有一套正式版界面：始终加 html.lite；样式外置（不涨 tomorrow.html 行数门）', () => {
  assert.match(html, /<script>document\.documentElement\.classList\.add\('lite'\);/); assert.ok(!html.includes("getItem('tm-lite')"), '只有一套界面：不再有切回旧排布的开关');
  assert.match(html, /<link rel="stylesheet" href="\/tomorrow-lite\.css">/);
  assert.ok(tomorrowHtmlSource().split('\n').length <= 11200);
  for (const line of css.split('\n').filter((l) => l.includes('{display:none') && !l.startsWith('.v4-'))) assert.match(line, /^html\.lite /, '每条收口都只在 html.lite 下生效：' + line);
});

const v4 = fs.readFileSync(new URL('../../public/tomorrow-v4.js', import.meta.url), 'utf8');

test('v4 原则：简化用法不删功能——这些功能入口绝不允许被 display:none', () => {
  const hidden = css.split('\n').filter((l) => !l.includes(':not(.v4-open)')).filter((l) => /display:none/.test(l) || /^html\.lite [^{]*,\s*$/.test(l)).join('\n');
  for (const sel of ['.fb-row', '#factForm', '#memSourceTabs', '#todayBatches', '#collectSourcesOpen', '#healthOpen', '#calCard', '#dimList',
    'data-dsub', 'data-nav', '#relationLine', '#extractBatchBar', 'pref-row', '.tck-card ~']) {
    const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); assert.ok(!new RegExp(esc + '(?![\\w-])[^\\s,{]*\\s*(\\{|,|$)', 'm').test(hidden), '功能入口被藏了：' + sel); // 只拦「整块被藏」，块内读数可收
  }
});

test('v4 入口都有家：页尾「更多」折叠、首次引导、每天的记录、定时任务', () => {
  assert.ok(html.includes('<script src="/tomorrow-v4.js" defer></script>'));
  for (const k of ["'todayMore'", "'memMore'", "'factForm'", "'memSourceTabs'", "'diaries?limit=7'", "'routines'", "'PATCH', 'routines/", "'DELETE', 'routines/", "api('GET', 'skills')", 'data-v4-skills', 'v4SkillsRow', 'v4-res-full', '看全文']) assert.ok(v4.includes(k), '缺：' + k);
});

test('文案：候选区叫「我猜的，对吗？」、按钮「对，记下」；记忆显示把「用户」说成「你」（只改显示）', () => {
  assert.ok(html.includes('我猜的，对吗？'));
  assert.ok(html.includes('>对，记下</button>'));
  assert.match(html, /function youText\(t\)\{ return String\(t == null \? "" : t\)\.replace\(\/用户的\/g, "你的"\)\.replace\(\/用户\/g, "你"\)/);
  assert.match(html, /esc\(youText\(f\.text\)\)/);
});
