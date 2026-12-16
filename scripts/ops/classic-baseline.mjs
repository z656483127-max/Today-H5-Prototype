#!/usr/bin/env node
// scripts/ops/classic-baseline.mjs
// B0 · Sprint 1：经典版（/tomorrow.html）首载基线采集脚本。
//
// 用途：在冻结/改造经典版前后各跑一次，对比脚本数、JS 解码/传输、总请求/传输、
// DCL/load/FCP、console errors 与失败请求（403 session / 404 habits / 404 goals 为预期）。
//
// 用法（在仓库根目录 D:\todaycap\wt-muse2 运行）：
//   node scripts/ops/classic-baseline.mjs
//       → 写 scripts/ops/classic-baseline.json + 截图 shots/pretest/r114-classic-baseline.png
//         （截图默认 = <repo>/../shots/pretest/r114-classic-baseline.png，即 D:\todaycap\shots\pretest\...）
//   node scripts/ops/classic-baseline.mjs --json
//       → 显式写 JSON 文件（与默认相同）
//   node scripts/ops/classic-baseline.mjs --stdout
//       → 仅把 JSON 打到 stdout（不写文件；加 --json 可同时写文件）
//   node scripts/ops/classic-baseline.mjs --json --stdout --label after --out scripts/ops/classic-after.json
//       → 同时写文件并输出 JSON（供 before/after 对比）
//   node scripts/ops/classic-baseline.mjs --help
//
// 依赖：D:\todaycap\wt-muse2\node_modules\playwright + 本机 Edge；不需要其他依赖。
// 登录：默认账号 beta05（可用 --account / CLASSIC_BASELINE_ACCOUNT 覆盖）；口令必须来自
//       --password 或环境变量 CLASSIC_BASELINE_PASSWORD（不得把口令写进脚本/文档）调
//       POST /api/auth/login/password，拿 tomorrow_session 后注入浏览器 context（cookie injection）。
//       也可用 CLASSIC_BASELINE_COOKIE 直接注入已有会话（脚本不会打印 cookie / token / 密码）。
//       账号模式关闭（demo）时登录接口 404，脚本会不带会话继续。
//
// 安全口径：JSON / 日志不输出密码、cookie、token、owner 或带 query 的请求 URL；
//           console 文本与错误消息做脱敏后截断；密码仅作为内测默认值写在脚本内。

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const require = createRequire(import.meta.url);

// 内测账号（仅本地基线用；可用参数/环境变量覆盖；口令不设默认值）。
const DEFAULTS = {
  base: 'http://127.0.0.1:3803',
  path: '/tomorrow.html',
  account: 'beta05',
  // beta05 的 owner id（与 D:\todaycap\shots\pretest\r111-classic-*.cjs 一致；不写入输出）。
  owner: 'own-29f1a908-8be1-4369-844e-5a1c565869ec',
  edge: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  out: path.join(ROOT, 'scripts', 'ops', 'classic-baseline.json'),
  screenshot: path.resolve(ROOT, '..', 'shots', 'pretest', 'r114-classic-baseline.png'),
  waitMs: 5000,
  timeoutMs: 60000,
  label: 'baseline',
};

// 预期失败（B0 基线：经典版现状即为 3 个失败请求；如实际不同会在 unexpected 中暴露）。
const EXPECTED_FAILURES = [
  { label: 'session 403', status: 403, path: /^\/api\/tomorrow\/session(?:\/|$)/ },
  { label: 'habits 404', status: 404, path: /^\/api\/tomorrow\/habits(?:\/|$)/ },
  { label: 'goals 404', status: 404, path: /^\/api\/tomorrow\/goals(?:\/|$)/ },
];

const VALUE_OPTIONS = new Set([
  'base', 'path', 'account', 'password', 'owner', 'edge', 'out', 'screenshot',
  'wait', 'timeout', 'label', 'cookie', 'playwright',
  'shot', 'wait-ms', 'timeout-ms',
]);

function parseArgs(argv) {
  const flags = new Set();
  const values = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') { flags.add('json'); continue; }
    if (arg === '--stdout') { flags.add('stdout'); continue; }
    if (arg === '--headed') { flags.add('headed'); continue; }
    if (arg === '--no-write') { flags.add('no-write'); continue; }
    if (arg === '--help' || arg === '-h') { flags.add('help'); continue; }
    if (arg.startsWith('--json=')) {
      flags.add('json');
      values.out = arg.slice('--json='.length);
      continue;
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const key = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      if (!VALUE_OPTIONS.has(key)) throw new Error('unknown option --' + key);
      let value;
      if (eq !== -1) value = arg.slice(eq + 1);
      else {
        value = argv[i + 1];
        if (value === undefined) throw new Error('missing value for --' + key);
        i += 1;
      }
      values[key] = value;
      continue;
    }
    throw new Error('unexpected argument ' + arg);
  }
  return { flags, values };
}

function helpText() {
  return [
    'Usage: node scripts/ops/classic-baseline.mjs [options]',
    '',
    'Options:',
    '  --json[=path]      写 JSON（默认 scripts/ops/classic-baseline.json；未给 --stdout 时默认也会写）',
    '  --stdout           把 JSON 输出到 stdout（不写文件；可与 --json 同用）',
    '  --out <path>       JSON 输出路径（默认 scripts/ops/classic-baseline.json）',
    '  --shot <path>      截图输出路径（默认 D:\\todaycap\\shots\\pretest\\r114-classic-baseline.png）',
    '  --base <url>       站点地址（默认 http://127.0.0.1:3803；env CLASSIC_BASELINE_BASE）',
    '  --path <path>      目标页路径（默认 /tomorrow.html）',
    '  --account <name>   登录账号（默认 beta05；env CLASSIC_BASELINE_ACCOUNT）',
    '  --password <pw>    登录密码（必须显式提供；或 env CLASSIC_BASELINE_PASSWORD；不会输出）',
    '  --cookie <raw>     跳过登录，直接注入已有会话（tomorrow_session=... 或裸 token；env CLASSIC_BASELINE_COOKIE）',
    '  --owner <id>       localStorage tm-owner（默认 beta05 的 owner；env CLASSIC_BASELINE_OWNER）',
    '  --edge <exe>       Edge 可执行文件（默认 C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe）',
    '  --wait <ms>        load 之后再等待的 settle 时间（默认 5000；env CLASSIC_BASELINE_SETTLE）',
    '  --timeout <ms>     页面加载超时（默认 60000）',
    '  --label <name>     基线标签（默认 baseline；before/after 对比时便于区分）',
    '  --headed           有头模式（默认 headless）',
    '  --no-write         不写 JSON 文件',
    '  --help, -h         显示本帮助',
    '',
    'Env: CLASSIC_BASELINE_{BASE,PATH,ACCOUNT,PASSWORD,COOKIE,OWNER,EDGE,OUT,SHOT,WAIT,TIMEOUT,LABEL,PLAYWRIGHT}',
    'Exit: 0 成功；1 失败（登录失败/页面跳走/加载错误等）。',
  ].join('\n');
}

function round1(n) {
  return Math.round((Number(n) || 0) * 10) / 10;
}

function sanitizeText(value) {
  return String(value ?? '')
    .replace(/tomorrow_session=[^;\s"']+/gi, 'tomorrow_session=[redacted]')
    .replace(/(authorization\s*[:=]\s*bearer\s+)[^\s"']+/gi, '$1[redacted]')
    .replace(/\b(password|passwd|pwd|token|secret|session)\s*[:=]\s*["']?[^\s"',}]+/gi, '$1=[redacted]')
    .replace(/\s+/g, ' ')
    .trim();
}

function expectedFailureLabel(status, pathname) {
  const rule = EXPECTED_FAILURES.find((item) => item.status === status && item.path.test(pathname));
  return rule ? rule.label : null;
}

function loadPlaywright(values) {
  const candidates = [
    values.playwright,
    process.env.CLASSIC_BASELINE_PLAYWRIGHT,
    'playwright',
    'D:/todaycap/wt-muse2/node_modules/playwright',
  ].filter(Boolean);
  const errors = [];
  for (const candidate of candidates) {
    try {
      return require(candidate);
    } catch (error) {
      errors.push(candidate + ': ' + (error && error.code ? error.code : 'load failed'));
    }
  }
  throw new Error('playwright not found (tried: ' + errors.join(', ') + '); run from D:/todaycap/wt-muse2 or set CLASSIC_BASELINE_PLAYWRIGHT');
}

function extractSessionToken(rawCookie) {
  const raw = String(rawCookie || '');
  const match = /tomorrow_session=([^;]+)/.exec(raw);
  return match ? match[1].trim() : raw.trim();
}

async function loginByPassword(base, account, password, timeoutMs) {
  const endpoint = base.replace(/\/$/, '') + '/api/auth/login/password';
  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Origin: base.replace(/\/$/, '') },
      body: JSON.stringify({ account, password, remember: true }),
      signal: AbortSignal.timeout(Math.min(Math.max(Number(timeoutMs) || 15000, 5000), 20000)),
    });
  } catch (error) {
    throw new Error('login request failed: ' + sanitizeText(error && error.message ? error.message : error));
  }
  const rawCookies = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [response.headers.get('set-cookie') || ''];
  const token = rawCookies
    .map((line) => /tomorrow_session=([^;]+)/.exec(line || ''))
    .filter(Boolean)
    .map((match) => match[1].trim())[0] || '';
  // 账号模式关闭（demo）时登录接口不可用：无需会话，直接测公开页。
  if (response.status === 404 && !token) {
    return { token: '', auth: 'none-demo' };
  }
  if (!response.ok || !token) {
    throw new Error('login failed: status=' + response.status + ' sessionCookie=' + (token ? 'present' : 'missing'));
  }
  return { token, auth: 'password-login' };
}

async function main() {
  const argv = process.argv.slice(2);
  const { flags, values } = parseArgs(argv);
  if (flags.has('help')) {
    process.stdout.write(helpText() + '\n');
    return;
  }

  const base = String(values.base || process.env.CLASSIC_BASELINE_BASE || DEFAULTS.base).replace(/\/$/, '');
  const targetPath = String(values.path || process.env.CLASSIC_BASELINE_PATH || DEFAULTS.path);
  const targetUrl = new URL(targetPath, base + '/').toString();
  const account = values.account || process.env.CLASSIC_BASELINE_ACCOUNT || DEFAULTS.account;
  const password = values.password || process.env.CLASSIC_BASELINE_PASSWORD || '';
  const owner = values.owner || process.env.CLASSIC_BASELINE_OWNER || DEFAULTS.owner;
  const edgePath = values.edge || process.env.CLASSIC_BASELINE_EDGE || DEFAULTS.edge;
  const settleMs = Math.max(0, Number(values.wait || values['wait-ms'] || process.env.CLASSIC_BASELINE_SETTLE || DEFAULTS.waitMs) || 0);
  const timeoutMs = Math.max(5000, Number(values.timeout || values['timeout-ms'] || process.env.CLASSIC_BASELINE_TIMEOUT || DEFAULTS.timeoutMs) || DEFAULTS.timeoutMs);
  const label = values.label || process.env.CLASSIC_BASELINE_LABEL || DEFAULTS.label;
  const outPath = path.resolve(values.out || process.env.CLASSIC_BASELINE_OUT || DEFAULTS.out);
  const shotPath = path.resolve(values.shot || values.screenshot || process.env.CLASSIC_BASELINE_SHOT || DEFAULTS.screenshot);
  const wantJson = flags.has('json');
  const wantStdout = flags.has('stdout');
  const writeJson = !flags.has('no-write') && (wantJson || !wantStdout);
  const rawCookie = values.cookie || process.env.CLASSIC_BASELINE_COOKIE || '';
  const headed = flags.has('headed');

  if (!/^https?:\/\//.test(base)) throw new Error('invalid --base (must start with http:// or https://)');
  if (!existsSync(edgePath) && (values.edge || process.env.CLASSIC_BASELINE_EDGE)) {
    throw new Error('Edge executable not found: ' + edgePath);
  }

  // 1) 认证：已有会话 cookie 优先；否则 API 登录后注入 cookie。
  let token = '';
  let auth = 'none-demo';
  if (rawCookie) {
    token = extractSessionToken(rawCookie);
    auth = 'cookie-env';
  } else {
    if (!password) throw new Error('缺少登录密码：请用 --password 或 env CLASSIC_BASELINE_PASSWORD（不要把口令写进脚本/文档）');
    const login = await loginByPassword(base, account, password, timeoutMs);
    token = login.token;
    auth = login.auth;
  }

  // 2) 启动浏览器（Edge + --no-proxy-server；390x844；Asia/Shanghai）。
  const { chromium } = loadPlaywright(values);
  const launchOptions = {
    headless: !headed,
    args: ['--no-proxy-server'],
  };
  if (existsSync(edgePath)) launchOptions.executablePath = edgePath;
  const browser = await chromium.launch(launchOptions);
  let closed = false;
  const closeBrowser = async () => {
    if (closed) return;
    closed = true;
    await browser.close().catch(() => {});
  };

  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      locale: 'zh-CN',
      timezoneId: 'Asia/Shanghai',
    });

    if (token) {
      const secure = base.startsWith('https:');
      await context.addCookies([{
        name: 'tomorrow_session',
        value: token,
        url: base + '/',
        httpOnly: true,
        sameSite: 'Lax',
        secure,
      }]);
    }

    // owner/onboarded 注入（避免进入引导/无 owner 状态）+ LCP/CLS 观察。
    await context.addInitScript(({ injectedOwner }) => {
      try {
        localStorage.setItem('tm-owner', injectedOwner);
        localStorage.setItem('tm-onboarded.' + injectedOwner, '1');
        localStorage.setItem('tm-perm-seen.' + injectedOwner, '1');
      } catch { /* localStorage 不可用时忽略 */ }
      try {
        window.__classicBaselinePerf = { lcp: null, cls: 0 };
        if (typeof PerformanceObserver === 'function') {
          try {
            new PerformanceObserver((list) => {
              const entries = list.getEntries();
              if (entries.length) window.__classicBaselinePerf.lcp = Math.round(entries[entries.length - 1].startTime);
            }).observe({ type: 'largest-contentful-paint', buffered: true });
          } catch { /* LCP 不可用 */ }
          try {
            new PerformanceObserver((list) => {
              for (const entry of list.getEntries()) {
                if (!entry.hadRecentInput) window.__classicBaselinePerf.cls += entry.value || 0;
              }
            }).observe({ type: 'layout-shift', buffered: true });
          } catch { /* CLS 不可用 */ }
        }
      } catch { /* 忽略 */ }
    }, { injectedOwner: owner });

    const page = await context.newPage();
    const consoleErrors = [];
    const consoleErrorSeen = new Set();
    let consoleErrorCount = 0;
    const pageErrors = [];
    const pageErrorSeen = new Set();
    let pageErrorCount = 0;
    const failedRaw = [];
    let mainStatus = null;

    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      const text = sanitizeText(message.text()).slice(0, 300);
      if (!text) return;
      consoleErrorCount += 1;
      if (!consoleErrorSeen.has(text) && consoleErrors.length < 50) {
        consoleErrorSeen.add(text);
        consoleErrors.push(text);
      }
    });
    page.on('pageerror', (error) => {
      const text = sanitizeText(error && error.message ? error.message : error).slice(0, 300);
      if (!text) return;
      pageErrorCount += 1;
      if (!pageErrorSeen.has(text) && pageErrors.length < 50) {
        pageErrorSeen.add(text);
        pageErrors.push(text);
      }
    });
    page.on('response', (response) => {
      let url;
      try { url = new URL(response.url()); } catch { return; }
      if (response.request().isNavigationRequest() && response.frame() === page.mainFrame()) {
        mainStatus = response.status();
      }
      if (response.status() >= 400) {
        const pathname = url.pathname; // 只记 path，不落 query（避免 token 泄漏）
        failedRaw.push({
          status: response.status(),
          method: response.request().method(),
          path: pathname,
          expected: expectedFailureLabel(response.status(), pathname),
        });
      }
    });

    // 3) 打开经典版，等 load + settle。
    const wallStart = Date.now();
    await page.goto(targetUrl, { waitUntil: 'load', timeout: timeoutMs });
    const loadWallMs = Date.now() - wallStart;
    await page.waitForTimeout(settleMs);

    const finalUrl = new URL(page.url());
    if (finalUrl.pathname !== targetPath) {
      throw new Error('unexpected final path: ' + finalUrl.pathname + ' (expected ' + targetPath + '); 可能被重定向到登录页，请检查账号/会话');
    }
    if (mainStatus !== null && mainStatus >= 400) {
      throw new Error('target page returned HTTP ' + mainStatus + ' for ' + targetPath);
    }

    // 4) 截图（视口 390x844；先建目录）。
    mkdirSync(path.dirname(shotPath), { recursive: true });
    await page.screenshot({ path: shotPath, fullPage: false });

    // 5) 采集性能与 DOM。
    const perf = await page.evaluate(() => {
      const r1 = (n) => Math.round((Number(n) || 0) * 10) / 10;
      const nav = performance.getEntriesByType('navigation')[0] || null;
      const resources = performance.getEntriesByType('resource') || [];
      const sum = (list, key) => list.reduce((acc, item) => acc + (item[key] || 0), 0);
      const byType = {};
      for (const resource of resources) {
        const type = resource.initiatorType || 'other';
        const bucket = byType[type] || { count: 0, transferBytes: 0, decodedBytes: 0 };
        bucket.count += 1;
        bucket.transferBytes += resource.transferSize || 0;
        bucket.decodedBytes += resource.decodedBodySize || 0;
        byType[type] = bucket;
      }
      // 与 r111-classic-perf.cjs 同口径：initiatorType=script 或 URL 以 .js 结尾。
      const js = resources.filter((resource) => resource.initiatorType === 'script' || /\.js(?:\?|$)/.test(resource.name));
      const paints = performance.getEntriesByType('paint') || [];
      const fcp = paints.find((entry) => entry.name === 'first-contentful-paint');
      const extra = window.__classicBaselinePerf || {};
      const navTransferBytes = nav ? (nav.transferSize || 0) : 0;
      const resourceTransferBytes = sum(resources, 'transferSize');
      const byTypeOut = {};
      for (const [type, bucket] of Object.entries(byType)) {
        byTypeOut[type] = { count: bucket.count, transferKB: r1(bucket.transferBytes / 1024), decodedKB: r1(bucket.decodedBytes / 1024) };
      }
      return {
        nav: nav ? {
          ttfbMs: Math.round(nav.responseStart || 0),
          responseEndMs: Math.round(nav.responseEnd || 0),
          dclMs: Math.round(nav.domContentLoadedEventEnd || 0),
          loadMs: Math.round(nav.loadEventEnd || 0),
          transferBytes: navTransferBytes,
          transferKB: r1(navTransferBytes / 1024),
        } : null,
        fcpMs: fcp ? Math.round(fcp.startTime) : null,
        lcpMs: typeof extra.lcp === 'number' ? extra.lcp : null,
        cls: typeof extra.cls === 'number' ? Math.round(extra.cls * 1000) / 1000 : null,
        scripts: document.scripts.length,
        domNodes: document.getElementsByTagName('*').length,
        jsCount: js.length,
        jsDecodedKB: r1(sum(js, 'decodedBodySize') / 1024),
        jsTransferKB: r1(sum(js, 'transferSize') / 1024),
        resourceCount: resources.length,
        resourceTransferKB: r1(resourceTransferBytes / 1024),
        resourceTransferBytes,
        byType: byTypeOut,
      };
    });
    const title = await page.title();

    // 6) 汇总请求 / 失败请求。
    const failedUnique = [];
    const failedSeen = new Set();
    for (const item of failedRaw) {
      const key = item.status + ' ' + item.method + ' ' + item.path;
      if (failedSeen.has(key)) continue;
      failedSeen.add(key);
      failedUnique.push(item);
    }
    const unexpectedFailedRequests = failedUnique.filter((item) => !item.expected);
    // totalRequests 口径：主文档 1 + performance resource entries（JS/CSS/img/fetch/XHR/...）。
    const totalRequests = perf.resourceCount + (perf.nav ? 1 : 0);
    const totalTransferKB = round1(((perf.nav ? perf.nav.transferBytes : 0) + perf.resourceTransferBytes) / 1024);

    const result = {
      object: 'classic-baseline',
      schemaVersion: 1,
      ok: true,
      label,
      generatedAt: new Date().toISOString(),
      base,
      path: targetPath,
      finalPath: finalUrl.pathname,
      title,
      viewport: { width: 390, height: 844 },
      locale: 'zh-CN',
      timezoneId: 'Asia/Shanghai',
      settleMs,
      auth,
      mainStatus,
      loadWallMs,
      // 核心指标（顶层平铺，便于 before/after 对比）
      scripts: perf.scripts,
      jsCount: perf.jsCount,
      jsDecodedKB: perf.jsDecodedKB,
      jsTransferKB: perf.jsTransferKB,
      totalRequests,
      totalTransferKB,
      domNodes: perf.domNodes,
      dclMs: perf.nav ? perf.nav.dclMs : null,
      loadMs: perf.nav ? perf.nav.loadMs : null,
      fcpMs: perf.fcpMs,
      lcpMs: perf.lcpMs,
      ttfbMs: perf.nav ? perf.nav.ttfbMs : null,
      cls: perf.cls,
      consoleErrorCount,
      consoleErrors,
      pageErrorCount,
      pageErrors,
      failedRequestCount: failedUnique.length,
      failedRequestOccurrences: failedRaw.length,
      failedRequests: failedUnique,
      unexpectedFailedRequestCount: unexpectedFailedRequests.length,
      unexpectedFailedRequests,
      // 明细
      navigation: perf.nav,
      resourceRequests: perf.resourceCount,
      resourceTransferKB: perf.resourceTransferKB,
      byResourceType: perf.byType,
      screenshot: shotPath,
      definitions: {
        scripts: 'document.scripts.length（页面 script 标签数）',
        jsCount: 'performance resource entries 中 initiatorType=script 或 URL 以 .js 结尾的条目数',
        jsDecodedKB: '上述 JS 资源的 decodedBodySize 之和 / 1024（1 位小数）',
        jsTransferKB: '上述 JS 资源的 transferSize 之和 / 1024（1 位小数）',
        totalRequests: '主文档 1 + performance resource entries 总数（资源计时口径，含 fetch/XHR）',
        totalTransferKB: '主文档 transferSize + 全部 resource transferSize / 1024（1 位小数）',
        domNodes: 'document.getElementsByTagName("*").length',
        dclMs: 'navigation.domContentLoadedEventEnd（performance 计时，非墙钟）',
        loadMs: 'navigation.loadEventEnd（performance 计时，非墙钟）',
        fcpMs: 'first-contentful-paint paint entry startTime',
        lcpMs: 'PerformanceObserver largest-contentful-paint（可能为 null）',
        consoleErrors: 'console type=error 的脱敏去重文本（最多 50 条）；consoleErrorCount 为总次数',
        failedRequests: 'HTTP >=400 的去重 {status,method,path} 列表（path 不含 query）；expected 为预期标签或 null；按首次出现顺序',
        expectedFailures: EXPECTED_FAILURES.map((item) => ({ label: item.label, status: item.status, path: String(item.path) })),
      },
    };

    // 7) 输出。
    if (writeJson) {
      mkdirSync(path.dirname(outPath), { recursive: true });
      writeFileSync(outPath, JSON.stringify(result, null, 2) + '\n', 'utf8');
    }
    if (wantStdout) {
      process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    } else {
      const summary = [
        '[classic-baseline] label=' + label,
        'url=' + targetUrl + ' auth=' + auth + ' mainStatus=' + mainStatus,
        'scripts=' + result.scripts + ' jsCount=' + result.jsCount
          + ' jsDecodedKB=' + result.jsDecodedKB + ' jsTransferKB=' + result.jsTransferKB,
        'totalRequests=' + result.totalRequests + ' totalTransferKB=' + result.totalTransferKB
          + ' domNodes=' + result.domNodes,
        'dclMs=' + result.dclMs + ' loadMs=' + result.loadMs + ' fcpMs=' + result.fcpMs
          + ' lcpMs=' + result.lcpMs + ' loadWallMs=' + result.loadWallMs,
        'consoleErrors=' + result.consoleErrorCount + ' pageErrors=' + result.pageErrorCount
          + ' failedRequests=' + result.failedRequestCount
          + ' unexpectedFailed=' + result.unexpectedFailedRequestCount,
        'failed=' + JSON.stringify(result.failedRequests),
        'screenshot=' + shotPath,
        writeJson ? 'json=' + outPath : 'json=(not written)',
      ].join('\n');
      process.stdout.write(summary + '\n');
    }
  } finally {
    await closeBrowser();
  }
}

main().catch((error) => {
  const message = sanitizeText(error && error.message ? error.message : error);
  process.stderr.write('[classic-baseline] ERROR ' + message + '\n');
  process.exitCode = 1;
});
