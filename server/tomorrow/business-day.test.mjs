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

test('提问配额日界与业务日一致：北京 0:30 提问记为北京当天，同一天内不重置，跨北京日才重置', async () => {
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const { createQuotaStore } = await import('./engagementQuota.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-quota-'));
  try {
    let t = BJ_0030;
    const store = createQuotaStore({ filePath: path.join(dir, 'q.json'), now: () => t });
    assert.equal(store.record('a1', '周报怎么写').day, '2026-12-05');
    t = Date.parse('2026-12-05T20:00:00+08:00');
    assert.equal(store.get('a1', '周报怎么写').timesAsked, 1);
    t = Date.parse('2026-12-06T00:10:00+08:00');
    assert.equal(store.get('a1', '周报怎么写').timesAsked, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('给模型的当前时间：业务时区+星期+偏移、分钟精度；北京 0:30 不会被读成 UTC 昨天', async () => {
  const { modelNowText } = await import('./businessDay.js');
  assert.equal(modelNowText(BJ_0030), '2026-12-05 00:30 周六（Asia/Shanghai, UTC+08:00）');
  assert.equal(modelNowText(BJ_0030, 'UTC'), '2026-12-04 16:30 周五（UTC, UTC+00:00）');
  assert.equal(modelNowText(BJ_0030 + 20_000), modelNowText(BJ_0030), '同一分钟内字节稳定（利于前缀缓存）');
  assert.match(modelNowText(NaN), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2} 周./);
  assert.equal(modelNowText(Date.parse('2026-12-04T16:00:00Z'), 'Bad/Zone').includes('Asia/Shanghai'), true, '非法时区回落默认');
});

test('聊天动态段接线：context.js 用 modelNowText，不再给模型 UTC ISO', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('./chat/context.js', import.meta.url), 'utf8');
  assert.match(src, /nowText:\s*modelNowText\(\)/);
  assert.ok(!/nowText:\s*new Date\(\)\.toISOString\(\)/.test(src));
});
