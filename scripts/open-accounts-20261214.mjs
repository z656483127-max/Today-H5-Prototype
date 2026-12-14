#!/usr/bin/env node
// 工作域第二轮 · P0-6 内测运维：批量开号脚本（2026-12-14）
//
// 走现有 admin API（不是直接改库）：
//   1) POST {base}/api/tomorrow/authn/login  {username: TOMORROW_ADMIN_USER, password: TOMORROW_ADMIN_PASS}
//      → 取 Set-Cookie: tomorrow_session=...（管理员会话，只在内存里，不落盘/不打印）
//   2) GET  {base}/api/admin/users?page=1&pageSize=1  → 预检管理员权限（失败立即停，不逐号报错）
//   3) POST {base}/api/admin/users {username, password, role?, displayName?}（带同源 fetch 标记 + cookie）
//      成功 → created；409 admin.account_exists → exists（脚本幂等，可重复跑补开失败的号）；其他 → error 摘要。
//
// 输入（二选一或同时）：--file <list.json> 和/或 多个 --user <username>（配 --role user|admin，默认 user）。
//   list.json 形状：[{username, password?, role?, displayName?}, ...] 或 {accounts:[...]}。
//   password 省略 → 随机生成（24 字符）；生成的密码只写 --credentials-out 指定的本地文件（尽力 0600，不打印）。
//   dry-run 完全离线：只解析+校验+打印将创建清单，不发任何网络请求、不写凭证文件。
//
// 安全护栏：
//   · 绝不默认连 3803：真实运行必须显式 --base；且默认只允许回环地址（localhost/127.0.0.1/::1），
//     非回环需显式 --allow-non-loopback（内测部署后可交给运维显式使用）。
//   · 管理员密码只从环境变量 TOMORROW_ADMIN_PASS 读（不接受命令行参数，避免进 shell 历史/进程列表）。
//   · 输出摘要不含任何密码；错误信息只含 code/message。
//   · --credentials-out 不得位于 C:\todaycap 生产目录内；已存在则拒绝覆盖。
//
// 用法：
//   $env:TOMORROW_ADMIN_USER='admin'; $env:TOMORROW_ADMIN_PASS='...'
//   node scripts/open-accounts-20261214.mjs --base http://127.0.0.1:<临时端口> --file accounts.json --json
//   node scripts/open-accounts-20261214.mjs --file accounts.json --dry-run
//   node scripts/open-accounts-20261214.mjs --base http://127.0.0.1:3803 --user alice --user bob --role user
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

const PRODUCTION_DIR = path.resolve('C:\\todaycap');
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const ROLES = new Set(['user', 'admin']);

function usage() {
  return [
    '用法:',
    '  node scripts/open-accounts-20261214.mjs --file <名单.json> [--base http://127.0.0.1:<port>] [--dry-run] [--json]',
    '                                        [--credentials-out <生成密码保存文件>] [--allow-non-loopback]',
    '  node scripts/open-accounts-20261214.mjs --user <name> [--user <name> ...] [--role user|admin] [--base ...] [--dry-run]',
    '',
    '  --file <path>             JSON 名单：[{username, password?, role?, displayName?}, ...] 或 {accounts:[...]}',
    '  --user <username>         命令行追加一个账号（可重复）；其密码随机生成，需 --credentials-out',
    '  --role <user|admin>       --user 的默认角色（默认 user）',
    '  --base <url>              目标实例 origin（真实运行必填；如 http://127.0.0.1:3917；默认只允许回环地址）',
    '  --allow-non-loopback      允许 --base 指向非回环地址（运维显式使用；请自行确认不是误连生产）',
    '  --dry-run                 离线预演：不登录、不发请求、不写任何文件',
    '  --credentials-out <file>  仅把本脚本“生成”的密码写入该本地文件（0600；不打印密码；已存在则拒绝）',
    '  --admin-user <name>       管理员账号（默认读环境变量 TOMORROW_ADMIN_USER）',
    '  --json                    只输出 JSON 摘要',
    '  --help, -h                显示本帮助',
    '',
    '环境变量：TOMORROW_ADMIN_USER / TOMORROW_ADMIN_PASS（真实运行的管理员会话凭据；PASS 不接受命令行传入）',
  ].join('\n');
}

function fail(message, code = 2) {
  const error = new Error(message);
  error.exitCode = code;
  throw error;
}
function fold(value) {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}
function within(root, target) {
  const rel = path.relative(fold(root), fold(target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function parseArgs(argv) {
  const opts = { file: null, users: [], role: 'user', base: null, allowNonLoopback: false, dryRun: false, credentialsOut: null, adminUser: null, json: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const take = () => {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) fail('参数 ' + arg + ' 缺少值\n\n' + usage(), 2);
      i += 1;
      return value;
    };
    if (arg === '--file') opts.file = take();
    else if (arg === '--user') opts.users.push(take());
    else if (arg === '--role') opts.role = take();
    else if (arg === '--base') opts.base = take();
    else if (arg === '--allow-non-loopback') opts.allowNonLoopback = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--credentials-out') opts.credentialsOut = take();
    else if (arg === '--admin-user') opts.adminUser = take();
    else if (arg === '--json') opts.json = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else fail('未知参数: ' + arg + '\n\n' + usage(), 2);
  }
  return opts;
}

// 与 server/tomorrow/authn/config.js 同口径（只做本地预校验；最终以 admin API 为准）。
function normalizeUsername(username) {
  if (typeof username !== 'string') return '';
  const normalized = username.trim().normalize('NFC').toLowerCase();
  return normalized && Buffer.byteLength(normalized) <= 128 && !/\p{C}/u.test(normalized) ? normalized : '';
}
function validPassword(password) {
  if (typeof password !== 'string') return false;
  const length = Buffer.byteLength(password);
  return length >= 8 && length <= 72;
}
function generatePassword() {
  // 24 个 base64url 字符（18 字节熵 = 144 bit），落在 8–72 字节内。
  return randomBytes(18).toString('base64url');
}

function loadItems(opts) {
  const items = [];
  if (opts.file) {
    const file = path.resolve(opts.file);
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (error) { fail('读取名单失败: ' + file + ' :: ' + error.message, 2); }
    let parsed;
    try { parsed = JSON.parse(text); } catch (error) { fail('名单不是合法 JSON: ' + file + ' :: ' + error.message, 2); }
    const list = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.accounts) ? parsed.accounts : null);
    if (!list) fail('名单形状应为 [{username,password?,role?,displayName?}] 或 {accounts:[...]}: ' + file, 2);
    for (const raw of list) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { items.push({ raw, source: 'file' }); continue; }
      items.push({
        username: raw.username, password: raw.password, role: raw.role, displayName: raw.displayName,
        passwordProvided: raw.password !== undefined && raw.password !== null && raw.password !== '', source: 'file',
      });
    }
  }
  for (const username of opts.users) {
    items.push({ username, password: undefined, role: opts.role, passwordProvided: false, source: 'cli' });
  }
  return items;
}

function validateItems(items, opts) {
  const seen = new Set();
  const normalized = [];
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') {
      normalized.push({ index: normalized.length, status: 'error', code: 'invalid_input', message: '名单条目必须是对象' });
      continue;
    }
    const username = normalizeUsername(raw.username);
    const problems = [];
    if (!username) problems.push('username 为空/含控制字符/超过 128 字节');
    const role = raw.role === undefined || raw.role === null || raw.role === '' ? 'user' : raw.role;
    if (!ROLES.has(role)) problems.push("role 只能是 user 或 admin");
    let displayName = null;
    if (raw.displayName !== undefined && raw.displayName !== null && raw.displayName !== '') {
      if (typeof raw.displayName !== 'string') problems.push('displayName 必须是字符串');
      else {
        displayName = raw.displayName.trim();
        if (!displayName) displayName = null;
        else if (displayName.length > 64) problems.push('displayName 最多 64 个字符');
      }
    }
    if (raw.passwordProvided) {
      if (!validPassword(raw.password)) problems.push('password 须为 8–72 个 UTF-8 字节');
    }
    if (username && seen.has(username)) problems.push('名单内 username 重复（归一后）: ' + username);
    if (username) seen.add(username);
    normalized.push({
      username,
      providedPassword: raw.passwordProvided ? raw.password : null,
      generated: !raw.passwordProvided,
      role,
      displayName,
      problems,
      source: raw.source || 'file',
    });
  }
  // 密码省略需生成：必须有 --credentials-out（dry-run 同样要求，保证预演即真实约束）。
  if (normalized.some((item) => !item.problems?.length && item.generated) && !opts.credentialsOut) {
    fail('名单中有账号未提供 password（将由脚本生成）。密码不会打印，请加 --credentials-out <本地文件> 保存生成的密码。', 2);
  }
  return normalized;
}

function parseBase(raw) {
  let url;
  try { url = new URL(raw); } catch { fail('--base 不是合法 URL: ' + raw, 2); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') fail('--base 只支持 http/https: ' + raw, 2);
  if (url.username || url.password) fail('--base 不得内嵌账号密码（管理员凭据走环境变量）', 2);
  return url;
}

function authHeaders(baseUrl, extra = {}) {
  return {
    accept: 'application/json',
    origin: baseUrl.origin,
    'x-requested-with': 'fetch',
    'sec-fetch-site': 'same-origin',
    ...extra,
  };
}

async function readJsonSafe(response) {
  const text = await response.text().catch(() => '');
  try { return { json: text ? JSON.parse(text) : {}, text }; } catch { return { json: null, text }; }
}

async function run(opts) {
  if (opts.help) { console.log(usage()); return 0; }
  const items = validateItems(loadItems(opts), opts);
  if (items.length === 0) fail('名单为空：请用 --file 或 --user 提供账号\n\n' + usage(), 2);

  // 预制结果骨架（不携带密码）。
  if (opts.dryRun) {
    const results = items.map((item) => {
      if (item.status === 'error') return { username: null, role: null, status: 'error', code: item.code, message: item.message };
      if (item.problems.length) return { username: item.username || null, role: item.role, status: 'error', code: 'invalid_input', message: item.problems.join('；') };
      return {
        username: item.username, role: item.role, status: 'would_create',
        passwordSource: item.generated ? 'generated' : 'provided',
        ...(item.displayName ? { displayName: item.displayName } : {}),
      };
    });
    const summary = summarize(results, true);
    if (opts.base) summary.base = opts.base;
    if (opts.credentialsOut) summary.credentialsOut = path.resolve(opts.credentialsOut);
    printResult(summary, opts.json);
    return summary.errors > 0 ? 1 : 0;
  }

  // 真实运行：参数/护栏全部先校验完，再发任何请求。
  if (!opts.base) fail('真实运行必须显式指定 --base <目标实例 origin>（脚本没有默认地址，不会自动连 3803）', 2);
  const baseUrl = parseBase(opts.base);
  if (!LOOPBACK_HOSTS.has(baseUrl.hostname) && !opts.allowNonLoopback) {
    fail('默认只允许回环地址作为 --base（当前 host=' + baseUrl.hostname + '）。若确需操作远程/生产实例，请显式加 --allow-non-loopback 并自行确认目标。', 2);
  }
  const adminUser = normalizeUsername(opts.adminUser || process.env.TOMORROW_ADMIN_USER || '');
  const adminPass = process.env.TOMORROW_ADMIN_PASS || '';
  if (!adminUser || !adminPass) fail('缺少管理员凭据：请设置环境变量 TOMORROW_ADMIN_USER 与 TOMORROW_ADMIN_PASS（密码不接受命令行参数）', 2);
  if (opts.credentialsOut) {
    const credFile = path.resolve(opts.credentialsOut);
    if (within(PRODUCTION_DIR, credFile)) fail('拒绝把 --credentials-out 写进 C:\\todaycap 生产目录: ' + credFile, 2);
    if (fs.existsSync(credFile)) fail('--credentials-out 文件已存在（拒绝覆盖已有密码文件）: ' + credFile, 2);
  }

  // 1) 管理员登录（拿 cookie，仅内存）。
  let loginResponse;
  try {
    loginResponse = await fetch(new URL('/api/tomorrow/authn/login', baseUrl), {
      method: 'POST',
      headers: authHeaders(baseUrl, { 'content-type': 'application/json' }),
      body: JSON.stringify({ username: adminUser, password: adminPass }),
    });
  } catch (error) {
    fail('登录请求失败（目标不可达？）: ' + baseUrl.origin + ' :: ' + String((error && error.message) || error), 1);
  }
  const loginBody = await readJsonSafe(loginResponse);
  if (!loginResponse.ok) {
    fail('管理员登录失败: HTTP ' + loginResponse.status + ' ' + (loginBody.json?.code || '') + ' ' + (loginBody.json?.message || loginBody.text || '').slice(0, 200), 1);
  }
  const setCookies = typeof loginResponse.headers.getSetCookie === 'function'
    ? loginResponse.headers.getSetCookie()
    : [loginResponse.headers.get('set-cookie') || ''];
  let cookie = '';
  for (const line of setCookies) {
    const match = /(?:^|[,\s])(tomorrow_session=[^;,\s]*)/.exec(line || '');
    if (match) { cookie = match[1]; break; }
  }
  if (!cookie) fail('管理员登录成功但响应里没有 tomorrow_session cookie（账号登录未启用？）', 1);

  // 2) 预检管理员权限（GET /api/admin/users）：非管理员/未启用直接整体失败。
  let preflight;
  try {
    preflight = await fetch(new URL('/api/admin/users?page=1&pageSize=1', baseUrl), {
      method: 'GET', headers: authHeaders(baseUrl, { cookie }),
    });
  } catch (error) {
    fail('管理员权限预检请求失败: ' + String((error && error.message) || error), 1);
  }
  if (!preflight.ok) {
    const body = await readJsonSafe(preflight);
    fail('管理员权限预检失败: HTTP ' + preflight.status + ' ' + (body.json?.code || '') + ' ' + (body.json?.message || body.text || '').slice(0, 200), 1);
  }

  // 3) 逐号创建（顺序；幂等：409 → exists）。密码只在内存中用于当前请求，不写日志/摘要。
  const results = [];
  const generatedCredentials = [];
  for (const item of items) {
    if (item.status === 'error') {
      results.push({ username: null, role: null, status: 'error', code: item.code, message: item.message });
      continue;
    }
    if (item.problems.length) {
      results.push({ username: item.username || null, role: item.role, status: 'error', code: 'invalid_input', message: item.problems.join('；') });
      continue;
    }
    const password = item.generated ? generatePassword() : item.providedPassword;
    const payload = {
      username: item.username,
      password,
      role: item.role,
      ...(item.displayName ? { displayName: item.displayName } : {}),
    };
    let response;
    try {
      response = await fetch(new URL('/api/admin/users', baseUrl), {
        method: 'POST',
        headers: authHeaders(baseUrl, { 'content-type': 'application/json', cookie }),
        body: JSON.stringify(payload),
      });
    } catch (error) {
      results.push({ username: item.username, role: item.role, status: 'error', code: 'request_failed', message: '网络请求失败: ' + String((error && error.message) || error).slice(0, 160) });
      continue;
    }
    const body = await readJsonSafe(response);
    const json = body.json || {};
    if (response.ok && json.ok !== false) {
      if (item.generated) generatedCredentials.push({ username: item.username, password, role: item.role });
      results.push({ username: item.username, role: item.role, status: 'created', ownerId: json.ownerId || null, ...(item.displayName ? { displayName: item.displayName } : {}) });
    } else if (response.status === 409 || json.code === 'admin.account_exists' || json.code === 'authn.account_exists') {
      // 已存在：跳过（不修改既有账号的密码/角色）；不生成/不记录凭据。
      results.push({ username: item.username, role: item.role, status: 'exists', code: json.code || 'admin.account_exists', message: json.message || '账号已存在' });
    } else {
      results.push({ username: item.username, role: item.role, status: 'error', code: json.code || ('http_' + response.status), message: String(json.message || body.text || '').slice(0, 200) });
    }
  }

  // 4) 生成的密码写入仅本地凭证文件（不打印）；没生成就不建文件。
  let credentialsFile = null;
  if (generatedCredentials.length > 0 && opts.credentialsOut) {
    credentialsFile = path.resolve(opts.credentialsOut);
    fs.mkdirSync(path.dirname(credentialsFile), { recursive: true });
    fs.writeFileSync(credentialsFile, JSON.stringify(generatedCredentials, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    try { fs.chmodSync(credentialsFile, 0o600); } catch { /* Windows 上尽量；不阻断 */ }
  }

  const summary = summarize(results, false);
  summary.base = baseUrl.origin;
  if (credentialsFile) summary.credentialsFile = credentialsFile;
  printResult(summary, opts.json);
  return summary.errors > 0 ? 1 : 0;
}

function summarize(results, dryRun) {
  const summary = {
    ok: results.every((r) => r.status !== 'error'),
    dryRun: !!dryRun,
    total: results.length,
    created: 0, exists: 0, errors: 0, wouldCreate: 0,
    results,
  };
  for (const r of results) {
    if (r.status === 'created') summary.created += 1;
    else if (r.status === 'exists') summary.exists += 1;
    else if (r.status === 'would_create') summary.wouldCreate += 1;
    else summary.errors += 1;
  }
  return summary;
}

function printResult(summary, json) {
  if (json) { console.log(JSON.stringify(summary, null, 2)); return; }
  if (summary.base) console.log('target: ' + summary.base);
  if (summary.dryRun) console.log('mode: dry-run（未发任何网络请求，未写任何文件）');
  for (const r of summary.results) {
    if (r.status === 'created') console.log('created ' + r.username + ' (' + r.role + (r.ownerId ? ', ' + r.ownerId : '') + ')');
    else if (r.status === 'exists') console.log('exists  ' + r.username + ' (' + r.role + ') - 已存在，跳过');
    else if (r.status === 'would_create') console.log('plan    ' + r.username + ' (' + r.role + ', password=' + r.passwordSource + ')');
    else console.log('error   ' + (r.username || '(invalid item)') + ': ' + [r.code, r.message].filter(Boolean).join(' - '));
  }
  if (summary.credentialsFile) console.log('generated passwords saved (not printed) -> ' + summary.credentialsFile);
  console.log('summary: total=' + summary.total + ' created=' + summary.created + ' exists=' + summary.exists + ' errors=' + summary.errors
    + (summary.dryRun ? ' wouldCreate=' + summary.wouldCreate : ''));
}

try {
  const code = await run(parseArgs(process.argv.slice(2)));
  process.exitCode = code;
} catch (error) {
  console.error('open-accounts failed: ' + String((error && error.message) || error));
  process.exitCode = error && Number.isInteger(error.exitCode) ? error.exitCode : 1;
}
