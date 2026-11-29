// routes-rate.test.mjs —— B1 路由级测试：写端点限流 429（RATE_LIMIT_MAX=3，独立进程，不干扰其他测试文件的桶）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rtrate-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.TOMORROW_SCENE_PATH = path.join(dir, 'scene-state.json');
process.env.P5_SESSION_SECRET = 'route-test-secret';
process.env.TOMORROW_DEMO_SESSION = '1';
process.env.SCHEDULER_ENABLED = '0';
process.env.RATE_LIMIT_MAX = '3'; // ownerRead 导入时读取；本文件独立进程，桶隔离
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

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
const TOKEN = auth.issueSession('demo-operator');
const sceneRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'scene', 'route.js')).href);

const mk = (method, url, { body, token = TOKEN } = {}) => new Request('http://local' + url, {
  method,
  headers: { ...(token ? { 'x-p5-session': token } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const call = async (res) => ({ status: res.status, headers: res.headers, body: await res.json().catch(() => null) });

test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });

test('scene 写端点：前 3 次放行（200/400 各自语义），第 4 次 429 rate.limited', async () => {
  const results = [];
  // 1) 合法写 200
  const w1 = await call(await sceneRoute.POST(mk('POST', '/api/tomorrow/scene', { body: { scene: 'work' }, token: TOKEN })));
  results.push(w1.status);
  assert.equal(w1.status, 200);
  // 2) 非法值 400（仍记次）
  const w2 = await call(await sceneRoute.POST(mk('POST', '/api/tomorrow/scene', { body: { scene: 'party' }, token: TOKEN })));
  results.push(w2.status);
  assert.equal(w2.status, 400);
  assert.equal(w2.body.code, 'demo.invalid_input');
  // 3) 合法写 200（第 3 次）
  const w3 = await call(await sceneRoute.POST(mk('POST', '/api/tomorrow/scene', { body: { scene: 'home' }, token: TOKEN })));
  results.push(w3.status);
  assert.equal(w3.status, 200);
  // 4) 第 4 次 → 429
  const w4 = await call(await sceneRoute.POST(mk('POST', '/api/tomorrow/scene', { body: { scene: 'work' }, token: TOKEN })));
  results.push(w4.status);
  assert.equal(w4.status, 429);
  assert.deepEqual(results, [200, 400, 200, 429]);
});

test('429 信封：code=rate.limited + retryAfterMs + Retry-After 头', async () => {
  const r = await call(await sceneRoute.POST(mk('POST', '/api/tomorrow/scene', { body: { scene: 'work' }, token: TOKEN })));
  assert.equal(r.status, 429);
  assert.equal(r.body.object, 'error');
  assert.equal(r.body.code, 'rate.limited');
  assert.equal(typeof r.body.message, 'string');
  assert.ok(r.body.retryAfterMs > 0);
  assert.ok(Number(r.headers.get('Retry-After')) >= 1, 'Retry-After 头存在');
});

test('GET 不受限流影响（readForOwner 只对写方法记次）', async () => {
  for (let i = 0; i < 6; i++) {
    const r = await call(await sceneRoute.GET(mk('GET', '/api/tomorrow/scene', { token: TOKEN })));
    assert.equal(r.status, 200, '第 ' + (i + 1) + ' 次 GET 不应被限流');
  }
});
