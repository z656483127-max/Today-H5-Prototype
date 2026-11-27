// H10 认证限流单测：滑动窗口、max 边界、retryAfterMs、consume 幂等、清理与 reset。
// 隔离：限流器为纯内存实现无 IO；仍按共享规范在 import 前预置 store 环境变量（防御性）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ratelimit-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

const { createRateLimiter } = await import('./rateLimit.js');

test.after(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

// 可注入时钟：now() 读当前值，advance/set 推进时间。
function clock(init = 0) {
  let t = init;
  const now = () => t;
  now.advance = (ms) => { t += ms; };
  now.set = (v) => { t = v; };
  return now;
}

test('check 只读：不记次、可重复调用且结果稳定', () => {
  const c = clock();
  const rl = createRateLimiter({ windowMs: 60000, max: 2, now: c });
  rl.checkAndConsume('u');
  const a = rl.check('u');
  const b = rl.check('u');
  assert.equal(a.ok, true);
  assert.equal(a.count, 1, 'check 不新增计数');
  assert.deepEqual(a, b, '重复 check 结果一致');
});

test('max 边界：第 max-1 次 ok，第 max 次拒绝且 count 封顶', () => {
  const c = clock();
  const rl = createRateLimiter({ windowMs: 60000, max: 2, now: c });
  assert.equal(rl.checkAndConsume('u').ok, true);
  c.advance(1000);
  assert.equal(rl.checkAndConsume('u').ok, true, '第 max 次（count=2）仍在窗内允许');
  c.advance(1000);
  const denied = rl.checkAndConsume('u');
  assert.equal(denied.ok, false, '第 max+1 次拒绝');
  assert.equal(denied.count, 2, 'count 封顶为 max，拒绝不记次');
  assert.ok(denied.retryAfterMs > 0);
});

test('retryAfterMs = 最早在窗时间戳 + windowMs - now', () => {
  const c = clock(5000);
  const rl = createRateLimiter({ windowMs: 60000, max: 1, now: c });
  assert.equal(rl.checkAndConsume('u').ok, true);
  c.advance(5000); // now = 10000，最早时间戳 5000
  const d = rl.check('u');
  assert.equal(d.ok, false);
  assert.equal(d.retryAfterMs, 5000 + 60000 - 10000, '55000');
});

test('窗口滑动与过期清理：最老记录滑出后配额恢复', () => {
  const c = clock();
  const rl = createRateLimiter({ windowMs: 60000, max: 2, now: c });
  rl.checkAndConsume('u');            // t=0
  c.advance(30000);
  rl.checkAndConsume('u');            // t=30000，count=2
  c.advance(30000);                   // t=60000：t=0 恰好到期
  const at = rl.check('u');
  assert.equal(at.count, 1, 't=0 滑出窗口，仅剩 t=30000');
  assert.equal(at.ok, true);
  assert.equal(rl.checkAndConsume('u').ok, true, '恢复后可再次消费');
});

test('窗口边界为半开区间：恰好 windowMs 前的记录视为过期', () => {
  const c = clock();
  const rl = createRateLimiter({ windowMs: 60000, max: 1, now: c });
  rl.checkAndConsume('u'); // t=0
  c.advance(59999);
  assert.equal(rl.check('u').ok, false, 't=59999 仍在窗内');
  c.advance(1); // t=60000
  const at = rl.check('u');
  assert.equal(at.ok, true);
  assert.equal(at.count, 0, 't=0 在 t=60000 时过期');
});

test('consume 幂等语义：拒绝期间的调用不记次、不延长占用', () => {
  const c = clock(1000);
  const rl = createRateLimiter({ windowMs: 60000, max: 2, now: c });
  rl.checkAndConsume('u'); // t=1000
  c.advance(49000);
  rl.checkAndConsume('u'); // t=50000，count=2
  c.advance(1000);
  const d1 = rl.checkAndConsume('u'); // t=51000 拒绝
  assert.equal(d1.ok, false);
  assert.equal(d1.retryAfterMs, 1000 + 60000 - 51000, '最早时间戳仍是 t=1000');
  c.advance(1000);
  const d2 = rl.checkAndConsume('u'); // t=52000 再次拒绝
  assert.equal(d2.ok, false);
  assert.equal(d2.count, 2, '拒绝调用不记次');
  c.advance(9000); // t=61000：cutoff=1000，t=1000 滑出；若拒绝被记次则 count=3
  const at = rl.check('u');
  assert.equal(at.count, 1, '仅剩 t=50000 一条，证明拒绝期间未写入任何时间戳');
  assert.equal(at.ok, true);
});

test('reset 清空：计数归零、可直接重新消费', () => {
  const c = clock();
  const rl = createRateLimiter({ windowMs: 60000, max: 1, now: c });
  rl.checkAndConsume('u');
  assert.equal(rl.check('u').ok, false);
  rl.reset('u');
  assert.deepEqual(rl.check('u'), { ok: true, count: 0, retryAfterMs: 0 });
  assert.equal(rl.checkAndConsume('u').ok, true);
});

test('多 key 独立计数', () => {
  const c = clock();
  const rl = createRateLimiter({ windowMs: 60000, max: 1, now: c });
  assert.equal(rl.checkAndConsume('a').ok, true);
  assert.equal(rl.check('a').ok, false, 'a 已满');
  assert.equal(rl.checkAndConsume('b').ok, true, 'b 不受 a 影响');
  assert.equal(rl.check('b').count, 1);
});

test('默认参数：windowMs=60000、max=30', () => {
  const c = clock(0);
  const rl = createRateLimiter({ now: c });
  let last;
  for (let i = 0; i < 30; i += 1) last = rl.checkAndConsume('u');
  assert.equal(last.ok, true);
  assert.equal(last.count, 30);
  const denied = rl.checkAndConsume('u');
  assert.equal(denied.ok, false, '第 31 次被默认 max=30 拒绝');
  assert.equal(denied.retryAfterMs, 60000, '默认窗口 60s，最早时间戳 t=0');
});

test('非法配置抛 TypeError：max=0 / windowMs<=0 / now 非函数', () => {
  assert.throws(() => createRateLimiter({ max: 0 }), TypeError);
  assert.throws(() => createRateLimiter({ windowMs: 0 }), TypeError);
  assert.throws(() => createRateLimiter({ windowMs: -100 }), TypeError);
  assert.throws(() => createRateLimiter({ now: 123 }), TypeError);
});
