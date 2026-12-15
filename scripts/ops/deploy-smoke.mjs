#!/usr/bin/env node
// deploy-smoke.mjs —— 真实 3803 部署 smoke（P0-2：复盘「五、下轮必须改的」第 2 项）
//
// 目标：对**真实运行中的** Next/3803 做只读 HTTP 探测，验证新路由/manifest/views/redirect
// 在真实 build + middleware 下确实生效（不是静态 mock/代理、不是只跑单测）：
//   ① GET /api/health                       → 200（服务可用；detail 附带 JSON status）
//   ② GET /api/tomorrow/ui-manifest         → 无凭证 401（不是 404：证明路由存在 + middleware 放行到鉴权门）
//   ③ GET /api/tomorrow/views/today         → 无凭证 401（不是 404）
//   ④ GET /tomorrow/workspace               → 无会话 302 到登录保护页（/user-login.html 或 /login；不得是 /tomorrow.html 或 200）
//   ⑤ GET /tomorrow/workspace（带会话）     → 302 且 Location 必须是相对路径 /tomorrow.html
//      （会话来自 SMOKE_COOKIE，或 SMOKE_ACCOUNT + SMOKE_PASSWORD 登录；默认只做无凭证 probe，⑤ 标 SKIP）
//
// 用法：
//   node scripts/ops/deploy-smoke.mjs [--base http://127.0.0.1:3803] [--timeout 10000] [--json]
//                                     [--require-session] [--help]
//   .\scripts\ops\sync-demo.ps1 -SmokeOnly        # 只跑本 smoke（不 build/不重启/不同步/不写业务数据）
//   sync-demo.ps1 -Full                           # build+重启+健康检查+release 校验后自动跑本 smoke
//
// 凭据（只从环境变量读取；**不会**读取 repo/.env.local，也不会打印/写入报告）：
//   SMOKE_COOKIE=...                      已有会话 cookie 头（如 tomorrow_session=xxxx）；无写入副作用
//   SMOKE_ACCOUNT=... SMOKE_PASSWORD=...  可选：走 POST /api/auth/login/password 登录；会产生会话 + audit_logs 登录审计
//                                         （仅当明确接受该副作用时使用；两者必须同时提供）
//   SMOKE_REQUIRE_SESSION=1               等价于 --require-session：没有会话时 ⑤ 记为 FAIL 而不是 SKIP
//   优先级：SMOKE_COOKIE > SMOKE_ACCOUNT/SMOKE_PASSWORD；账号/密码/会话值绝不进入 stdout/日志/JSON 报告。
//
// 安全/边界：
//   · 只发 GET（以及可选的登录 POST），不写业务数据、不改配置；不使用代理/静态 mock；不跟随重定向（redirect: manual）。
//   · 默认 base 是本地 127.0.0.1:3803；--base 只接受 http(s) origin（不带路径）。
//   · 测试里用本地 node:http 夹具服务验证判定逻辑；生产 smoke 必须指向真实 3803。
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_BASE = 'http://127.0.0.1:3803';
export const DEFAULT_TIMEOUT_MS = 10000;
const MAX_BODY_BYTES = 256 * 1024;
export const SESSION_COOKIE_NAME = 'tomorrow_session';
export const LOGIN_PATH = '/api/auth/login/password';
export const PROBE_DEFS = Object.freeze([
  { id: 'health', title: '健康检查', path: '/api/health', auth: 'none', expected: '200' },
  { id: 'ui-manifest-unauth', title: 'ui-manifest 无凭证鉴权', path: '/api/tomorrow/ui-manifest', auth: 'none', expected: '401（不是 404）' },
  { id: 'views-today-unauth', title: 'views/today 无凭证鉴权', path: '/api/tomorrow/views/today', auth: 'none', expected: '401（不是 404）' },
  { id: 'workspace-unauth', title: '/tomorrow/workspace 无会话登录保护', path: '/tomorrow/workspace', auth: 'none', expected: '302 → 登录页（/user-login.html 或 /login）' },
  { id: 'workspace-session', title: '/tomorrow/workspace 有会话跳经典版', path: '/tomorrow/workspace', auth: 'session', expected: '302 Location=/tomorrow.html（相对路径）' },
]);

function usage() {
  return [
    '用法: node scripts/ops/deploy-smoke.mjs [选项]',
    '',
    '  --base <url>       目标 origin（默认 http://127.0.0.1:3803；不接受带路径的 URL）',
    '  --timeout <ms>     单次请求超时毫秒（默认 ' + DEFAULT_TIMEOUT_MS + '；范围 500-120000）',
    '  --json             只向 stdout 输出一行 JSON 报告（供 sync-demo.ps1/CI 解析）',
    '  --require-session  要求带会话 probe 必须执行（未提供 SMOKE_COOKIE/SMOKE_ACCOUNT 时 FAIL 而非 SKIP）',
    '  --help             显示本帮助',
    '',
    '环境变量（凭据只读环境变量；不会打印/写入报告）：',
    '  SMOKE_COOKIE（已有会话 cookie 头；优先）、SMOKE_ACCOUNT + SMOKE_PASSWORD（登录，产生会话+审计）',
    '  SMOKE_REQUIRE_SESSION=1（等价 --require-session）、SMOKE_BASE（--base 未给时的默认值）',
  ].join('\n');
}

export function normalizeBase(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) throw Error('--base 不能为空');
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw Error('--base 不是合法 URL: ' + raw);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw Error('--base 只支持 http/https: ' + raw);
  if (url.username || url.password) throw Error('--base 不接受 URL 内嵌凭据（避免凭据落日志）');
  if (url.pathname !== '/' || url.search || url.hash) throw Error('--base 只接受 origin（不能带路径/查询/片段）: ' + raw);
  return url.origin;
}

export function parseCli(argv) {
  const opts = {
    base: null, timeoutMs: null, json: false, requireSession: false, help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--json') opts.json = true;
    else if (token === '--require-session') opts.requireSession = true;
    else if (token === '--help' || token === '-h') opts.help = true;
    else if (token === '--base' || token.startsWith('--base=')) {
      const inline = token.startsWith('--base=');
      const value = inline ? token.slice('--base='.length) : argv[i + 1];
      if (!value || (!inline && value.startsWith('--'))) throw Error('参数 --base 缺少值');
      if (!inline) i += 1;
      opts.base = value;
    } else if (token === '--timeout' || token.startsWith('--timeout=')) {
      const inline = token.startsWith('--timeout=');
      const value = inline ? token.slice('--timeout='.length) : argv[i + 1];
      if (!value || (!inline && value.startsWith('--'))) throw Error('参数 --timeout 缺少值');
      if (!inline) i += 1;
      if (!/^\d+$/.test(value)) throw Error('--timeout 必须是整数毫秒: ' + value);
      opts.timeoutMs = Number(value);
    } else {
      throw Error('未知参数: ' + token + '（支持 --base / --timeout / --json / --require-session / --help）');
    }
  }
  if (opts.timeoutMs !== null && (opts.timeoutMs < 500 || opts.timeoutMs > 120000)) {
    throw Error('--timeout 超出范围（500-120000 毫秒）: ' + opts.timeoutMs);
  }
  return opts;
}

// 解析凭据：只返回模式与内部值；任何错误消息都不带凭据内容。
export function resolveCredentials(env = process.env, { requireSession = false } = {}) {
  const cookieRaw = typeof env.SMOKE_COOKIE === 'string' ? env.SMOKE_COOKIE.trim() : '';
  const account = typeof env.SMOKE_ACCOUNT === 'string' ? env.SMOKE_ACCOUNT.trim() : '';
  const password = typeof env.SMOKE_PASSWORD === 'string' ? env.SMOKE_PASSWORD : '';
  const wantSession = requireSession || env.SMOKE_REQUIRE_SESSION === '1';
  if (cookieRaw) {
    if (/[\r\n]/.test(cookieRaw)) return { mode: 'invalid', requireSession: wantSession, error: 'SMOKE_COOKIE 含换行，拒绝（header 注入风险）' };
    const cookie = cookieRaw.includes('=') ? cookieRaw : SESSION_COOKIE_NAME + '=' + cookieRaw;
    return { mode: 'cookie', cookie, requireSession: wantSession };
  }
  if (account || password) {
    if (!account || !password) {
      return { mode: 'invalid', requireSession: wantSession, error: 'SMOKE_ACCOUNT 与 SMOKE_PASSWORD 必须同时提供（或改用 SMOKE_COOKIE）' };
    }
    return { mode: 'password', account, password, requireSession: wantSession };
  }
  return { mode: 'none', requireSession: wantSession };
}

function parseJsonBody(response) {
  try {
    return JSON.parse(response.bodyText);
  } catch {
    return null;
  }
}

function errorSummary(error) {
  if (!error) return 'unknown error';
  const code = error.code || (error.cause && error.cause.code);
  const name = error.name || 'Error';
  const message = String(error.message || error);
  // 只保留类型/错误码/简短原因；不带请求头或响应体（避免凭据/业务数据落日志）。
  return (code ? code + ': ' : '') + name + (message ? '（' + message.slice(0, 140) + '）' : '');
}

// 用 node:http/https 而不是全局 fetch：显式 connection: close + agent: false，
// 避免 keep-alive 连接把 smoke CLI 进程挂住（--json 输出后必须及时退出），也便于精确控制超时。
function requestSmoke({ base, timeoutMs, method = 'GET', pathname, headers = {}, body }) {
  const url = new URL(base + pathname);
  const transport = url.protocol === 'https:' ? https : http;
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const requestHeaders = { ...headers, connection: 'close' };
    if (body !== undefined) requestHeaders['content-length'] = Buffer.byteLength(body);
    const req = transport.request(url, { method, headers: requestHeaders, agent: false }, (res) => {
      const chunks = [];
      let total = 0;
      res.on('data', (chunk) => {
        if (total + chunk.length > MAX_BODY_BYTES) return;
        chunks.push(chunk);
        total += chunk.length;
      });
      res.on('end', () => {
        resolve({
          response: {
            status: res.statusCode,
            headers: res.headers,
            bodyText: Buffer.concat(chunks).toString('utf8'),
          },
          durationMs: Date.now() - started,
        });
      });
      res.on('error', reject);
    });
    req.setTimeout(timeoutMs, () => {
      const error = new Error('timeout after ' + timeoutMs + 'ms');
      error.code = 'ETIMEDOUT';
      req.destroy(error);
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function probeResult(def, { status, ok, detail, actual = null, durationMs = 0, skipped = false }) {
  return {
    id: def.id,
    title: def.title,
    method: 'GET',
    path: def.path,
    auth: def.auth,
    expected: def.expected,
    status: skipped ? 'SKIP' : ok ? 'PASS' : 'FAIL',
    ok: skipped ? null : Boolean(ok),
    skipped,
    detail: detail || '',
    actual,
    durationMs,
  };
}

function locationPath(location, base) {
  if (typeof location !== 'string' || !location.trim()) return '';
  try {
    return new URL(location, base).pathname;
  } catch {
    return '';
  }
}

function isLoginLocation(location, base) {
  const pathname = locationPath(location, base);
  return pathname === '/user-login.html' || pathname === '/login';
}

async function loginWithPassword({ base, timeoutMs, account, password }) {
  const { response, durationMs } = await requestSmoke({
    base,
    timeoutMs,
    method: 'POST',
    pathname: LOGIN_PATH,
    headers: {
      'content-type': 'application/json',
      'x-requested-with': 'fetch',
      origin: base,
      'sec-fetch-site': 'same-origin',
    },
    body: JSON.stringify({ account, password }),
  });
  const body = parseJsonBody(response);
  const code = body && typeof body.code === 'string' ? body.code : '';
  if (response.status !== 200) {
    return { ok: false, durationMs, detail: '登录失败: status=' + response.status + (code ? ' code=' + code : '') };
  }
  const rawSetCookies = response.headers['set-cookie'];
  const setCookies = Array.isArray(rawSetCookies) ? rawSetCookies : rawSetCookies ? [rawSetCookies] : [];
  const sessionPair = setCookies
    .map((item) => String(item).split(';')[0].trim())
    .find((pair) => pair.startsWith(SESSION_COOKIE_NAME + '='));
  if (!sessionPair || sessionPair === SESSION_COOKIE_NAME + '=') {
    return { ok: false, durationMs, detail: '登录返回 200 但未下发 ' + SESSION_COOKIE_NAME + ' 会话 cookie（无法执行有会话 probe）' };
  }
  return { ok: true, durationMs, cookie: sessionPair };
}

async function runProbe(def, ctx) {
  const { base, timeoutMs, sessionCookie } = ctx;
  if (def.auth === 'session' && !sessionCookie) {
    if (ctx.requireSession) {
      return probeResult(def, {
        ok: false,
        detail: '未提供 SMOKE_COOKIE 或 SMOKE_ACCOUNT/SMOKE_PASSWORD（--require-session 要求执行带会话 probe）',
      });
    }
    return probeResult(def, {
      skipped: true,
      detail: '未提供会话（SMOKE_COOKIE 或 SMOKE_ACCOUNT+SMOKE_PASSWORD）；默认跳过带会话 probe',
    });
  }
  const headers = def.auth === 'session' ? { cookie: sessionCookie } : {};
  try {
    const { response, durationMs } = await requestSmoke({ base, timeoutMs, pathname: def.path, headers });
    const status = response.status;
    const location = response.headers.location;
    const body = parseJsonBody(response);
    const code = body && typeof body.code === 'string' ? body.code : '';
    const actual = { status, ...(location !== null ? { location } : {}), ...(code ? { code } : {}) };

    if (def.id === 'health') {
      const bodyStatus = body && typeof body.status === 'string' ? body.status : '';
      const ok = status === 200;
      return probeResult(def, {
        ok,
        actual: { ...actual, ...(bodyStatus ? { bodyStatus } : {}) },
        detail: ok
          ? 'status=' + status + (bodyStatus ? ' body.status=' + bodyStatus : '')
          : '期望 200，实际 status=' + status,
        durationMs,
      });
    }
    if (def.id === 'ui-manifest-unauth' || def.id === 'views-today-unauth') {
      if (status === 401) {
        return probeResult(def, {
          ok: true,
          actual,
          detail: 'status=401' + (code ? ' code=' + code : '') + '（路由存在且被鉴权门保护，不是 404）',
          durationMs,
        });
      }
      const hint = status === 404
        ? '404（疑似路由不存在/未放行）'
        : status === 200
          ? '200（无凭证竟可访问，鉴权缺口）'
          : 'status=' + status;
      return probeResult(def, { ok: false, actual, detail: '期望 401，实际 ' + hint + (code ? ' code=' + code : ''), durationMs });
    }
    if (def.id === 'workspace-unauth') {
      if (status === 302 && isLoginLocation(location, base)) {
        return probeResult(def, {
          ok: true,
          actual,
          detail: 'status=302 Location=' + location + '（无会话走登录保护，未落到 /tomorrow.html）',
          durationMs,
        });
      }
      let detail;
      if (status === 302 && locationPath(location, base) === '/tomorrow.html') detail = '302 直接跳 /tomorrow.html（无会话绕过登录保护）';
      else if (status === 302) detail = '302 但 Location 不是登录页: ' + (location || '<缺失>');
      else if (status === 200) detail = '200（无会话直接返回页面，登录保护缺失）';
      else if (status === 404) detail = '404（/tomorrow/workspace 路由缺失）';
      else detail = '期望 302 → 登录页，实际 status=' + status + (location ? ' Location=' + location : '');
      return probeResult(def, { ok: false, actual, detail, durationMs });
    }
    if (def.id === 'workspace-session') {
      if (status === 302 && location === '/tomorrow.html') {
        return probeResult(def, {
          ok: true,
          actual,
          detail: 'status=302 Location=/tomorrow.html（相对 Location，有会话跳经典版）',
          durationMs,
        });
      }
      let detail;
      if (status === 302 && isLoginLocation(location, base)) detail = '302 仍跳登录页（会话未被接受/已过期）';
      else if (status === 302 && location && location !== '/tomorrow.html') {
        detail = /^https?:\/\//i.test(location)
          ? '302 Location 必须是相对路径 /tomorrow.html，实际为绝对 URL: ' + location
          : '302 但 Location 不是 /tomorrow.html: ' + location;
      } else if (status === 200) detail = '200（应 302 到 /tomorrow.html）';
      else if (status === 404) detail = '404（/tomorrow/workspace 路由缺失）';
      else detail = '期望 302 Location=/tomorrow.html，实际 status=' + status + (location ? ' Location=' + location : '');
      return probeResult(def, { ok: false, actual, detail, durationMs });
    }
    return probeResult(def, { ok: false, actual, detail: '未知 probe: ' + def.id, durationMs });
  } catch (error) {
    return probeResult(def, { ok: false, detail: '请求失败: ' + errorSummary(error), durationMs: 0 });
  }
}

export function summarize(probes) {
  const pass = probes.filter((p) => p.status === 'PASS').length;
  const fail = probes.filter((p) => p.status === 'FAIL').length;
  const skip = probes.filter((p) => p.status === 'SKIP').length;
  return { total: probes.length, pass, fail, skip };
}

// 主入口（可由测试直接调用；生产 CLI 传 env=process.env）。
export async function runSmoke({
  base = DEFAULT_BASE,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  requireSession = false,
  env = process.env,
  now = () => new Date(),
} = {}) {
  const normalizedBase = normalizeBase(base);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 500 || timeoutMs > 120000) {
    throw Error('timeoutMs 超出范围（500-120000）: ' + timeoutMs);
  }
  const creds = resolveCredentials(env, { requireSession });
  const report = {
    object: 'deploy-smoke',
    ok: false,
    base: normalizedBase,
    checkedAt: now().toISOString(),
    timeoutMs,
    credentials: {
      mode: creds.mode === 'password' ? 'password' : creds.mode === 'cookie' ? 'cookie' : 'none',
      provided: creds.mode === 'cookie' || creds.mode === 'password',
      requireSession: creds.requireSession,
    },
    notes: [
      '只读 GET 探测（不跟随重定向、connection: close；不使用代理/静态 mock）',
      '无凭证 probe 明确不带 Cookie；带会话 probe 才发送会话 cookie',
    ],
    probes: [],
    summary: null,
    error: null,
  };
  if (creds.mode === 'invalid') {
    report.error = creds.error || '凭据配置非法';
    report.summary = { total: 0, pass: 0, fail: 0, skip: 0 };
    return report;
  }
  let sessionCookie = creds.mode === 'cookie' ? creds.cookie : null;
  let loginProbe = null;
  if (creds.mode === 'password') {
    try {
      const login = await loginWithPassword({
        base: normalizedBase, timeoutMs, account: creds.account, password: creds.password,
      });
      if (login.ok) {
        sessionCookie = login.cookie;
        report.notes.push('凭据模式=登录（SMOKE_ACCOUNT/SMOKE_PASSWORD）：已产生 1 次会话 + audit_logs 登录审计副作用；优先使用 SMOKE_COOKIE 可避免写入');
      } else {
        report.notes.push('凭据模式=登录：登录失败，带会话 probe 将 FAIL（不打印账号/密码）');
      }
      loginProbe = login;
    } catch (error) {
      loginProbe = { ok: false, detail: '登录请求失败: ' + errorSummary(error) };
      report.notes.push('凭据模式=登录：登录请求失败（不打印账号/密码）');
    }
  } else if (creds.mode === 'cookie') {
    report.notes.push('凭据模式=已有会话 cookie（SMOKE_COOKIE）：无登录写入副作用');
  }

  const ctx = {
    base: normalizedBase,
    timeoutMs,
    sessionCookie,
    requireSession: creds.requireSession,
  };
  for (const def of PROBE_DEFS) {
    if (def.id === 'workspace-session' && creds.mode === 'password' && loginProbe && !loginProbe.ok && !ctx.sessionCookie) {
      report.probes.push(probeResult(def, { ok: false, detail: loginProbe.detail || '登录失败，无法执行带会话 probe', durationMs: loginProbe.durationMs || 0 }));
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    report.probes.push(await runProbe(def, ctx));
  }
  report.summary = summarize(report.probes);
  report.ok = report.summary.fail === 0;
  return report;
}

export function formatHumanReport(report) {
  const lines = [];
  lines.push('[deploy-smoke] base=' + report.base + ' timeout=' + report.timeoutMs + 'ms auth='
    + (report.credentials.mode === 'none' ? '无凭据（仅无凭证 probe）' : report.credentials.mode === 'cookie' ? '已有会话 cookie' : '账号登录'));
  if (report.error) lines.push('ERROR: ' + report.error);
  for (const probe of report.probes) {
    const tag = probe.status === 'PASS' ? 'PASS' : probe.status === 'SKIP' ? 'SKIP' : 'FAIL';
    lines.push(tag + ' [' + probe.id + '] ' + probe.title + ' ' + probe.method + ' ' + probe.path + ' → ' + probe.detail);
  }
  for (const note of report.notes || []) lines.push('[note] ' + note);
  lines.push('RESULT: ' + (report.ok ? 'PASS' : 'FAIL') + ' pass=' + report.summary.pass + ' fail=' + report.summary.fail + ' skip=' + report.summary.skip);
  return lines;
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  const opts = parseCli(argv);
  if (opts.help) {
    console.log(usage());
    return 0;
  }
  const base = opts.base || env.SMOKE_BASE || DEFAULT_BASE;
  const timeoutMs = opts.timeoutMs || DEFAULT_TIMEOUT_MS;
  const report = await runSmoke({
    base, timeoutMs, requireSession: opts.requireSession, env,
  });
  if (opts.json) {
    // P0-2 部署集成实测（Windows PowerShell 5.1）：隐藏部署进程按 OEM 代码页解码子进程 stdout，
    // 非 ASCII 的中文 notes/detail 会被解成乱码并破坏 JSON 解析。--json 输出必须纯 ASCII
    // （非 ASCII 字符统一 \uXXXX 转义；JSON.parse 后仍是原文），人读输出保持中文。
    const asciiJson = JSON.stringify(report).replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
    process.stdout.write(asciiJson + '\n');
  } else {
    for (const line of formatHumanReport(report)) console.log(line);
    if (report.error) console.error('[deploy-smoke] ' + report.error);
  }
  return report.ok ? 0 : 1;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main().then((code) => {
    process.exitCode = code;
  }).catch((error) => {
    console.error('[deploy-smoke] ' + (error && error.message ? error.message : String(error)));
    process.exitCode = 1;
  });
}
