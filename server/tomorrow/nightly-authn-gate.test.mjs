// 审核 N-1/I-1（2026-12-07）：账号模式（TOMORROW_AUTHN_ENABLED=1）下
// /api/tomorrow/nightly/latest 的 GET（记忆页凌晨反思摘要）与 POST（对"我猜的"点对/不对）
// 必须通过 middleware 的可用性门禁 → 无会话回 401 authn.unauthorized。
// 旧接线：SCOPED_APIS 未登记 'nightly' → 404 authn.route_unavailable，记忆页这两个动作必死。
// 本文件只调用中间件（不启动 Next 进程、不读写仓库 data/），会话回查固定到无服务端口。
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

const call = (method, pathname) => middleware(new NextRequest('http://localhost' + pathname, { method }));

test('账号模式：nightly 路由通过可用性门禁（GET/POST 401 未登录，不再 404 route_unavailable）', async (t) => {
  t.mock.method(console, 'log', () => {});
  const originalAuthn = process.env.TOMORROW_AUTHN_ENABLED;
  const originalBase = process.env.TOMORROW_AUTHN_SESSION_CHECK_BASE;
  try {
    process.env.TOMORROW_AUTHN_ENABLED = '1';
    process.env.TOMORROW_AUTHN_SESSION_CHECK_BASE = SESSION_CHECK_BASE;

    // 静态冻结守卫：登记在 SCOPED_APIS 才是"可用路由"，缺登记即成 404 门禁（trace-query 测试同范式）。
    const source = fs.readFileSync(path.join(ROOT, 'middleware.js'), 'utf8');
    const scoped = /const SCOPED_APIS = new Set\(\[([\s\S]*?)\]\);/.exec(source);
    assert.ok(scoped, 'SCOPED_APIS 声明存在');
    assert.match(scoped[1], /'nightly'/, "SCOPED_APIS 必须含 'nightly'（凌晨反思可见 + 对/不对写入的可用性门禁）");

    // 旧行为是 404 authn.route_unavailable；修复后应先过门禁、再因无会话回 401。
    for (const method of ['GET', 'POST']) {
      const res = await call(method, '/api/tomorrow/nightly/latest');
      assert.notEqual(res.status, 404, method + ' /nightly/latest 不得再回 404（可用性门禁）');
      assert.equal(res.status, 401, method + ' /nightly/latest 无会话应回 401');
      assert.equal((await res.json()).code, 'authn.unauthorized');
    }

    // 对照 1：未登记路由仍被门禁 404——证明只登记 nightly，没有放开整个 /api/tomorrow/*。
    const unscoped = await call('GET', '/api/tomorrow/audit-unscoped-probe');
    assert.equal(unscoped.status, 404);
    assert.equal((await unscoped.json()).code, 'authn.route_unavailable');

    // 对照 2：内部调度写端点不因登记放宽身份校验——无 guardian token 仍先 403（不落到路由）。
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
