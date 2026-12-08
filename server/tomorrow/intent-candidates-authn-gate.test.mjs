// 审核 N-2/I-2（2026-12-07）：账号模式（TOMORROW_AUTHN_ENABLED=1）下
// /api/tomorrow/intent（输入框分流：进任务草稿还是进聊天）与
// /api/tomorrow/candidates（候选队列回执读取）必须通过 middleware 的可用性门禁，
// 无会话先回 401 authn.unauthorized，不能再被门禁 404 authn.route_unavailable 挡死。
// 旧接线：SCOPED_APIS 未登记 'intent' / 'candidates' → 生产实测
//   POST /api/tomorrow/intent、GET /api/tomorrow/candidates 均 404（前端 composer 分流
//   只能回落本地 wantsPlan 兜底，候选回执永远读不到）。
// 与 nightly-authn-gate.test.mjs 同根因同范式：只调用中间件，不起 Next 进程、不读写仓库 data/。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SESSION_CHECK_BASE = 'http://127.0.0.1:9'; // 无服务端口：回查失败 → 未登录分支（确定性，不依赖外网）

if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') {
        return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      }
      if (specifier.startsWith('@/')) {
        const base = path.join(ROOT, specifier.slice(2));
        for (const cand of [base + '.js', path.join(base, 'index.js')]) {
          if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
            return { url: pathToFileURL(cand).href, shortCircuit: true };
          }
        }
      }
      return nextResolve(specifier, context);
    },
  });
}

const { middleware } = await import(pathToFileURL(path.join(ROOT, 'middleware.js')).href);
const { NextRequest } = await import('next/server');

const call = (method, pathname, headers = {}) => middleware(new NextRequest('http://localhost' + pathname, { method, headers }));
const scopedSource = () => {
  const source = fs.readFileSync(path.join(ROOT, 'middleware.js'), 'utf8');
  const scoped = /const SCOPED_APIS = new Set\(\[([\s\S]*?)\]\);/.exec(source);
  assert.ok(scoped, 'SCOPED_APIS 声明存在');
  return scoped[1];
};

// 请求体不影响门禁判定（middleware 只看 method/path），但 intent 是 POST 路由，按真实方法测。
const ROUTES = [
  ['POST', '/api/tomorrow/intent'],
  ['GET', '/api/tomorrow/candidates'],
];

test('① 静态冻结守卫：SCOPED_APIS 登记 intent 与 candidates（缺登记 = 账号模式 404 门禁）', () => {
  const scoped = scopedSource();
  assert.match(scoped, /'intent'/, "SCOPED_APIS 必须含 'intent'（输入框分流端点可用性）");
  assert.match(scoped, /'candidates'/, "SCOPED_APIS 必须含 'candidates'（候选回执端点可用性）");
  // 防止把登记误写进注释：去掉注释后仍须命中两个独立字符串项
  const withoutComments = scoped.replace(/\/\/[^\n]*/g, '');
  assert.match(withoutComments, /'intent'/);
  assert.match(withoutComments, /'candidates'/);
});

test('② 账号模式：intent / candidates 过可用性门禁（无会话 401，不再 404 route_unavailable）', async (t) => {
  t.mock.method(console, 'log', () => {});
  const originalAuthn = process.env.TOMORROW_AUTHN_ENABLED;
  const originalBase = process.env.TOMORROW_AUTHN_SESSION_CHECK_BASE;
  try {
    process.env.TOMORROW_AUTHN_ENABLED = '1';
    process.env.TOMORROW_AUTHN_SESSION_CHECK_BASE = SESSION_CHECK_BASE;

    for (const [method, pathname] of ROUTES) {
      const res = await call(method, pathname);
      assert.notEqual(res.status, 404, method + ' ' + pathname + ' 不得再回 404（可用性门禁）');
      assert.equal(res.status, 401, method + ' ' + pathname + ' 无会话应回 401');
      const body = await res.clone().json();
      assert.equal(body.code, 'authn.unauthorized');
      assert.equal(res.headers.get('cache-control'), 'private, no-store');
    }

    // 已登记前缀下的子路径同样先过门禁（401）；未登记前端路由仍 404。
    assert.equal((await call('GET', '/api/tomorrow/candidates/abc')).status, 401, 'candidates 子路径不得 404');
    const unscoped = await call('GET', '/api/tomorrow/audit-unscoped-probe');
    assert.equal(unscoped.status, 404, '对照：未登记路由仍被门禁 404');
    assert.equal((await unscoped.json()).code, 'authn.route_unavailable');

    // 对照：guardian 内部调度端点仍先验 token（403），登记不放松身份校验。
    const internal = await call('POST', '/api/tomorrow/nightly/run');
    assert.equal(internal.status, 403);
    assert.equal((await internal.json()).code, 'guardian.forbidden');
  } finally {
    if (originalAuthn === undefined) delete process.env.TOMORROW_AUTHN_ENABLED;
    else process.env.TOMORROW_AUTHN_ENABLED = originalAuthn;
    if (originalBase === undefined) delete process.env.TOMORROW_AUTHN_SESSION_CHECK_BASE;
    else process.env.TOMORROW_AUTHN_SESSION_CHECK_BASE = originalBase;
  }
});

test('③ 候选管线开关不影响登记语义：TOMORROW_CANDIDATE_PIPELINE_ENABLED 关/开都不得 404 route_unavailable', async (t) => {
  t.mock.method(console, 'log', () => {});
  const originals = {
    TOMORROW_AUTHN_ENABLED: process.env.TOMORROW_AUTHN_ENABLED,
    TOMORROW_AUTHN_SESSION_CHECK_BASE: process.env.TOMORROW_AUTHN_SESSION_CHECK_BASE,
    TOMORROW_CANDIDATE_PIPELINE_ENABLED: process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED,
  };
  const restore = () => {
    for (const [key, value] of Object.entries(originals)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  t.after(restore);
  try {
    process.env.TOMORROW_AUTHN_ENABLED = '1';
    process.env.TOMORROW_AUTHN_SESSION_CHECK_BASE = SESSION_CHECK_BASE;
    for (const flag of [undefined, '0', '1']) {
      if (flag === undefined) delete process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED;
      else process.env.TOMORROW_CANDIDATE_PIPELINE_ENABLED = flag;
      for (const [method, pathname] of ROUTES) {
        const res = await call(method, pathname);
        const body = await res.clone().json();
        assert.notEqual(res.status, 404, '管线开关=' + flag + ' 时 ' + method + ' ' + pathname + ' 不得回 404');
        assert.notEqual(body.code, 'authn.route_unavailable');
        assert.equal(res.status, 401);
      }
    }
  } finally {
    restore();
  }
});
