// scripts/ops/deploy-smoke.test.mjs —— P0-2 真实部署 smoke 的判定逻辑验收（task-24）
//
// 生产 smoke 必须打真实 3803（不用静态 mock/代理）；本测试用本地 node:http 夹具模拟 3803 的
// 真实响应形状，验证 PASS/FAIL/SKIP/退出码/敏感信息不落输出/相对 Location/超时/参数校验。
// 夹具只存在于测试进程内；deploy-smoke.mjs 本身只做真实 HTTP 请求（node:http，源码断言见 ⑪）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_BASE,
  DEFAULT_TIMEOUT_MS,
  PROBE_DEFS,
  runSmoke,
  normalizeBase,
  parseCli,
  resolveCredentials,
  formatHumanReport,
  summarize,
} from './deploy-smoke.mjs';

const smokeScript = fileURLToPath(new URL('./deploy-smoke.mjs', import.meta.url));
const SESSION_TOKEN = 'valid-session-token-7f3a';
const ACCOUNT = 'smoke-admin';
const PASSWORD = 'smoke-pass-123';

const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('SMOKE_')));
const spawnSmoke = (args, env = {}) => spawnSync(process.execPath, [smokeScript, ...args], {
  encoding: 'utf8', env: { ...cleanEnv, ...env },
});
// 重要：夹具 HTTP server 跑在本测试进程里；对夹具发请求的 CLI 必须用异步 spawn，
// 否则 spawnSync 阻塞测试进程事件循环 → 夹具无法响应 → 死锁。
const spawnSmokeAsync = (args, env = {}) => new Promise((resolve) => {
  const child = spawn(process.execPath, [smokeScript, ...args], {
    env: { ...cleanEnv, ...env }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.on('close', (status) => resolve({ status, stdout, stderr }));
});

const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(body));
};
const redirect = (res, status, location) => {
  res.writeHead(status, { location });
  res.end();
};
const hasSession = (req) => String(req.headers.cookie || '').split(';').map((s) => s.trim())
  .includes('tomorrow_session=' + SESSION_TOKEN);

async function startFixture(t, handler) {
  const state = { requests: [], loginCalls: 0 };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      state.requests.push({
        method: req.method, url: req.url, cookie: req.headers.cookie || '', body,
      });
      try {
        handler(req, res, body, state);
      } catch {
        res.writeHead(500, { 'content-type': 'text/plain' });
        res.end('fixture error');
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return { base: 'http://127.0.0.1:' + server.address().port, state };
}

function defaultHandler(req, res, body, state) {
  if (req.method === 'GET' && req.url === '/api/health') return json(res, 200, { status: 'ok' });
  if (req.method === 'GET' && req.url === '/api/tomorrow/ui-manifest') {
    return hasSession(req) ? json(res, 200, { object: 'ui-manifest' }) : json(res, 401, { object: 'error', code: 'authn.unauthorized' });
  }
  if (req.method === 'GET' && req.url === '/api/tomorrow/views/today') {
    return hasSession(req) ? json(res, 200, { object: 'view' }) : json(res, 401, { object: 'error', code: 'authn.unauthorized' });
  }
  if (req.method === 'GET' && req.url === '/tomorrow/workspace') {
    return hasSession(req) ? redirect(res, 302, '/tomorrow.html') : redirect(res, 302, '/user-login.html?next=%2Ftomorrow%2Fworkspace');
  }
  if (req.method === 'GET' && req.url === '/tomorrow.html') return json(res, 200, { page: 'tomorrow' });
  if (req.method === 'POST' && req.url === '/api/auth/login/password') {
    state.loginCalls += 1;
    let data = {};
    try { data = JSON.parse(body); } catch { /* 非法 JSON → 走失败分支 */ }
    if (data.account === ACCOUNT && data.password === PASSWORD) {
      return json(res, 200, { ok: true, ownerId: 'own-smoke', username: ACCOUNT }, {
        'set-cookie': 'tomorrow_session=' + SESSION_TOKEN + '; Path=/; HttpOnly; SameSite=Lax',
      });
    }
    return json(res, 401, { ok: false, code: 'PASSWORD_WRONG' });
  }
  return json(res, 404, { object: 'error', code: 'not_found' });
}

const statusOf = (report) => Object.fromEntries(report.probes.map((p) => [p.id, p.status]));
const probeOf = (report, id) => report.probes.find((p) => p.id === id);

test('① 无凭据 smoke：4 条无凭证 probe PASS、带会话 probe SKIP；exit 0；无凭证请求不带 Cookie', async (t) => {
  const { base, state } = await startFixture(t, defaultHandler);
  const report = await runSmoke({ base, env: {} });
  assert.equal(report.ok, true, JSON.stringify(report.probes));
  assert.deepEqual(statusOf(report), {
    health: 'PASS',
    'ui-manifest-unauth': 'PASS',
    'views-today-unauth': 'PASS',
    'workspace-unauth': 'PASS',
    'workspace-session': 'SKIP',
  });
  assert.deepEqual(report.summary, { total: 5, pass: 4, fail: 0, skip: 1 });
  assert.equal(report.credentials.mode, 'none');
  const workspaceCalls = state.requests.filter((r) => r.url === '/tomorrow/workspace');
  assert.equal(workspaceCalls.length, 1, '无凭据时只跑无会话 workspace probe；带会话 probe 跳过不发请求');
  assert.equal(workspaceCalls.every((r) => r.cookie === ''), true, '无凭据时所有请求都不得带 Cookie');
  const apiCalls = state.requests.filter((r) => r.url.startsWith('/api/tomorrow/'));
  assert.equal(apiCalls.length, 2);
  assert.equal(apiCalls.every((r) => r.cookie === ''), true, '无凭证 API probe 不得带 Cookie');
  // 默认 base / 超时常量可用。
  assert.equal(DEFAULT_BASE, 'http://127.0.0.1:3803');
  assert.equal(DEFAULT_TIMEOUT_MS, 10000);
});

test('② 失败判定：health 非 200、ui-manifest 404、views 无鉴权 200、workspace 无会话直跳 /tomorrow.html → 全部点名 FAIL', async (t) => {
  const { base } = await startFixture(t, (req, res) => {
    if (req.url === '/api/health') return json(res, 503, { status: 'degraded' });
    if (req.url === '/api/tomorrow/ui-manifest') return json(res, 404, { object: 'error', code: 'authn.route_unavailable' });
    if (req.url === '/api/tomorrow/views/today') return json(res, 200, { object: 'view' });
    if (req.url === '/tomorrow/workspace') return redirect(res, 302, '/tomorrow.html');
    return json(res, 404, {});
  });
  const report = await runSmoke({ base, env: {} });
  assert.equal(report.ok, false);
  assert.deepEqual(report.summary, { total: 5, pass: 0, fail: 4, skip: 1 });
  assert.match(probeOf(report, 'health').detail, /期望 200，实际 status=503/);
  assert.match(probeOf(report, 'ui-manifest-unauth').detail, /404（疑似路由不存在/);
  assert.match(probeOf(report, 'views-today-unauth').detail, /200（无凭证竟可访问，鉴权缺口）/);
  assert.match(probeOf(report, 'workspace-unauth').detail, /无会话绕过登录保护/);
  // CLI 退出码：失败必须非零，--json 输出可解析且 ok=false。
  const cli = await spawnSmokeAsync(['--json', '--base', base]);
  assert.equal(cli.status, 1, cli.stdout + cli.stderr);
  const parsed = JSON.parse(cli.stdout.trim());
  assert.ok(/^[\x00-\x7F]*$/.test(cli.stdout), '--json 输出必须纯 ASCII（Windows PowerShell 5.1 部署集成不因中文乱码解析失败）');
  assert.equal(parsed.ok, false);
  assert.equal(parsed.summary.fail, 4);
});

test('③ SMOKE_COOKIE 会话：workspace-session 302 相对 /tomorrow.html → PASS；5 条全过；凭据不落输出', async (t) => {
  const { base, state } = await startFixture(t, defaultHandler);
  // 只给 token 不带 cookie 名：smoke 自动补 tomorrow_session= 前缀。
  const report = await runSmoke({ base, env: { SMOKE_COOKIE: SESSION_TOKEN } });
  assert.equal(report.ok, true, JSON.stringify(report.probes));
  assert.deepEqual(statusOf(report), {
    health: 'PASS',
    'ui-manifest-unauth': 'PASS',
    'views-today-unauth': 'PASS',
    'workspace-unauth': 'PASS',
    'workspace-session': 'PASS',
  });
  assert.match(probeOf(report, 'workspace-session').detail, /status=302 Location=\/tomorrow\.html（相对 Location/);
  assert.deepEqual(report.summary, { total: 5, pass: 5, fail: 0, skip: 0 });
  assert.equal(report.credentials.mode, 'cookie');
  const workspaceCalls = state.requests.filter((r) => r.url === '/tomorrow/workspace');
  assert.equal(workspaceCalls[0].cookie, '', '无会话 probe 仍不带 Cookie');
  assert.match(workspaceCalls[1].cookie, /^tomorrow_session=valid-session-token/);
  // 凭据/会话值绝不进入 JSON 或人类输出。
  const text = JSON.stringify(report) + formatHumanReport(report).join('\n');
  assert.equal(text.includes(SESSION_TOKEN), false, '报告不得包含会话 token');
  const cli = await spawnSmokeAsync(['--json', '--base', base], { SMOKE_COOKIE: SESSION_TOKEN });
  assert.equal(cli.status, 0, cli.stdout + cli.stderr);
  assert.equal(cli.stdout.includes(SESSION_TOKEN), false);
  assert.equal(cli.stderr.includes(SESSION_TOKEN), false);
  assert.equal(JSON.parse(cli.stdout.trim()).ok, true);
});

test('④ SMOKE_ACCOUNT/SMOKE_PASSWORD：登录换取会话并 PASS；记录会话+审计副作用；账号/密码/token 不落输出', async (t) => {
  const { base, state } = await startFixture(t, defaultHandler);
  const env = { SMOKE_ACCOUNT: ACCOUNT, SMOKE_PASSWORD: PASSWORD };
  const report = await runSmoke({ base, env });
  assert.equal(report.ok, true, JSON.stringify(report.probes));
  assert.deepEqual(statusOf(report), {
    health: 'PASS',
    'ui-manifest-unauth': 'PASS',
    'views-today-unauth': 'PASS',
    'workspace-unauth': 'PASS',
    'workspace-session': 'PASS',
  });
  assert.equal(report.credentials.mode, 'password');
  assert.equal(state.loginCalls, 1);
  assert.ok(report.notes.some((n) => /副作用/.test(n)), '登录模式必须在 notes 里说明会话/审计副作用');
  const loginCall = state.requests.find((r) => r.url === '/api/auth/login/password');
  assert.equal(loginCall.method, 'POST');
  const text = JSON.stringify(report) + formatHumanReport(report).join('\n');
  for (const secret of [PASSWORD, ACCOUNT, SESSION_TOKEN]) {
    assert.equal(text.includes(secret), false, '报告不得包含凭据/会话值: ' + secret);
  }
  const cli = await spawnSmokeAsync(['--json', '--base', base], env);
  assert.equal(cli.status, 0, cli.stdout + cli.stderr);
  const raw = cli.stdout + cli.stderr;
  for (const secret of [PASSWORD, ACCOUNT, SESSION_TOKEN]) {
    assert.equal(raw.includes(secret), false, 'CLI 输出不得包含凭据/会话值: ' + secret);
  }
  assert.equal(JSON.parse(cli.stdout.trim()).ok, true);
});

test('⑤ 登录失败/凭据配置非法：fail-closed、带错误码但不泄露密码；SMOKE_COOKIE 换行拒绝', async (t) => {
  const { base, state } = await startFixture(t, defaultHandler);
  const wrong = 'wrong-password-9f2c';
  const report = await runSmoke({ base, env: { SMOKE_ACCOUNT: ACCOUNT, SMOKE_PASSWORD: wrong } });
  assert.equal(report.ok, false);
  assert.equal(state.loginCalls, 1);
  assert.equal(probeOf(report, 'workspace-session').status, 'FAIL');
  assert.match(probeOf(report, 'workspace-session').detail, /登录失败: status=401 code=PASSWORD_WRONG/);
  assert.equal(JSON.stringify(report).includes(wrong), false, '失败详情不得包含密码');
  // 只给账号不给密码 / 只给密码不给账号 → 配置错误，不发起任何探测。
  for (const env of [{ SMOKE_ACCOUNT: ACCOUNT }, { SMOKE_PASSWORD: PASSWORD }]) {
    const invalid = await runSmoke({ base, env });
    assert.equal(invalid.ok, false);
    assert.match(invalid.error, /SMOKE_ACCOUNT 与 SMOKE_PASSWORD 必须同时提供/);
    assert.equal(invalid.probes.length, 0);
    assert.equal(JSON.stringify(invalid).includes(PASSWORD), false);
  }
  const newline = await runSmoke({ base, env: { SMOKE_COOKIE: 'tomorrow_session=x\r\nx-injected: 1' } });
  assert.equal(newline.ok, false);
  assert.match(newline.error, /含换行/);
  assert.equal(newline.probes.length, 0);
  assert.equal(JSON.stringify(newline).includes('x-injected'), false);
  // resolveCredentials 纯函数：优先级 cookie > account/password；错误消息不带值。
  assert.equal(resolveCredentials({ SMOKE_COOKIE: 'a=b', SMOKE_ACCOUNT: 'u', SMOKE_PASSWORD: 'p' }).mode, 'cookie');
  assert.equal(resolveCredentials({ SMOKE_COOKIE: 'raw-token' }).cookie, 'tomorrow_session=raw-token');
  assert.equal(resolveCredentials({ SMOKE_REQUIRE_SESSION: '1' }).requireSession, true);
});

test('⑥ 相对 Location 强约束：有会话跳绝对 URL/登录页/200 均 FAIL；无会话允许同源绝对登录 URL', async (t) => {
  const absolute = await startFixture(t, (req, res) => {
    if (req.url === '/api/health') return json(res, 200, { status: 'ok' });
    if (req.url === '/api/tomorrow/ui-manifest') return json(res, 401, { object: 'error', code: 'authn.unauthorized' });
    if (req.url === '/api/tomorrow/views/today') return json(res, 401, { object: 'error', code: 'authn.unauthorized' });
    if (req.url === '/tomorrow/workspace') {
      if (hasSession(req)) return redirect(res, 302, 'http://' + req.headers.host + '/tomorrow.html');
      return redirect(res, 302, '/user-login.html?next=%2Ftomorrow%2Fworkspace');
    }
    return json(res, 404, {});
  });
  const absReport = await runSmoke({ base: absolute.base, env: { SMOKE_COOKIE: SESSION_TOKEN } });
  assert.equal(absReport.ok, false);
  assert.match(probeOf(absReport, 'workspace-session').detail, /必须相对路径|必须是相对路径/);
  // 会话未被接受 → 仍跳登录页：FAIL。
  const loginLoop = await startFixture(t, (req, res) => {
    if (req.url === '/api/health') return json(res, 200, { status: 'ok' });
    if (req.url === '/api/tomorrow/ui-manifest') return json(res, 401, { object: 'error', code: 'authn.unauthorized' });
    if (req.url === '/api/tomorrow/views/today') return json(res, 401, { object: 'error', code: 'authn.unauthorized' });
    if (req.url === '/tomorrow/workspace') return redirect(res, 302, '/user-login.html?next=%2Ftomorrow%2Fworkspace');
    return json(res, 404, {});
  });
  const loopReport = await runSmoke({ base: loginLoop.base, env: { SMOKE_COOKIE: SESSION_TOKEN } });
  assert.equal(loopReport.ok, false);
  assert.match(probeOf(loopReport, 'workspace-session').detail, /仍跳登录页/);
  // 无会话登录保护：Location 允许同源绝对 URL（middleware 可能生成绝对登录地址）。
  const absLogin = await startFixture(t, (req, res) => {
    if (req.url === '/api/health') return json(res, 200, { status: 'ok' });
    if (req.url === '/api/tomorrow/ui-manifest') return json(res, 401, { object: 'error', code: 'authn.unauthorized' });
    if (req.url === '/api/tomorrow/views/today') return json(res, 401, { object: 'error', code: 'authn.unauthorized' });
    if (req.url === '/tomorrow/workspace') return redirect(res, 302, 'http://' + req.headers.host + '/user-login.html?next=%2Ftomorrow%2Fworkspace');
    return json(res, 404, {});
  });
  const absLoginReport = await runSmoke({ base: absLogin.base, env: {} });
  assert.equal(probeOf(absLoginReport, 'workspace-unauth').status, 'PASS');
});

test('⑦ --require-session / SMOKE_REQUIRE_SESSION=1：无会话时 FAIL 而非 SKIP；有会话时 PASS', async (t) => {
  const { base } = await startFixture(t, defaultHandler);
  const required = await runSmoke({ base, env: {}, requireSession: true });
  assert.equal(required.ok, false);
  assert.equal(probeOf(required, 'workspace-session').status, 'FAIL');
  assert.match(probeOf(required, 'workspace-session').detail, /--require-session 要求/);
  assert.deepEqual(required.summary, { total: 5, pass: 4, fail: 1, skip: 0 });
  const envRequired = await runSmoke({ base, env: { SMOKE_REQUIRE_SESSION: '1' } });
  assert.equal(envRequired.ok, false);
  assert.equal(probeOf(envRequired, 'workspace-session').status, 'FAIL');
  const withCookie = await runSmoke({ base, env: { SMOKE_COOKIE: SESSION_TOKEN }, requireSession: true });
  assert.equal(withCookie.ok, true);
  const cli = await spawnSmokeAsync(['--json', '--base', base, '--require-session']);
  assert.equal(cli.status, 1, cli.stdout + cli.stderr);
  assert.equal(JSON.parse(cli.stdout.trim()).credentials.requireSession, true);
});

test('⑧ 参数校验与 --help：--base 只接受 origin（拒绝路径/内嵌凭据）；timeout 范围；未知参数拒绝', () => {
  assert.equal(normalizeBase('http://127.0.0.1:3803/'), 'http://127.0.0.1:3803');
  assert.equal(normalizeBase('https://example.test:8443'), 'https://example.test:8443');
  for (const bad of ['', 'not a url', 'ftp://host', 'http://user:pass@host', 'http://host/path', 'http://host/?q=1']) {
    assert.throws(() => normalizeBase(bad), /--base/, bad + ' 必须拒绝');
  }
  assert.deepEqual(parseCli(['--base', 'http://127.0.0.1:3803', '--timeout', '5000', '--json', '--require-session']), {
    base: 'http://127.0.0.1:3803', timeoutMs: 5000, json: true, requireSession: true, help: false,
  });
  assert.equal(parseCli(['--base=http://x:1', '--timeout=500']).base, 'http://x:1');
  for (const badArgs of [['--timeout', 'abc'], ['--timeout', '100'], ['--timeout', '999999'], ['--base'], ['--timeout'], ['--what']]) {
    assert.throws(() => parseCli(badArgs), /--(?:timeout|base)|未知参数/, JSON.stringify(badArgs));
  }
  const help = spawnSmoke(['--help']);
  assert.equal(help.status, 0, help.stdout + help.stderr);
  assert.match(help.stdout, /--base/);
  assert.match(help.stdout, /--require-session/);
  assert.match(help.stdout, /SMOKE_COOKIE/);
  assert.match(help.stdout, /SMOKE_ACCOUNT/);
});

test('⑨ CLI 输出：人类模式含 PASS/SKIP/RESULT；--json 为单行合法 JSON；不泄露凭据', async (t) => {
  const { base } = await startFixture(t, defaultHandler);
  const human = await spawnSmokeAsync(['--base', base]);
  assert.equal(human.status, 0, human.stdout + human.stderr);
  assert.match(human.stdout, /PASS \[health\]/);
  assert.match(human.stdout, /PASS \[ui-manifest-unauth\]/);
  assert.match(human.stdout, /SKIP \[workspace-session\]/);
  assert.match(human.stdout, /RESULT: PASS pass=4 fail=0 skip=1/);
  assert.equal(human.stderr.trim(), '');
  const jsonRun = await spawnSmokeAsync(['--base', base, '--json']);
  assert.equal(jsonRun.status, 0, jsonRun.stdout + jsonRun.stderr);
  const lines = jsonRun.stdout.trim().split(/\r?\n/);
  assert.equal(lines.length, 1, '--json 只输出一行 JSON');
  const parsed = JSON.parse(lines[0]);
  assert.equal(parsed.object, 'deploy-smoke');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.summary.pass, 4);
  assert.equal(parsed.summary.skip, 1);
  assert.equal(jsonRun.stdout.includes('PASS ['), false);
});

test('⑩ 超时：慢响应按 --timeout 失败（不挂死）；其余 probe 继续', async (t) => {
  const { base } = await startFixture(t, (req, res) => {
    if (req.url === '/api/health') {
      setTimeout(() => json(res, 200, { status: 'ok' }), 650);
      return undefined;
    }
    if (req.url === '/api/tomorrow/ui-manifest') return json(res, 401, { object: 'error', code: 'authn.unauthorized' });
    if (req.url === '/api/tomorrow/views/today') return json(res, 401, { object: 'error', code: 'authn.unauthorized' });
    if (req.url === '/tomorrow/workspace') return redirect(res, 302, '/user-login.html?next=%2Ftomorrow%2Fworkspace');
    return json(res, 404, {});
  });
  const report = await runSmoke({ base, env: {}, timeoutMs: 500 });
  assert.equal(report.ok, false);
  assert.equal(probeOf(report, 'health').status, 'FAIL');
  assert.match(probeOf(report, 'health').detail, /请求失败/);
  assert.equal(probeOf(report, 'ui-manifest-unauth').status, 'PASS', '单个 probe 超时不应影响其它 probe 判定');
  assert.equal(report.summary.fail, 1);
});

test('⑪ 源码边界：只做真实 HTTP（node:http、不跟随重定向），不读写 .env.local、不启静态 mock/代理；5 个 probe 与契约一致', () => {
  const src = fs.readFileSync(smokeScript, 'utf8');
  assert.match(src, /transport\.request\(url/);
  assert.match(src, /connection: 'close'/);
  assert.match(src, /agent: false/);
  assert.equal(/readFileSync|readFile\(/.test(src), false, 'smoke 不得读取 .env.local 等本地文件');
  assert.equal(/createServer\(/.test(src), false, 'smoke 本身不得起本地 mock 服务');
  assert.deepEqual(PROBE_DEFS.map((p) => p.id), [
    'health', 'ui-manifest-unauth', 'views-today-unauth', 'workspace-unauth', 'workspace-session',
  ]);
  assert.equal(PROBE_DEFS.find((p) => p.id === 'ui-manifest-unauth').expected, '401（不是 404）');
  assert.equal(PROBE_DEFS.find((p) => p.id === 'views-today-unauth').expected, '401（不是 404）');
  // summarize 纯函数。
  assert.deepEqual(summarize([
    { status: 'PASS' }, { status: 'FAIL' }, { status: 'SKIP' }, { status: 'PASS' },
  ]), { total: 4, pass: 2, fail: 1, skip: 1 });
});
