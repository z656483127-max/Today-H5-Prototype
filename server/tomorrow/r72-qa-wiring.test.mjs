// R7.2 QA：首屏授权/本地天气/今日星期/画像编号/周复盘过滤的回归护栏（源码级接线 + 纯函数由各自测试覆盖）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('R7.2 首屏授权：点击才触发系统权限（无自动 requestPermission/getUserMedia/getCurrentPosition 调用）；一次标记/清理存在', () => {
  const chat = read('public/js/tomorrow-chat.js');
  assert.match(chat, /function obAskPermissions\(/);
  assert.match(chat, /function obAskGeo\(/);
  assert.match(chat, /navigator\.geolocation\.getCurrentPosition\(/);
  assert.match(chat, /function obMarkPermSeen\(/);
  assert.match(chat, /tm-perm-seen\./);
  assert.match(read('public/authn.js'), /tm-perm-seen\./);
  assert.match(read('public/user-login.html'), /tm-perm-seen\./);
  // 权限调用必须位于各自点击处理函数里（不出现顶层自动调用）。
  const between = (start, end) => { const a = chat.indexOf(start); const b = chat.indexOf(end, a + 1); return a >= 0 && b > a ? chat.slice(a, b) : ''; };
  assert.ok(between('function obAskGeo(', 'function obAskNotify(').includes('geolocation.getCurrentPosition('));
  assert.ok(between('function obAskMic(', 'function obAskPermissions(').includes('getUserMedia('));
  assert.ok(read('public/js/tomorrow-memory.js').includes('requestPermission'));
});

test('R7.2 天气接口：缺参先校验、no-store、per-owner 缓存、限流与在途合并都在路由里', () => {
  const route = read('app/api/tomorrow/weather/route.js');
  assert.match(route, /parseWeatherCoords\(latRaw, lonRaw\)/);
  assert.match(route, /NO_STORE/);
  assert.match(route, /const key = who \+ '\|' \+ lat\.toFixed\(2\)/);
  assert.match(route, /RATE_MAX/);
  assert.match(route, /weather\.rate_limited/);
  assert.match(route, /inflight/);
  assert.match(route, /readForOwner\(request, async \(actor\) =>/);
});

test('R7.2 本地天气进 Today（context.weather，12h 内）', () => {
  const today = read('public/js/tomorrow-today.js');
  assert.match(today, /function localWeatherForToday\(/);
  assert.match(today, /S\.context\.weather/);
  assert.match(today, /本地天气 /);
});

test('R7.2 星期校正不依赖材料意图（整理今天的安排也走 correctShanghaiWeekdays）', () => {
  const route = read('app/api/chat/route.js');
  assert.ok((route.match(/const title = correctShanghaiWeekdays\(rawTitle, nowMs\);/g) || []).length >= 2);
  assert.ok((route.match(/typeof rawMd === 'string' \? correctShanghaiWeekdays\(rawMd, nowMs\)/g) || []).length >= 2);
  assert.ok(!/askedMaterial \? correctShanghaiWeekdays\(tidyRes\.markdown/.test(route));
});

test('R7.2 画像编号剥离 / QA 测试痕迹不进模型上下文', () => {
  assert.match(read('server/tomorrow/memory/summary.js'), /stripSummaryCitations/);
  assert.match(read('server/tomorrow/prompts/maintenance.js'), /不要把（m1）这类内部编号写进正文/);
  const ms = read('server/tomorrow/messageStore.js');
  assert.ok((ms.match(/!isQaTraceText\(item\.text\)/g) || []).length >= 2);
  assert.match(read('server/tomorrow/chat/turn.js'), /!isQaTraceText\(item\.text\)/);
});
