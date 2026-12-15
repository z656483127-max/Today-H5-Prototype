// adminPages.test.mjs —— B3 管理台页面最小回归（不跑 Next build / 不连库）：
//   · /admin/config、/admin/ops 匿名 → 302 /login?next=...；authn 关闭 → 404（沿用 adminPageGuard 口径）；
//   · 静态接线：两个页面都走 adminPageGuard + adminShell；配置页动态文本走 escapeHtml；
//     ops 页只用 textContent（无 innerHTML/document.write/eval 拼数据）；admin 导航/首页含两个入口。
// 管理员 200 与真实数据渲染由部署后的 Playwright 验收（shots/pretest/r115-admin-e2e.cjs）覆盖。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const CONFIG_ROUTE = path.join(ROOT, 'app', 'admin', 'config', 'route.js');
const OPS_ROUTE = path.join(ROOT, 'app', 'admin', 'ops', 'route.js');

async function withAuthn(value, fn) {
  const saved = process.env.TOMORROW_AUTHN_ENABLED;
  process.env.TOMORROW_AUTHN_ENABLED = value;
  try { return await fn(); } finally {
    if (saved === undefined) delete process.env.TOMORROW_AUTHN_ENABLED;
    else process.env.TOMORROW_AUTHN_ENABLED = saved;
  }
}

test('页面守卫：/admin/config 未登录 302 登录（带 next）；authn 关闭 404', async () => {
  const { GET } = await import(pathToFileURL(CONFIG_ROUTE).href);
  await withAuthn('1', async () => {
    const res = await GET(new Request('http://127.0.0.1:3803/admin/config'));
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/login?next=%2Fadmin%2Fconfig');
    assert.ok((res.headers.get('cache-control') || '').includes('private, no-store'));
  });
  await withAuthn('0', async () => {
    const res = await GET(new Request('http://127.0.0.1:3803/admin/config'));
    assert.equal(res.status, 404);
  });
});

test('页面守卫：/admin/ops 未登录 302 登录（带 next）；authn 关闭 404', async () => {
  const { GET } = await import(pathToFileURL(OPS_ROUTE).href);
  await withAuthn('1', async () => {
    const res = await GET(new Request('http://127.0.0.1:3803/admin/ops'));
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), '/login?next=%2Fadmin%2Fops');
    assert.ok((res.headers.get('cache-control') || '').includes('private, no-store'));
  });
  await withAuthn('0', async () => {
    const res = await GET(new Request('http://127.0.0.1:3803/admin/ops'));
    assert.equal(res.status, 404);
  });
});

test('静态接线：页面走 adminPageGuard/adminShell；配置页 escapeHtml；ops 无 innerHTML/eval/外部脚本；导航含入口', () => {
  const config = read('app/admin/config/route.js');
  const ops = read('app/admin/ops/route.js');
  const view = read('app/admin/view.js');
  const home = read('app/admin/route.js');
  for (const [name, src] of [['config', config], ['ops', ops]]) {
    assert.match(src, /adminPageGuard\(/, name + ' 必须走 adminPageGuard');
    assert.match(src, /adminShell\(/, name + ' 必须走 adminShell');
    assert.match(src, /ADMIN_PAGE_HEADERS/, name + ' 必须带 ADMIN_PAGE_HEADERS');
    assert.match(src, /export const dynamic = 'force-dynamic'/, name + ' 必须动态渲染（不给静态缓存）');
    assert.ok(!/innerHTML\s*=/.test(src), name + ' 不得用 innerHTML 写入数据');
    assert.ok(!/document\.write\s*\(/.test(src), name + ' 不得用 document.write');
    assert.ok(!/\beval\s*\(/.test(src), name + ' 不得用 eval');
    assert.ok(!/https?:\/\//.test(src), name + ' 不得加载外部资源（内联页面自包含）');
  }
  assert.match(config, /escapeHtml\(/, '配置页动态文本必须 escapeHtml');
  assert.match(config, /getAdminConfig\(/, '配置页必须读取 getAdminConfig（脱敏清单）');
  assert.ok(ops.includes('textContent') || ops.includes('createTextNode'), 'ops 页用 textContent 渲染动态数据');
  assert.match(view, /href: '\/admin\/config'/, 'admin nav 必须包含 /admin/config');
  assert.match(view, /href: '\/admin\/ops'/, 'admin nav 必须包含 /admin/ops');
  assert.match(home, /\/admin\/config/, 'admin 首页快捷操作必须含 /admin/config');
  assert.match(home, /\/admin\/ops/, 'admin 首页快捷操作必须含 /admin/ops');
});
