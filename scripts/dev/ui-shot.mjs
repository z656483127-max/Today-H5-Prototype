#!/usr/bin/env node
// 界面截图对比（cc 2026-12-09，前端重写的「看效果」工具）：同一页在手机/桌面 × 浅色/深色下各截一张，顺带收控制台报错。
// 新旧前端并排看、改完自查、给 DSH/用户看效果都用它；不进门禁。
//
// 用法（先起本地服务：P5_SESSION_SECRET=<随机> STORE_DATA_DIR=<临时目录> TOMORROW_DEMO_SESSION=1 PORT=3530 node server.js）：
//   node scripts/dev/ui-shot.mjs <路径...> [--base=http://127.0.0.1:3530] [--out=<目录>] [--only=phone|desktop] [--dark] [--full] [--wait=1500] [--login=账号:密码]
//   --login：账号模式（TOMORROW_AUTHN_ENABLED=1，和线上一样）先登录再截；不给就用演示会话
//   例：node scripts/dev/ui-shot.mjs /tomorrow.html /today --out=/tmp/shots --dark
// 产出：<out>/<路径名>-<phone|desktop>-<light|dark>.png + <out>/report.json（每张图的控制台报错、失败请求、页面标题）
// 依赖：Playwright（云端环境已预装；本机没有就 npx playwright install chromium，或只在云端跑）。
// 演示会话：自动取 /api/tomorrow/session 的 token 写进 localStorage，并跳过初次引导（tm-onboarded.*）。
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const args = process.argv.slice(2);
const opt = (k, d) => { const a = args.find((x) => x.startsWith('--' + k + '=')); return a ? a.split('=').slice(1).join('=') : d; };
const flag = (k) => args.includes('--' + k);
const paths = args.filter((a) => !a.startsWith('--'));
if (!paths.length) { console.error('用法：node scripts/dev/ui-shot.mjs <路径...> [--base=] [--out=] [--only=phone|desktop] [--dark] [--full] [--wait=]'); process.exit(2); }

const base = opt('base', 'http://127.0.0.1:3530').replace(/\/$/, '');
const out = path.resolve(opt('out', 'ui-shots'));
const waitMs = Number(opt('wait', '1500'));
const only = opt('only', '');
const VIEWPORTS = [
  { name: 'phone', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
  { name: 'desktop', viewport: { width: 1280, height: 800 } },
].filter((v) => !only || v.name === only);
const SCHEMES = flag('dark') ? ['light', 'dark'] : ['light'];

let chromium;
try { ({ chromium } = require('playwright')); } catch { console.error('没有 Playwright：本机先 npx playwright install chromium，或在云端环境跑'); process.exit(2); }

const login = opt('login', '');
let token = '';
if (!login) try {
  const r = await fetch(base + '/api/tomorrow/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  token = (await r.json()).token || '';
} catch { /* 没有演示会话就以未登录状态截（会被重定向到登录页，照样截下来） */ }

fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
const report = [];
for (const p of paths) {
  for (const vp of VIEWPORTS) {
    for (const scheme of SCHEMES) {
      const ctx = await browser.newContext({ viewport: vp.viewport, isMobile: !!vp.isMobile, hasTouch: !!vp.hasTouch, deviceScaleFactor: 2, colorScheme: scheme, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
      await ctx.addInitScript(() => {
        try { localStorage.setItem('tm-onboarded._', '1'); localStorage.setItem('tm-onboarded.demo-operator', '1'); } catch { /* 隐私模式 */ }
      });
      if (token) await ctx.setExtraHTTPHeaders({ 'x-p5-session': token });
      if (login) {
        const [account, ...rest] = login.split(':');
        const r = await ctx.request.post(base + '/api/auth/login/password', { headers: { 'content-type': 'application/json', 'x-requested-with': 'fetch', origin: base }, data: { account, password: rest.join(':'), remember: true } });
        if (!r.ok()) { console.error('登录失败：' + r.status() + ' ' + (await r.text()).slice(0, 200)); process.exit(1); }
      }
      const page = await ctx.newPage();
      const errors = [];
      const failed = [];
      page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
      page.on('pageerror', (e) => errors.push('pageerror: ' + String(e.message).slice(0, 300)));
      page.on('response', (r) => { if (r.status() >= 400) failed.push(r.status() + ' ' + r.url().replace(base, '')); });
      const name = (p.replace(/^\//, '').replace(/[^\w.-]+/g, '_') || 'root') + '-' + vp.name + '-' + scheme;
      let title = '';
      try {
        await page.goto(base + p, { waitUntil: 'load', timeout: 60000 });
        await page.waitForTimeout(waitMs);
        title = await page.title();
        await page.screenshot({ path: path.join(out, name + '.png'), fullPage: flag('full') });
      } catch (e) { errors.push('goto: ' + String(e.message).slice(0, 200)); }
      report.push({ path: p, viewport: vp.name, scheme, file: name + '.png', title, url: page.url().replace(base, ''), consoleErrors: errors, failedRequests: [...new Set(failed)] });
      await ctx.close();
    }
  }
}
await browser.close();
fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
for (const r of report) console.log((r.consoleErrors.length ? '⚠ ' : '✓ ') + r.file + '  ' + (r.title || '') + (r.consoleErrors.length ? '  报错 ' + r.consoleErrors.length : '') + (r.failedRequests.length ? '  失败请求 ' + r.failedRequests.length : ''));
console.log('→ ' + out);
