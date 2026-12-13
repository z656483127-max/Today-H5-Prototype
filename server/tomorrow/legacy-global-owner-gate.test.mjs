// A1 全局遗留接口 owner 门禁（infoflow 审计「归属→存储」A1，agent-163 2026-12-09）。
// 背景：/api/diaries、/api/memories/overview、/api/today-pages/v2/*、/api/feature-flags 只验登录不验 owner，
// 三账号拿同一份全局 fixture（sha256 相同）；表无 owner 列 → 账号模式整路由 404（demo 模式保留兼容契约）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-global-gate-'));
Object.assign(process.env, {
  STORE_DATA_DIR: dir,
  LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  STORE_BACKEND: 'sqlite',
  TOMORROW_AUTHN_ENABLED: '1',
  TOMORROW_AUTHN_DB: path.join(dir, 'authn.sqlite'),
  P5_SESSION_SECRET: 'legacy-global-gate-secret',
  P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
});
// Node 直接跑测试时 Next 的 ESM 入口与 '@/' 别名需要解析钩子（其它路由测试同模式）。
module.registerHooks({
  resolve(s, c, next) {
    if (s === 'next/server') return { url: pathToFileURL(path.join(ROOT, 'node_modules/next/server.js')).href, shortCircuit: true };
    if (s.startsWith('@/')) {
      const base = path.join(ROOT, s.slice(2));
      for (const file of [base, base + '.js', path.join(base, 'index.js')]) {
        if (fs.existsSync(file) && fs.statSync(file).isFile()) return { url: pathToFileURL(file).href, shortCircuit: true };
      }
    }
    return next(s, c);
  },
});

const ownerRead = await import('./ownerRead.js');
const { middleware } = await import('../../middleware.js');

const readJson = async (res) => JSON.parse(await res.text());
const withAuthn = async (value) => { process.env.TOMORROW_AUTHN_ENABLED = value; };

test('路径判定：四类遗留全局接口全部命中，owner 作用域路由不误伤', () => {
  for (const p of ['/api/diaries', '/api/memories/overview', '/api/feature-flags',
    '/api/today-pages/v2/batches', '/api/today-pages/v2/briefs', '/api/today-pages/v2/briefs/preferences']) {
    assert.equal(ownerRead.isLegacyGlobalApiPath(p), true, p);
  }
  for (const p of ['/api/tasks', '/api/tomorrow/tasks', '/api/memories', '/api/diaries-x', '/api/today-pages',
    '/', '/tomorrow.html']) {
    assert.equal(ownerRead.isLegacyGlobalApiPath(p), false, p);
  }
});

test('middleware：账号模式下四类路径一律 404 authn.route_unavailable（先于登录门）', async () => {
  await withAuthn('1');
  const cases = [
    ['/api/diaries', 'diaries'],
    ['/api/memories/overview', 'memories/overview'],
    ['/api/today-pages/v2/batches?limit=5', 'today-pages batches'],
    ['/api/today-pages/v2/briefs/preferences', 'today-pages briefs preferences'],
    ['/api/feature-flags', 'feature-flags'],
  ];
  for (const [p, label] of cases) {
    const res = await middleware(new Request('http://127.0.0.1:3803' + p, { headers: { cookie: 'tomorrow_session=invalid' } }));
    assert.equal(res.status, 404, label);
    assert.equal(res.headers.get('cache-control'), 'private, no-store', label);
    assert.match(res.headers.get('x-request-id') || '', /^[A-Za-z0-9_-]{8,64}$/, label);
    assert.equal((await readJson(res)).code, 'authn.route_unavailable', label);
  }
});

test('路由自守卫：账号模式下六个遗留读路由直接 404（绕过 middleware 也 fail-closed）', async () => {
  await withAuthn('1');
  const { GET: diaries } = await import('../../app/api/diaries/route.js');
  const { GET: memoriesOverview } = await import('../../app/api/memories/overview/route.js');
  const { GET: batches } = await import('../../app/api/today-pages/v2/batches/route.js');
  const { GET: briefs } = await import('../../app/api/today-pages/v2/briefs/route.js');
  const { GET: briefPreferences } = await import('../../app/api/today-pages/v2/briefs/preferences/route.js');
  const { GET: featureFlags } = await import('../../app/api/feature-flags/route.js');
  // B7（2026-12-13 DSH）：遗留 fixture 写路由也要有路由内自守卫（middleware 前缀门禁之外的第二道）。
  const { POST: briefsGenerate } = await import('../../app/api/today-pages/v2/briefs/generate/route.js');
  const { PUT: briefEnabled } = await import('../../app/api/today-pages/v2/briefs/[param]/enabled/route.js');
  const { PUT: briefPreference } = await import('../../app/api/today-pages/v2/briefs/[param]/preference/route.js');
  const { PUT: briefSchedule } = await import('../../app/api/today-pages/v2/briefs/[param]/schedule/route.js');
  const { POST: widgetFeedback } = await import('../../app/api/today-pages/v2/widgets/[widgetId]/feedback/route.js');
  const handlers = [diaries, memoriesOverview, batches, briefs, briefPreferences, featureFlags,
    briefsGenerate, briefEnabled, briefPreference, briefSchedule, widgetFeedback];
  for (const handler of handlers) {
    const res = await handler(new Request('http://127.0.0.1:3803/api/legacy-probe?limit=5'));
    assert.equal(res.status, 404);
    const body = await readJson(res);
    assert.equal(body.object, 'error');
    assert.equal(body.code, 'authn.route_unavailable');
  }
});

test('demo 模式保留兼容契约：同一路由返回 200 且形状不变', async () => {
  await withAuthn('0');
  const { GET: diaries } = await import('../../app/api/diaries/route.js');
  const { GET: featureFlags } = await import('../../app/api/feature-flags/route.js');
  const d = await diaries(new Request('http://127.0.0.1:3803/api/diaries?limit=3'));
  assert.equal(d.status, 200);
  const dj = await readJson(d);
  assert.equal(dj.object, 'list');
  assert.ok(Array.isArray(dj.data));
  const f = await featureFlags();
  assert.equal(f.status, 200);
  const fj = await readJson(f);
  assert.ok(Array.isArray(fj.data.items));
  await withAuthn('1');
});

test('两处路径清单一致（middleware 与 ownerRead 防分叉）且六个路由都带自守卫', async () => {
  await withAuthn('1');
  const middlewareText = fs.readFileSync(path.join(ROOT, 'middleware.js'), 'utf8');
  for (const p of ownerRead.LEGACY_GLOBAL_API_PATHS) assert.ok(middlewareText.includes("'" + p + "'"), p);
  for (const prefix of ownerRead.LEGACY_GLOBAL_API_PREFIXES) assert.ok(middlewareText.includes("'" + prefix + "'"), prefix);
  for (const file of ['app/api/diaries/route.js', 'app/api/memories/overview/route.js', 'app/api/today-pages/v2/batches/route.js',
    'app/api/today-pages/v2/briefs/route.js', 'app/api/today-pages/v2/briefs/preferences/route.js', 'app/api/feature-flags/route.js']) {
    assert.ok(fs.readFileSync(path.join(ROOT, file), 'utf8').includes('legacyGlobalUnavailable'), file);
  }
});

test.after(async () => {
  const { ensureSqlite } = await import('../store/sqlite.js');
  try { ensureSqlite().close(); } catch { /* already closed */ }
});
