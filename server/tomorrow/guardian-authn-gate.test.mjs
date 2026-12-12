// guardian 公开只读接口 · 账号模式可用性门禁契约测试（2026-12-12 DSH）。
//
// 问题：guardian/status 是"公开只读"（路由注释自己写明"不涉及用户数据"），
// 但 middleware 的可用性门禁会把它当"未登记的 tomorrow API"→ 账号模式 404 authn.route_unavailable，
// 前端 guardian 页永远读不到状态。
//
// 守什么：账号模式（TOMORROW_AUTHN_ENABLED=1）下
//   GET /api/tomorrow/guardian 与 GET /api/tomorrow/guardian/status 不返回 404 authn.route_unavailable
//   （公开路由：200 或 401 未登录都可接受，但不能被"可用性门禁"挡死）。
//
// 与 intent-candidates-authn-gate.test.mjs 同范式：只调中间件，不起 Next 进程、不读写仓库 data/。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SESSION_CHECK_BASE = 'http://127.0.0.1:9';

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

const ROUTES = ['/api/tomorrow/guardian', '/api/tomorrow/guardian/status'];

test('账号模式下 guardian 公开只读接口不被可用性门禁 404', async () => {
  const prevAuthn = process.env.TOMORROW_AUTHN_ENABLED;
  const prevBase = process.env.TOMORROW_AUTHN_SESSION_CHECK_BASE;
  process.env.TOMORROW_AUTHN_ENABLED = '1';
  process.env.TOMORROW_AUTHN_SESSION_CHECK_BASE = SESSION_CHECK_BASE;
  try {
    for (const route of ROUTES) {
      const res = await call('GET', route);
      const body = await res.clone().json().catch(() => ({}));
      assert.notEqual(
        body.code, 'authn.route_unavailable',
        route + ' 被可用性门禁挡死（404 route_unavailable）——guardian 是公开只读，应放行',
      );
      assert.ok([200, 401, 403].includes(res.status), route + ' 状态异常: ' + res.status);
    }
  } finally {
    if (prevAuthn === undefined) delete process.env.TOMORROW_AUTHN_ENABLED; else process.env.TOMORROW_AUTHN_ENABLED = prevAuthn;
    if (prevBase === undefined) delete process.env.TOMORROW_AUTHN_SESSION_CHECK_BASE; else process.env.TOMORROW_AUTHN_SESSION_CHECK_BASE = prevBase;
  }
});

// 反向：确认真实"未登记"路由仍被门禁挡（防放行过宽——把整个 tomorrow 前缀放行了）
test('反向：未登记的 tomorrow API 仍被门禁 404（防放行过宽）', async () => {
  const prevAuthn = process.env.TOMORROW_AUTHN_ENABLED;
  const prevBase = process.env.TOMORROW_AUTHN_SESSION_CHECK_BASE;
  process.env.TOMORROW_AUTHN_ENABLED = '1';
  process.env.TOMORROW_AUTHN_SESSION_CHECK_BASE = SESSION_CHECK_BASE;
  try {
    const res = await call('GET', '/api/tomorrow/definitely-not-registered-xyz');
    const body = await res.clone().json().catch(() => ({}));
    assert.equal(body.code, 'authn.route_unavailable', '未登记路由必须仍 404');
  } finally {
    if (prevAuthn === undefined) delete process.env.TOMORROW_AUTHN_ENABLED; else process.env.TOMORROW_AUTHN_ENABLED = prevAuthn;
    if (prevBase === undefined) delete process.env.TOMORROW_AUTHN_SESSION_CHECK_BASE; else process.env.TOMORROW_AUTHN_SESSION_CHECK_BASE = prevBase;
  }
});
