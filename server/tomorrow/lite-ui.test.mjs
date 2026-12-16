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
  // B2：经典版改为同序 defer bundle（源文件 public/tomorrow-v4.js 仍保留，可回退）；入口仍由 defer 脚本加载。
  assert.ok(html.includes('<script src="/tomorrow-v4.js" defer></script>')
    || /<script[^>]+defer[^>]+data-tm-bundle="defer"[^>]+src="\/build\/classic\/classic-defer-[^"]+\.js"/.test(html),
  '经典版必须加载 defer bundle（含 tomorrow-v4.js）');
  for (const k of ["'todayMore'", "'memMore'", "'factForm'", "'memSourceTabs'", "'diaries?limit=7'", "'routines'", "'PATCH', 'routines/", "'DELETE', 'routines/", "api('GET', 'skills')", 'data-v4-skills', 'v4SkillsRow', 'v4-res-full', '看全文']) assert.ok(v4.includes(k), '缺：' + k);
});

test('文案：候选确认区（我猜的，对吗？/对，记下）随确认卡下线移除；记忆显示把「用户」说成「你」（只改显示）', () => {
  assert.ok(!html.includes('我猜的，对吗？'), '候选确认区标题应已移除');
  assert.ok(!html.includes('extractSelectAll'), '批量确认控件应已移除');
  const v4 = fs.readFileSync(new URL('../../public/tomorrow-v4.js', import.meta.url), 'utf8');
  assert.ok(v4.includes("function youText(t) { return String(t == null ? '' : t).replace(/用户的/g, '你的').replace(/用户/g, '你'); }"), 'youText 显示映射保留');
  assert.match(html, /esc\(youText\(/);
});

test('B2 轻量化构建：TM core 先于 main；early/main/chat/defer 为 hashed bundle；TCK 懒加载；旧源文件保留', () => {
  const coreAt = html.search(/<script data-tm-core src="\/build\/classic\/tm-core-[A-Za-z0-9]+\.js"><\/script>/);
  const mainAt = html.indexOf('<!-- TM_BUNDLE:main:BEGIN -->');
  assert.ok(coreAt > 0 && mainAt > coreAt, 'TM core 必须在 main bundle 之前执行（fetch shim / manifest / 模块注册）');
  assert.ok(!html.includes('<script type="module" src="/tck/today-tck.js"></script>'), 'TCK 改为进入 Today 时懒加载，不再静态 module');
  assert.match(html, /<!-- TM_BUNDLE:main:END -->\s*<!-- TM_BUNDLE:chat:BEGIN -->\s*<script data-tm-bundle="chat" src="\/build\/classic\/classic-chat-[A-Za-z0-9]+\.js"><\/script>\s*<!-- TM_BUNDLE:chat:END -->\s*<script src="\/qa\/qa-card\.js"><\/script>/,
    'chat 必须在 main 之后同步执行；qa-card 紧随 chat');
  assert.match(html, /<!-- TM_BUNDLE:defer:BEGIN -->\s*<script defer data-tm-bundle="defer" src="\/build\/classic\/classic-defer-[A-Za-z0-9]+\.js"><\/script>\s*<!-- TM_BUNDLE:defer:END -->/,
    'defer 组必须是 defer 单文件，保持原执行时机');
  assert.ok(!html.includes('<script src="/js/tomorrow-core.js"></script>'), '主脚本已由 main bundle 接管，不能再重复加载旧标签');
  for (const [group, name] of [['early', 'classic-early'], ['main', 'classic-main'], ['chat', 'classic-chat'], ['defer', 'classic-defer']]) {
    assert.match(html, new RegExp('data-tm-bundle="' + group + '" src="/build/classic/' + name + '-[A-Za-z0-9]+\\.js"'), group + ' bundle 缺失');
  }
  for (const ref of [...html.matchAll(/src="(\/build\/classic\/[^"]+)"/g)].map((m) => m[1])) {
    assert.ok(fs.existsSync(new URL('../../public' + ref, import.meta.url)), 'bundle 产物不存在: ' + ref);
  }
  for (const old of ['js/tomorrow-core.js', 'js/tomorrow-chat.js', 'tomorrow-v4.js', 'card-v2-renderer.js']) {
    assert.ok(fs.existsSync(new URL('../../public/' + old, import.meta.url)), '旧源文件必须保留以支持回退: ' + old);
  }
});

test('B2 能力清单与模块接管：habits 关闭时不请求；Today 由 views/today 接管且保留旧逻辑兜底', () => {
  const today = fs.readFileSync(new URL('../../public/js/tomorrow-today.js', import.meta.url), 'utf8');
  assert.match(today, /function hgGate\(then\)\{/);
  assert.match(today, /window\.TM\.has\("habits"\)/);
  assert.match(today, /if \(!hgGate\(hgRenderToday\)\)/);
  assert.match(today, /if \(!hgGate\(hgRenderMine\)\)/);
  const v4 = fs.readFileSync(new URL('../../public/tomorrow-v4.js', import.meta.url), 'utf8');
  assert.match(v4, /window\.TM\.hasModule\("today-schedule"\)/);
  assert.match(v4, /window\.TM\.refresh\("today-schedule"\)/);
  assert.match(v4, /!window\.TM\.hasModule\("today-schedule"\) && !todaySchedHtml/, 'manifest 失败时旧 todaySched 必须兜底');
});
