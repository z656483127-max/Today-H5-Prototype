// P0-2 时间归一测试（2026-12-13，xagent NormalizeTime 口径）：
// 锚点固定 2026-12-13（周日，UTC 时区保证确定性）；覆盖相对词/显式日期/周几/时段/循环/模糊拒绝/装配降级/落库持久。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeTimeContext, attachTimeContext, timeMarkOf, addDays, nextWeekdayOf, timezoneOf } from './timeContext.js';
import { extractTemplateFacts } from '../memoryExtract.js';
import { createMemoryStore } from '../memory.js';

const TZ = 'UTC';
const ANCHOR = Date.parse('2026-12-13T04:00:00Z'); // 周日
const norm = (text, opts = {}) => normalizeTimeContext(text, { anchorAt: ANCHOR, timezone: TZ, ...opts });

test('相对词：今天/明天/后天/昨天/前天', () => {
  assert.equal(norm('今天上午开会').date, '2026-12-13');
  assert.equal(norm('明天交方案').date, '2026-12-14');
  assert.equal(norm('后天出发').date, '2026-12-15');
  assert.equal(norm('昨天定的事').date, '2026-12-12');
  assert.equal(norm('前天聊过').date, '2026-12-11');
});

test('时段词 → datetime 且 24 小时制换算', () => {
  assert.deepEqual([norm('明天上午10点').precision, norm('明天上午10点').clock], ['datetime', '10:00']);
  assert.deepEqual([norm('明天下午3点').clock, norm('明天下午3点半').clock], ['15:00', '15:30']);
  assert.equal(norm('后天晚上8点').clock, '20:00');
  assert.equal(norm('明天中午12点').clock, '12:00');
  assert.equal(norm('明天晚上12点').clock, '00:00');
});

test('显式日期与无年份顺延', () => {
  assert.equal(norm('2026-12-20 交付').date, '2026-12-20');
  assert.equal(norm('12月16号').date, '2026-12-16');
  assert.equal(norm('12月3号').date, '2027-12-03'); // 已过 → 明年
  assert.equal(norm('3号前提交').date, '2027-01-03'); // 本月已过 → 下月
});

test('周几：取锚点之后最近的（今天周日 → 周五=12-18，周一=12-14，周日=今天）', () => {
  assert.equal(norm('周五下午').date, '2026-12-18');
  assert.equal(norm('周一开例会').date, '2026-12-14');
  assert.equal(norm('周日复盘').date, '2026-12-13');
});

test('循环词 → recurrence（不落单日）', () => {
  assert.deepEqual([norm('每天运动').precision, norm('每天运动').recurrence, norm('每天运动').nextDate], ['recurrence', 'daily', '2026-12-14']);
  assert.deepEqual([norm('每周五复盘').recurrence, norm('每周五复盘').nextDate], ['weekly', '2026-12-18']);
  assert.equal(norm('每两周').recurrence, 'biweekly');
  assert.equal(norm('每月底').recurrence, 'monthly');
});

test('N天/周/月后 → 精确换算', () => {
  assert.equal(norm('三天后开始').date, '2026-12-16');
  assert.equal(norm('两周后').date, '2026-12-27');
});

test('模糊表达 → unconfirmed（对齐 xagent：不支持就拒绝，不猜）', () => {
  for (const t of ['下周三开会', '上周五说过', '月底前完成', '下个月', '过几天', '这周末', '年底']) {
    assert.equal(norm(t).status, 'unconfirmed', t);
  }
});

test('无时间表达 → none', () => {
  assert.equal(norm('我喜欢喝美式').status, 'none');
});

test('装配：unconfirmed 降级 inferred + timeUnconfirmed；确定日期原样带 timeContext', () => {
  const unsure = attachTimeContext({ text: '下周五出差', certainty: 'stated' }, { anchorAt: ANCHOR, timezone: TZ });
  assert.equal(unsure.timeUnconfirmed, true);
  assert.equal(unsure.certainty, 'inferred');
  assert.equal(unsure.timeContext.status, 'unconfirmed');
  const sure = attachTimeContext({ text: '明天出差', certainty: 'stated' }, { anchorAt: ANCHOR, timezone: TZ });
  assert.equal(sure.certainty, 'stated');
  assert.equal(sure.timeContext.date, '2026-12-14');
});

test('注入标记：确定日期/循环/待定 三种渲染', () => {
  assert.equal(timeMarkOf({ status: 'resolved', precision: 'date', date: '2026-12-14' }), '（2026-12-14）');
  assert.equal(timeMarkOf({ status: 'resolved', precision: 'recurrence', recurrence: 'weekly', nextDate: '2026-12-18' }), '（每周，最近 2026-12-18）');
  assert.equal(timeMarkOf({ status: 'unconfirmed' }), '（时间待定）');
  assert.equal(timeMarkOf(null), '');
});

test('抽取模板装配：明天 → 确定日期；下周五 → timeUnconfirmed + inferred', () => {
  const sure = extractTemplateFacts('提醒我明天上午开会', { now: ANCHOR })[0];
  assert.equal(sure.timeContext.date, '2026-12-14');
  assert.equal(sure.timeUnconfirmed, undefined);
  const unsure = extractTemplateFacts('提醒我下周五开会', { now: ANCHOR })[0];
  assert.equal(unsure.timeUnconfirmed, true);
  assert.equal(unsure.certainty, 'inferred');
});

test('落库持久：save 带 timeContext，更正（正文不变）时 carry 保留', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-tctx-'));
  const store = createMemoryStore({ filePath: path.join(dir, 'memory.json'), now: () => ANCHOR, fts: false });
  const saved = store.save('u', { text: '明天上午10点复盘', scope: 'global', timeContext: norm('明天上午10点复盘') });
  assert.equal(saved.ok, true);
  assert.equal(saved.fact.timeContext.date, '2026-12-14');
  const fixed = store.save('u', { factId: saved.fact.factId, version: saved.fact.version, text: '明天上午10点复盘', scope: 'global', source: '对话 · 更正' });
  assert.equal(fixed.ok, true);
  assert.equal(fixed.fact.timeContext.date, '2026-12-14');
  const listed = store.list({ actor: 'u', scope: 'global' }).items.find((f) => f.factId === saved.fact.factId);
  assert.equal(listed.timeContext.precision, 'datetime');
});

test('工具函数：addDays / nextWeekdayOf / 非法时区回落', () => {
  assert.equal(addDays('2026-12-13', 2), '2026-12-15');
  assert.equal(nextWeekdayOf('2026-12-13', 5), '2026-12-18');
  assert.equal(timezoneOf({ TOMORROW_BUSINESS_TZ: 'Not/AZone' }), 'Asia/Shanghai');
});
