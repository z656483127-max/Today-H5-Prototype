// M09 通知频控：推送间隔下限 intervalThrottle（4次/6h 舒适上限的最小实现，缺省 90 分钟一条）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { intervalThrottle } from './pushGuardian.js';

const MIN = 60 * 1000;

test('M09 intervalThrottle：无上次推送记录 → 放行', () => {
  const r1 = intervalThrottle({ lastPushAt: null, now: Date.now() });
  assert.equal(r1.blocked, false);
  assert.equal(r1.waitMs, 0);
  const r2 = intervalThrottle({ now: Date.now() });
  assert.equal(r2.blocked, false, '缺省 lastPushAt 同样放行');
});

test('M09 intervalThrottle：间隔内 → blocked + waitMs=剩余', () => {
  const now = Date.now();
  const r = intervalThrottle({ lastPushAt: new Date(now - 30 * MIN).toISOString(), now });
  assert.equal(r.blocked, true);
  assert.equal(r.waitMs, 60 * MIN, '缺省 90 分钟间隔，已过 30 分钟 → 剩 60 分钟');
});

test('M09 intervalThrottle：间隔外 → 放行；自定义 minIntervalMs 生效', () => {
  const now = Date.now();
  const r = intervalThrottle({ lastPushAt: new Date(now - 91 * MIN).toISOString(), now });
  assert.equal(r.blocked, false);
  assert.equal(r.waitMs, 0);
  const r2 = intervalThrottle({ lastPushAt: now - 5 * 1000, now, minIntervalMs: 10 * 1000 });
  assert.equal(r2.blocked, true);
  assert.equal(r2.waitMs, 5 * 1000, '10 秒间隔，已过 5 秒 → 剩 5 秒');
});

test('M09 intervalThrottle：非法 lastPushAt 不误拦（fail-open）', () => {
  const r = intervalThrottle({ lastPushAt: 'not-a-date', now: Date.now() });
  assert.equal(r.blocked, false);
});
