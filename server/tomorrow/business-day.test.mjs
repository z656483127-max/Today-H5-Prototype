// business-day.test.mjs —— 业务日口径：北京时间 0–8 点不再算「昨天」；配额日界与采集日界同口径。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { businessDayKey, businessTimeZone } from './businessDay.js';

// 2026-12-05 00:30 北京时间 = 2026-12-04 16:30 UTC
const BJ_0030 = Date.parse('2026-12-04T16:30:00Z');

test('北京时间 0–8 点按北京日期取日（UTC 取日会得到昨天）', () => {
  assert.equal(businessDayKey(BJ_0030), '2026-12-05');
  assert.equal(new Date(BJ_0030).toISOString().slice(0, 10), '2026-12-04', '对照：旧口径确为昨天');
  assert.equal(businessDayKey(Date.parse('2026-12-05T07:59:00+08:00')), '2026-12-05');
  assert.equal(businessDayKey(Date.parse('2026-12-04T23:59:59+08:00')), '2026-12-04');
});

test('时区可覆盖；非法时区/非法毫秒回落，不产出 NaN', () => {
  assert.equal(businessTimeZone({}), 'Asia/Shanghai');
  assert.equal(businessTimeZone({ TOMORROW_BUSINESS_TZ: 'UTC' }), 'UTC');
  assert.equal(businessDayKey(BJ_0030, 'UTC'), '2026-12-04');
  assert.equal(businessDayKey(BJ_0030, 'Not/AZone'), '2026-12-05', '非法时区回落默认');
  assert.match(businessDayKey(NaN), /^\d{4}-\d{2}-\d{2}$/);
  assert.match(businessDayKey(undefined), /^\d{4}-\d{2}-\d{2}$/);
});
