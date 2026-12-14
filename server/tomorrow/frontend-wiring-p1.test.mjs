// 12-10 盘点 P1：资料/认识我存服务端、记忆回执可撤销、日记能删某天、手动早报用服务端那份——接线回归
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PROFILE_FIELDS } from './readModels/profile.js';
import { tomorrowPageSource } from '../../scripts/lib/page-source.mjs';

const html = tomorrowPageSource();
const v4 = fs.readFileSync(new URL('../../public/tomorrow-v4.js', import.meta.url), 'utf8');

test('① 资料字段：认识我各项都有服务端字段（他填的优先于推断）', () => {
  const fields = PROFILE_FIELDS.map((f) => f.field);
  for (const f of ['userName', 'identity', 'focus', 'rhythm', 'energy', 'focusTime', 'lifeScene', 'stage', 'cogneed']) assert.ok(fields.includes(f), '缺字段 ' + f);
  assert.equal(new Set(PROFILE_FIELDS.map((f) => f.id)).size, PROFILE_FIELDS.length, 'id 不重复');
});

test('① 前端：保存资料 / 改认识我 / 引导答案都写服务端；打开时以服务端为准，老的本机数据补存一次', () => {
  assert.match(html, /window\.__v4SaveProfile\(\{ userName: S\.name, identity: S\.identity, focus: S\.focus \}/);
  assert.match(html, /window\.__v4SaveDim\(dm\.key, op\)/);
  assert.match(html, /window\.__v4SaveProfile\(obPatch\)/);
  assert.match(html, /window\.__tmProfileApply = function\(f\)/);
  assert.ok(v4.includes("api('POST', 'profile', patch)") && v4.includes("api('GET', 'profile')"));
  assert.ok(v4.includes('没存到服务器'), '没同步上要如实说');
});

test('② 「记忆已更新」可撤销：真删这条（mode clear，不删原话）；「早就记着了」不给撤销', () => {
  assert.ok(v4.includes("api('DELETE', 'memory/' + encodeURIComponent(id), { mode: 'clear', withRaw: false })"));
  assert.ok(v4.includes("line.textContent.indexOf('记忆已更新：') !== 0"));
});

test('③ 日记：能删某一天，展开有那天的几件事', () => {
  assert.ok(v4.includes("api('DELETE', 'diaries/' + encodeURIComponent(day))"));
  assert.ok(v4.includes('v4-d-ev'));
});

test('④ 手动生成早报：读服务端同源实时快照 /api/tomorrow/brief；读不到如实说可重试', () => {
  // 第七轮 A5/G1：Today 简报改为每次读 /api/tomorrow/brief（同一 counts/asOf/dataVersion），不再持久化旧 S.brief。
  const today = fs.readFileSync(new URL('../../public/js/tomorrow-today.js', import.meta.url), 'utf8');
  assert.match(today, /TomorrowAPI\.get\("\/api\/tomorrow\/brief"\)\.then\(function\(d\)\{/);
  assert.match(today, /今天的简报暂时没读到，稍后刷新再试/);
  assert.ok(today.includes('renderTodayBriefLive'), 'renderToday 必须重取实时快照');
});
