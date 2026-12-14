// open-accounts-20261214.test.mjs —— P0-6：批量开号脚本测试。
//   ① dry-run 完全离线：只校验/预演，不发请求、不写凭证文件、输出不含密码；参数护栏（非回环/缺 base/缺凭据）先拒绝。
//   ② 端到端：测试内起一个仅监听 127.0.0.1 的临时 HTTP 服务，直接挂真实路由（authn login + admin users），
//      后端是临时 authn.sqlite；脚本通过真实 HTTP 登录拿 cookie → admin API 开号 → 再跑一次得到 exists；
//      创建出的账号（含随机生成密码）能登录；输出摘要不含任何密码；生成的密码写入 --credentials-out。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./open-accounts-20261214.mjs', import.meta.url));
const ADMIN_USER = 'ops-admin-fixture';
const ADMIN_PASS = 'synthetic-admin-pass-0123';
const FIXED_PASS = 'synthetic-member-pass-1';

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'open-accounts-test-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  return dir;
}
function runSync(args, env = {}) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8', timeout: 30000, windowsHide: true,
    env: { ...process.env, TOMORROW_ADMIN_PASS: '', TOMORROW_ADMIN_USER: '', ...env },
  });
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}
function runAsync(args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], {
      windowsHide: true,
      env: { ...process.env, TOMORROW_ADMIN_USER: '', TOMORROW_ADMIN_PASS: '', ...env },
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

test('dry-run 离线预演 + 密码不落输出 + 参数护栏（缺 base/非回环/缺管理员凭据/生成密码需 credentials-out）', (t) => {
  const dir = tmp(t);
  const listFile = path.join(dir, 'accounts.json');
  fs.writeFileSync(listFile, JSON.stringify([
    { username: 'Alice', password: FIXED_PASS, role: 'user' },
    { username: 'bob' }, // 生成密码
  ]));
  const credsFile = path.join(dir, 'generated.json');

  // 未提供 --credentials-out 且 bob 无密码 → 先拒绝（不进入预演/不落任何文件）
  const noCreds = runSync(['--file', listFile, '--dry-run', '--json']);
  assert.equal(noCreds.status, 2, noCreds.stderr);
  assert.match(noCreds.stderr, /credentials-out/);

  // 正常 dry-run：不联网、不写凭证文件、不回显密码
  const dry = runSync(['--file', listFile, '--credentials-out', credsFile, '--dry-run', '--json']);
  assert.equal(dry.status, 0, dry.stderr);
  const out = JSON.parse(dry.stdout);
  assert.equal(out.ok, true);
  assert.equal(out.dryRun, true);
  assert.equal(out.total, 2);
  assert.equal(out.wouldCreate, 2);
  assert.equal(out.created, 0);
  assert.deepEqual(out.results.map((r) => [r.username, r.role, r.status, r.passwordSource]), [
    ['alice', 'user', 'would_create', 'provided'],
    ['bob', 'user', 'would_create', 'generated'],
  ]);
  assert.equal(fs.existsSync(credsFile), false, 'dry-run 不写凭证文件');
  assert.equal((dry.stdout + dry.stderr).includes(FIXED_PASS), false, 'dry-run 输出不得包含密码');

  // 非法条目：role 非法 / 归一后重名 → 逐条 error，退出码 1，但仍不泄露密码
  const badFile = path.join(dir, 'bad.json');
  fs.writeFileSync(badFile, JSON.stringify([
    { username: 'carol', password: FIXED_PASS, role: 'superuser' },
    { username: 'Alice', password: FIXED_PASS },
    { username: 'alice', password: FIXED_PASS },
    { username: 'x', password: 'short' },
  ]));
  const bad = runSync(['--file', badFile, '--dry-run', '--json']);
  assert.equal(bad.status, 1);
  const badOut = JSON.parse(bad.stdout);
  assert.equal(badOut.errors, 3); // carol(role) + 第二个 alice(重名) + x(密码太短)
  assert.equal(badOut.wouldCreate, 1); // 第一个 Alice 合法
  assert.equal(badOut.results.filter((r) => r.status === 'error').length, 3);
  assert.ok(badOut.results.filter((r) => r.status === 'error').every((r) => r.code === 'invalid_input'));
  assert.equal((bad.stdout + bad.stderr).includes(FIXED_PASS), false);

  // 真实运行护栏：没有 --base / 非回环 / 缺管理员凭据 都必须先拒绝（不会发起网络请求）
  const noBase = runSync(['--file', listFile, '--credentials-out', path.join(dir, 'c2.json'), '--json'], { TOMORROW_ADMIN_USER: ADMIN_USER, TOMORROW_ADMIN_PASS: ADMIN_PASS });
  assert.equal(noBase.status, 2, noBase.stderr);
  assert.match(noBase.stderr, /必须显式指定 --base/);
  assert.equal(noBase.stdout.includes('3803'), false, '不应默认指向 3803');

  const nonLoop = runSync(['--file', listFile, '--credentials-out', path.join(dir, 'c3.json'), '--base', 'http://192.0.2.1:9', '--json'], { TOMORROW_ADMIN_USER: ADMIN_USER, TOMORROW_ADMIN_PASS: ADMIN_PASS });
  assert.equal(nonLoop.status, 2, nonLoop.stderr);
  assert.match(nonLoop.stderr, /默认只允许回环地址/);

  const noAdmin = runSync(['--file', listFile, '--credentials-out', path.join(dir, 'c4.json'), '--base', 'http://127.0.0.1:9', '--json']);
  assert.equal(noAdmin.status, 2, noAdmin.stderr);
  assert.match(noAdmin.stderr, /缺少管理员凭据/);
});

test('端到端（本地临时 HTTP 实例 + 临时 authn DB）：真实登录拿 cookie → 开号 → 重复跑 exists → 新号可登录 → 输出不含密码', async (t) => {
  const dir = tmp(t);
  // 临时数据/authn 库，仅在本次测试进程内；路由直接读 process.env。
  const previous = {};
  const env = {
    STORE_DATA_DIR: dir,
    TOMORROW_AUTHN_ENABLED: '1',
    TOMORROW_AUTHN_DB: path.join(dir, 'authn.sqlite'),
    TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK: '1',
    TOMORROW_AUTHN_ORIGIN: '',
    TOMORROW_PUBLIC_ORIGIN: '',
    BOOTSTRAP_ADMIN_USERNAME: ADMIN_USER,
  };
  for (const [key, value] of Object.entries(env)) { previous[key] = process.env[key]; process.env[key] = value; }
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  });

  const { provisionAccount, ensureBootstrapAdmin, loginAccount } = await import('../server/tomorrow/authn/index.js');
  const { accountByOwnerId, withAuthDatabase } = await import('../server/tomorrow/authn/store.js');
  const provision = await provisionAccount({ username: ADMIN_USER, password: ADMIN_PASS }, { env: process.env });
  assert.equal(provision.ok, true);
  assert.equal(ensureBootstrapAdmin(process.env).ok, true, '临时管理员应提升为 admin');
  const loginRoute = await import('../app/api/tomorrow/authn/login/route.js');
  const adminRoute = await import('../app/api/admin/users/route.js');

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://' + (req.headers.host || '127.0.0.1'));
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (Array.isArray(value)) { for (const v of value) headers.append(key, v); } else if (value !== undefined) headers.set(key, value);
      }
      const request = new Request(url.toString(), { method: req.method, headers, ...(req.method === 'GET' || req.method === 'HEAD' ? {} : { body }) });
      let response;
      if (req.method === 'POST' && url.pathname === '/api/tomorrow/authn/login') response = await loginRoute.POST(request);
      else if (url.pathname === '/api/admin/users' && req.method === 'GET') response = await adminRoute.GET(request);
      else if (url.pathname === '/api/admin/users' && req.method === 'POST') response = await adminRoute.POST(request);
      else response = Response.json({ ok: false, code: 'test.not_found' }, { status: 404 });
      res.statusCode = response.status;
      const cookies = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [response.headers.get('set-cookie')].filter(Boolean);
      for (const [key, value] of response.headers) {
        if (key.toLowerCase() === 'set-cookie') continue;
        res.setHeader(key, value);
      }
      if (cookies.length) res.setHeader('set-cookie', cookies);
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      res.statusCode = 500;
      res.end(JSON.stringify({ ok: false, code: 'test.server_error', message: String(error && error.message) }));
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const port = server.address().port;
  const base = 'http://127.0.0.1:' + port;

  const listFile = path.join(dir, 'accounts.json');
  fs.writeFileSync(listFile, JSON.stringify([
    { username: 'MemberOne', password: FIXED_PASS, role: 'user' },
    { username: 'member-two' }, // 随机生成密码
    { username: 'ops-helper', password: 'synthetic-helper-pass-9', role: 'admin', displayName: '运维小助手' },
  ]));
  const credsFile = path.join(dir, 'generated.json');
  const scriptEnv = { TOMORROW_ADMIN_USER: ADMIN_USER, TOMORROW_ADMIN_PASS: ADMIN_PASS };

  const first = await runAsync(['--base', base, '--file', listFile, '--credentials-out', credsFile, '--json'], scriptEnv);
  assert.equal(first.status, 0, first.stderr + first.stdout);
  const firstOut = JSON.parse(first.stdout);
  assert.equal(firstOut.ok, true);
  assert.equal(firstOut.created, 3);
  assert.equal(firstOut.exists, 0);
  assert.equal(firstOut.errors, 0);
  assert.deepEqual(firstOut.results.map((r) => [r.username, r.role, r.status]), [
    ['memberone', 'user', 'created'],
    ['member-two', 'user', 'created'],
    ['ops-helper', 'admin', 'created'],
  ]);
  assert.ok(firstOut.results[0].ownerId.startsWith('own-'));
  assert.equal(firstOut.results[2].displayName, '运维小助手');
  // 输出与错误流不得出现任何明文密码
  const combined = first.stdout + first.stderr;
  assert.equal(combined.includes(FIXED_PASS), false, '脚本输出不得含固定密码');
  assert.equal(combined.includes('synthetic-helper-pass-9'), false, '脚本输出不得含管理员新号密码');
  assert.equal(combined.includes(ADMIN_PASS), false, '脚本输出不得含管理员会话密码');

  // 随机生成的密码只写入 --credentials-out（内容有且只有生成的那一个账号）
  const generated = JSON.parse(fs.readFileSync(credsFile, 'utf8'));
  assert.equal(generated.length, 1);
  assert.equal(generated[0].username, 'member-two');
  assert.equal(generated[0].role, 'user');
  assert.ok(Buffer.byteLength(generated[0].password) >= 8);
  assert.equal(combined.includes(generated[0].password), false, '生成的密码也不得打印');

  // 打开的新号真的能登录（固定密码 + 生成密码 + admin 角色）
  for (const [username, password] of [['memberone', FIXED_PASS], ['member-two', generated[0].password], ['ops-helper', 'synthetic-helper-pass-9']]) {
    const account = await loginAccount({ username, password }, { env: process.env });
    assert.equal(account.ok, true, username + ' 应能登录');
    assert.equal(account.username, username);
  }
  const helper = await loginAccount({ username: 'ops-helper', password: 'synthetic-helper-pass-9' }, { env: process.env });
  assert.equal(helper.ok, true);
  const helperRow = withAuthDatabase(process.env, (db) => accountByOwnerId(db, helper.ownerId), { readOnly: true });
  assert.equal(helperRow.role, 'admin', 'role=admin 应落到账号表');
  assert.equal(helperRow.display_name, '运维小助手');

  // 幂等：再跑一次 → 全部 exists，不重复建/不覆盖密码/不再写凭证文件
  const credsFile2 = path.join(dir, 'generated-second-run.json');
  const second = await runAsync(['--base', base, '--file', listFile, '--credentials-out', credsFile2, '--json'], scriptEnv);
  assert.equal(second.status, 0, second.stderr + second.stdout);
  const secondOut = JSON.parse(second.stdout);
  assert.equal(secondOut.created, 0);
  assert.equal(secondOut.exists, 3);
  assert.equal(secondOut.errors, 0);
  assert.equal(second.stderr.includes(FIXED_PASS), false);
  assert.equal(fs.existsSync(credsFile2), false, '没有新建账号时不应写生成的密码文件');
});
