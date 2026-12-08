// H10 泳道C：每 actor 每端点限流接线 helper 用例（新增）。
// 边界：helper 不接任何路由；纯内存单进程语义（跨进程一致性 UNKNOWN，与 createRateLimiter 同边界）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ratelimit-ae-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

const {
  actorEndpointKey,
  createActorEndpointLimiter,
  rateLimitRejection,
  createRateLimiter,
} = await import('./rateLimit.js');

test.after(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function clock(init = 0) {
  let t = init;
  const now = () => t;
  now.advance = (ms) => { t += ms; };
  return now;
}

test('actorEndpointKey：actor×端点二维隔离且无分隔符碰撞', () => {
  const k1 = actorEndpointKey('alice', 'POST /api/tomorrow/feedback');
  const k2 = actorEndpointKey('alice', 'POST /api/tomorrow/memory');
  const k3 = actorEndpointKey('bob', 'POST /api/tomorrow/feedback');
  assert.notEqual(k1, k2, '同 actor 不同端点');
  assert.notEqual(k1, k3, '不同 actor 同端点');
  assert.equal(actorEndpointKey('alice', 'POST /api/tomorrow/feedback'), k1, '同输入稳定');
  // 经典分隔符碰撞：("a|b","c") vs ("a","b|c") 必须不同
  assert.notEqual(actorEndpointKey('a|b', 'c'), actorEndpointKey('a', 'b|c'));
  for (const bad of ['', '   ', null, undefined, 123, {}, []]) {
    assert.throws(() => actorEndpointKey(bad, 'E'), TypeError, `非法 actor 应抛 TypeError: ${String(bad)}`);
    assert.throws(() => actorEndpointKey('a', bad), TypeError, `非法 endpoint 应抛 TypeError: ${String(bad)}`);
  }
  assert.throws(() => actorEndpointKey('a'.repeat(513), 'E'), TypeError, '超长 actor 拒绝');
});

test('每 actor 独立：A 用满不拖累 B', () => {
  const c = clock();
  const lim = createActorEndpointLimiter({ windowMs: 60_000, max: 1, now: c });
  assert.equal(lim.consume('alice', 'E').ok, true);
  assert.equal(lim.consume('alice', 'E').ok, false, 'alice 第 2 次拒绝');
  assert.equal(lim.consume('bob', 'E').ok, true, 'bob 不受影响');
  assert.equal(lim.check('alice', 'E').count, 1);
});

test('每端点独立：同一 actor 的 E1 用满不拖累 E2', () => {
  const c = clock();
  const lim = createActorEndpointLimiter({ windowMs: 60_000, max: 2, now: c });
  assert.equal(lim.consume('alice', 'E1').ok, true);
  assert.equal(lim.consume('alice', 'E1').ok, true);
  assert.equal(lim.consume('alice', 'E1').ok, false, 'E1 已满');
  assert.equal(lim.consume('alice', 'E2').ok, true, 'E2 独立计数');
  assert.equal(lim.check('alice', 'E2').count, 1);
});

test('endpointMax 覆盖：指定端点用更严的 max，其余用默认', () => {
  const c = clock();
  const lim = createActorEndpointLimiter({
    windowMs: 60_000,
    max: 3,
    now: c,
    endpointMax: { 'POST /api/p5/loop/decide': 1 },
  });
  assert.equal(lim.maxOf('POST /api/p5/loop/decide'), 1);
  assert.equal(lim.maxOf('POST /api/tomorrow/feedback'), 3, '未覆盖端点用默认 max');
  assert.equal(lim.consume('alice', 'POST /api/p5/loop/decide').ok, true);
  assert.equal(lim.consume('alice', 'POST /api/p5/loop/decide').ok, false, '覆盖端点第 2 次拒绝');
  assert.equal(lim.consume('alice', 'POST /api/tomorrow/feedback').ok, true, '默认端点不受覆盖影响');
});

test('check 只读不记次；reset 只清目标 actor×端点', () => {
  const c = clock();
  const lim = createActorEndpointLimiter({ windowMs: 60_000, max: 1, now: c });
  assert.equal(lim.check('alice', 'E1').count, 0, '未消费时 count=0');
  lim.check('alice', 'E1');
  assert.equal(lim.check('alice', 'E1').count, 0, 'check 不记次');
  assert.equal(lim.consume('alice', 'E1').ok, true);
  assert.equal(lim.consume('alice', 'E1').ok, false);
  lim.reset('alice', 'E2');
  assert.equal(lim.consume('alice', 'E1').ok, false, 'reset 其他端点不影响 E1');
  lim.reset('alice', 'E1');
  assert.equal(lim.consume('alice', 'E1').ok, true, 'reset 后恢复');
});

test('独立实例互不共享状态（不引入全局单例）', () => {
  const c = clock();
  const a = createActorEndpointLimiter({ windowMs: 60_000, max: 1, now: c });
  const b = createActorEndpointLimiter({ windowMs: 60_000, max: 1, now: c });
  assert.equal(a.consume('alice', 'E').ok, true);
  assert.equal(a.consume('alice', 'E').ok, false);
  assert.equal(b.consume('alice', 'E').ok, true, '第二个实例独立');
});

test('滑动窗口：过期后配额恢复、retryAfterMs 语义沿用现有实现', () => {
  const c = clock();
  const lim = createActorEndpointLimiter({ windowMs: 60_000, max: 1, now: c });
  assert.equal(lim.consume('alice', 'E').ok, true);
  c.advance(30_000);
  const denied = lim.consume('alice', 'E');
  assert.equal(denied.ok, false);
  assert.equal(denied.retryAfterMs, 30_000, '最早时间戳 0 + 60000 - 30000');
  c.advance(30_000); // t=60000：半开区间，t=0 滑出
  assert.equal(lim.consume('alice', 'E').ok, true);
});

test('rateLimitRejection：允许返回 null；拒绝返回 429 + Retry-After 秒（向上取整、最小 1）', () => {
  assert.equal(rateLimitRejection(null), null);
  assert.equal(rateLimitRejection({ ok: true, count: 1, retryAfterMs: 0 }), null);

  const r = rateLimitRejection({ ok: false, count: 30, retryAfterMs: 1500 });
  assert.equal(r.status, 429);
  assert.deepEqual(r.headers, { 'Retry-After': '2' }, '1500ms 向上取整为 2s');
  assert.equal(r.body.object, 'error');
  assert.equal(r.body.code, 'rate.limited');
  assert.equal(r.body.retryAfterMs, 1500);
  assert.equal(r.body.retryAfterSeconds, 2);

  const min = rateLimitRejection({ ok: false, count: 30, retryAfterMs: 0 });
  assert.equal(min.headers['Retry-After'], '1', 'Retry-After 最小 1s');
  const bad = rateLimitRejection({ ok: false, count: 1, retryAfterMs: NaN });
  assert.equal(bad.headers['Retry-After'], '1');
  assert.equal(bad.body.retryAfterMs, 0);
});

test('非法配置抛 TypeError：endpointMax 形态/取值、窗口与 max、now', () => {
  assert.throws(() => createActorEndpointLimiter({ endpointMax: null }), TypeError, 'null 不是对象参数');
  assert.throws(() => createActorEndpointLimiter({ endpointMax: [] }), TypeError);
  assert.throws(() => createActorEndpointLimiter({ endpointMax: { E: 0 } }), TypeError);
  assert.throws(() => createActorEndpointLimiter({ endpointMax: { E: -1 } }), TypeError);
  assert.throws(() => createActorEndpointLimiter({ endpointMax: { E: 2.5 } }), TypeError);
  assert.throws(() => createActorEndpointLimiter({ endpointMax: { E: '3' } }), TypeError);
  assert.throws(() => createActorEndpointLimiter({ endpointMax: { '': 1 } }), TypeError);
  assert.throws(() => createActorEndpointLimiter({ windowMs: 0 }), TypeError, '沿用 createRateLimiter 校验');
  assert.throws(() => createActorEndpointLimiter({ max: 0 }), TypeError);
  assert.throws(() => createActorEndpointLimiter({ now: 123 }), TypeError);
  assert.throws(() => createActorEndpointLimiter({ endpointMax: 'x' }), TypeError);
});

test('既有 createRateLimiter 纯函数未被改动（默认参数与返回值形状保持）', () => {
  const c = clock();
  const rl = createRateLimiter({ windowMs: 60_000, max: 2, now: c });
  assert.deepEqual(rl.check('k'), { ok: true, count: 0, retryAfterMs: 0 });
  assert.equal(rl.consume, undefined, '老实例不新增方法（保持纯函数最小面）');
  assert.deepEqual(Object.keys(rl).sort(), ['check', 'checkAndConsume', 'reset']);
});
