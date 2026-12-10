// tck-batches-route.test.mjs —— GET /api/tomorrow/tck/batches（cc 2026-12-10 C2 往期简报接口）。
// 覆盖：开关关=404 零读、未登录 401、200 契约（字段/排序/分页/current/headers）、limit 与 cursor 校验、存储失败 503。
// 直调 route handler（Node registerHooks 映射 next/server 与 @/ 别名）+ 隔离数据目录（mkdtemp，不碰主仓 data）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tck-batches-route-'));
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_SESSION_SECRET = 'tck-batches-route-secret';
process.env.TOMORROW_DEMO_SESSION = '1';
process.env.TOMORROW_AUTHN_ENABLED = '0';
process.env.TCK_CARD = '0';
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(process.env.STORE_DATA_DIR, { recursive: true });

if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      if (specifier.startsWith('@/')) {
        const base = path.join(ROOT, specifier.slice(2));
        for (const cand of [base + '.js', path.join(base, 'index.js')]) if (fs.existsSync(cand)) return { url: pathToFileURL(cand).href, shortCircuit: true };
        return { url: pathToFileURL(base).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

const auth = await import(pathToFileURL(path.join(ROOT, 'server', 'p5', 'auth.js')).href);
const { createTckBundleStore } = await import(pathToFileURL(path.join(ROOT, 'server', 'tck', 'store', 'index.mjs')).href);
const { businessDayKey } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'businessDay.js')).href);
const batchesRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'tck', 'batches', 'route.js')).href);

const ACTOR = 'demo-operator';
const TOKEN = auth.issueSession(ACTOR);
const H = (seed) => seed.padEnd(64, 'C').slice(0, 64);
// 业务日固定 Asia/Shanghai（默认，不受机器时区影响）：用「上海时间 → UTC 时刻」造时刻，跨机器可复现
delete process.env.TOMORROW_BUSINESS_TZ;
const sh = (y, m, d, hh, mm) => Date.UTC(y, m - 1, d, hh - 8, mm, 0, 0);
const mk = (url, { token = TOKEN } = {}) => new Request('http://local' + url, { method: 'GET', headers: token ? { 'x-p5-session': token } : {} });
const json = async (res) => ({ status: res.status, headers: res.headers, body: await res.json().catch(() => null) });
const STORE_DIR = path.join(process.env.STORE_DATA_DIR, 'tck');
const on = { tckEnabled: () => true };

// 造三期：12-30 早、12-30 晚、跨月 01-01 早（业务日 = Asia/Shanghai，与路由默认存储同口径）
function seedThree() {
  let t = sh(2026, 12, 30, 8, 0);
  const store = createTckBundleStore({ dir: STORE_DIR, dailyLimit: 100, now: () => t, dayKey: (ms) => businessDayKey(ms) });
  const save = (atMs, slot, batchId, cards) => {
    t = atMs;
    for (const [hash, title] of cards) {
      const r = store.save({ hash, zip: Buffer.from('zip:' + title), ownerId: ACTOR, title, batchId, meta: { slot, why: 'why-' + title } });
      assert.equal(r.ok, true);
      t += 1000;
    }
  };
  save(sh(2026, 12, 30, 9, 5), 'morning', 'route-a1', [[H('ra1'), '早一'], [H('ra2'), '早二']]);
  save(sh(2026, 12, 30, 20, 10), 'evening', 'route-a2', [[H('ra3'), '晚一']]);
  save(sh(2027, 1, 1, 9, 5), 'morning', 'route-c1', [[H('rc1'), '跨月一']]);
  t = sh(2027, 1, 1, 12, 0);
  return store;
}
const seeded = seedThree();
const withStore = (store = () => seeded) => ({ ...on, store });
test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });

test('开关关 = 404 tck.disabled，且零读（不碰会话/存储）', async () => {
  const touched = () => { throw new Error('switch-off 不得触碰'); };
  const res = await batchesRoute.tckBatches(mk('/api/tomorrow/tck/batches'), { tckEnabled: () => false, readForOwner: touched, store: touched });
  const { status, body } = await json(res);
  assert.equal(status, 404);
  assert.equal(body.code, 'tck.disabled');
  assert.equal(res.headers.get('cache-control'), 'private, no-store');
});

test('未带会话 → 401（默认 readForOwner 真会话校验）', async () => {
  const res = await batchesRoute.tckBatches(mk('/api/tomorrow/tck/batches', { token: null }), withStore());
  assert.equal((await json(res)).status, 401);
});

test('200 契约：object/limit/total/hasMore/nextCursor + 分批字段与排序（最新在前）', async () => {
  const res = await batchesRoute.tckBatches(mk('/api/tomorrow/tck/batches'), { ...on, store: () => seeded });
  const { status, headers, body } = await json(res);
  assert.equal(status, 200);
  assert.equal(headers.get('cache-control'), 'private, no-store');
  assert.equal(body.object, 'tckBatches');
  assert.equal(body.limit, 7, '缺省 7 批');
  assert.equal(body.total, 3);
  assert.equal(body.hasMore, false);
  assert.equal(body.nextCursor, null);
  assert.deepEqual(body.items.map((x) => [x.dayKey, x.slot, x.batchId]), [
    ['2027-01-01', 'morning', 'route-c1'], ['2026-12-30', 'evening', 'route-a2'], ['2026-12-30', 'morning', 'route-a1'],
  ]);
  assert.deepEqual(body.items.map((x) => x.count), [1, 1, 2]);
  assert.equal(body.items[0].current, true, '今天页展示的那批');
  assert.deepEqual(Object.keys(body.items[2].cards[0]).sort(), ['cardId', 'createdAt', 'hash', 'hidden', 'kind', 'title', 'why']);
  assert.deepEqual(body.items[2].cards.map((c) => c.title), ['早一', '早二'], 'cards 按生成顺序');
});

test('分页：limit=1 逐页取完；cursor 原样透传；非法 cursor/limit → 400', async () => {
  const p1 = await json(await batchesRoute.tckBatches(mk('/api/tomorrow/tck/batches?limit=1'), withStore()));
  assert.equal(p1.status, 200);
  assert.equal(p1.body.items.length, 1);
  assert.equal(p1.body.limit, 1);
  assert.equal(p1.body.hasMore, true);
  assert.equal(typeof p1.body.nextCursor, 'string');
  const seen = p1.body.items.map((x) => x.batchId);
  let cursor = p1.body.nextCursor;
  for (let i = 0; i < 5 && cursor; i++) {
    const page = await json(await batchesRoute.tckBatches(mk('/api/tomorrow/tck/batches?limit=1&cursor=' + encodeURIComponent(cursor)), withStore()));
    assert.equal(page.status, 200);
    seen.push(...page.body.items.map((x) => x.batchId));
    cursor = page.body.nextCursor;
    if (!page.body.hasMore) assert.equal(cursor, null);
  }
  assert.deepEqual(seen, ['route-c1', 'route-a2', 'route-a1'], '三页取完、不重不漏');

  const badLimit = await json(await batchesRoute.tckBatches(mk('/api/tomorrow/tck/batches?limit=0'), withStore()));
  assert.equal(badLimit.status, 400);
  assert.equal(badLimit.body.code, 'tck.invalid_limit');
  const nanLimit = await json(await batchesRoute.tckBatches(mk('/api/tomorrow/tck/batches?limit=abc'), withStore()));
  assert.equal(nanLimit.status, 400);
  assert.equal(nanLimit.body.code, 'tck.invalid_limit');
  const bigLimit = await json(await batchesRoute.tckBatches(mk('/api/tomorrow/tck/batches?limit=100'), withStore()));
  assert.equal(bigLimit.status, 200);
  assert.equal(bigLimit.body.limit, 50, '超上限按 50');
  const badCursor = await json(await batchesRoute.tckBatches(mk('/api/tomorrow/tck/batches?cursor=garbage'), withStore()));
  assert.equal(badCursor.status, 400);
  assert.equal(badCursor.body.code, 'tck.invalid_cursor');
  const emptyParam = await json(await batchesRoute.tckBatches(mk('/api/tomorrow/tck/batches?limit=&cursor='), withStore()));
  assert.equal(emptyParam.status, 200, '空参数 = 缺省（不当成非法）');
  assert.equal(emptyParam.body.items.length, 3);
});

test('无往期数据 → 200 空列表（不是 404）；存储读失败 → 503', async () => {
  const empty = createTckBundleStore({ dir: path.join(dir, 'empty-store') });
  const r1 = await json(await batchesRoute.tckBatches(mk('/api/tomorrow/tck/batches'), { ...on, store: () => empty }));
  assert.equal(r1.status, 200);
  assert.deepEqual(r1.body.items, []);
  assert.equal(r1.body.total, 0);
  assert.equal(r1.body.hasMore, false);
  assert.equal(r1.body.nextCursor, null);
  const broken = { batches: () => { throw new Error('boom'); } };
  const r2 = await json(await batchesRoute.tckBatches(mk('/api/tomorrow/tck/batches'), { ...on, store: () => broken }));
  assert.equal(r2.status, 503);
  assert.equal(r2.body.code, 'tck.store_error');
});
