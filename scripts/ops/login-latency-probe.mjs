// Login latency probe: measurement only, no threshold yet.
// Production build, synthetic account, ephemeral port and storage. Never accepts a deployment URL.
//
// Why: mobile-account-gate.mjs is a functional gate and allows 60 s per server wait so runner stalls
// do not fail it (PR #100). That also means a login that slows to 30 s passes it. This probe records
// the latency of the account login path on every CI run so a hard floor can be set from a real
// baseline later, kept apart from the functional gate.
//
// Exit codes: 0 when every sample was measured, whatever the latency. Non-zero only when a sample
// cannot be measured (server not healthy, login not 200, page not 200): then the numbers mean nothing.
//
// Output: per-phase p50/p95/max (nearest-rank) for warm samples, the cold first sample separately,
// one `LOGIN_LATENCY_JSON {...}` line for later aggregation, and a table in $GITHUB_STEP_SUMMARY.
// Never prints the password, cookies or session tokens.

import { spawn } from 'node:child_process';
import { appendFileSync, existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { cpus, tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { createECDH, randomBytes } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import assert from 'node:assert/strict';

const SAMPLES = 41; // 1 cold + 40 warm: nearest-rank p95 is then the 38th warm value, not the max.
const REQUEST_TIMEOUT_MS = 60000;
const PHASES = ['login', 'session', 'adminPage', 'total'];

for (const file of ['.env','.env.local','.env.production','.env.production.local']) {
  assert.ok(!existsSync(file),'Run only from a clean checkout without environment files');
}
const host = '127.0.0.1';
const probe = createServer().listen(0, host);
await once(probe, 'listening');
const port = probe.address().port;
probe.close();
await once(probe, 'close');
const base = 'http://' + host + ':' + port;
const data = await mkdtemp(join(tmpdir(), 'tm-login-latency-'));
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
  /^(PATH|HOME|SYSTEMROOT|TEMP|TMP|USERPROFILE|WINDIR|COMSPEC)$/i.test(k)));
const vapid = createECDH('prime256v1');
vapid.generateKeys();
const scalar = vapid.getPrivateKey();
const privateBytes = Buffer.concat([Buffer.alloc(32 - scalar.length), scalar]);
Object.assign(env,{BOOTSTRAP_ADMIN_USERNAME:'latencyprobe',STORE_BACKEND:'sqlite',TOMORROW_MFA_KEY:randomBytes(32).toString('hex'),TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK:'1',TOMORROW_AUTHN_ORIGIN:base,TOMORROW_AUTHN_SESSION_CHECK_BASE:base,TOMORROW_AUTHN_DB:join(data,'auth.sqlite'),STORE_DATA_DIR:data,TOMORROW_AUTHN_ENABLED:'1'});

const {provisionAccount}=await import('../../server/tomorrow/authn/index.js');
const user={username:'latencyprobe',password:randomBytes(18).toString('hex')};
assert.equal((await provisionAccount(user,{env})).ok,true);

const child = spawn(process.execPath, ['server-3803.js'], {
  stdio: 'ignore', env: { ...env, NODE_ENV: 'production', BIND_HOST: host,
    PORT: String(port), STORE_DATA_DIR: data, SCHEDULER_ENABLED: '0',
    TOMORROW_AUTHN_ENABLED: '1', TOMORROW_DEMO_SESSION: '0', REAL_MODEL_ENABLED: '0',
    PUSH_VAPID_PUBLIC: vapid.getPublicKey().toString('base64url'),
    PUSH_VAPID_PRIVATE: privateBytes.toString('base64url'),
    P5_SESSION_SECRET: randomBytes(32).toString('hex') },
});

// Nearest-rank percentile on a sorted copy.
function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(p / 100 * sorted.length) - 1)];
}
const ms = value => Math.round(value);
const summarize = values => ({ p50: ms(percentile(values, 50)), p95: ms(percentile(values, 95)), max: ms(Math.max(...values)) });

async function timed(label, run) {
  const started = performance.now();
  const response = await run();
  const elapsed = performance.now() - started;
  await response.arrayBuffer();
  if (response.status !== 200) {
    const error = new Error(label + ' returned ' + response.status + ' after ' + ms(elapsed) + ' ms');
    error.elapsed = elapsed;
    throw error;
  }
  return { response, elapsed };
}

async function sample() {
  const signal = () => AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const phases = {};
  const login = await timed('login', () => fetch(base + '/api/tomorrow/authn/login', {
    method: 'POST', signal: signal(),
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', Origin: base },
    body: JSON.stringify({ username: user.username, password: user.password }),
  }));
  phases.login = login.elapsed;
  // The token stays inside this function; only timings leave it.
  const cookie = (login.response.headers.getSetCookie?.() ?? [login.response.headers.get('set-cookie')])
    .map(value => String(value).split(';')[0]).filter(Boolean).join('; ');
  assert.ok(cookie, 'login set no session cookie');
  phases.session = (await timed('session', () => fetch(base + '/api/tomorrow/authn/session', { headers: { cookie }, signal: signal() }))).elapsed;
  phases.adminPage = (await timed('adminPage', () => fetch(base + '/admin/config', { headers: { cookie }, redirect: 'manual', signal: signal() }))).elapsed;
  phases.total = phases.login + phases.session + phases.adminPage;
  return phases;
}

const samples = [];
let phaseNow = 'health';
try {
  let ready = false;
  const healthStarted = performance.now();
  for (let n = 0; n < 60 && !ready; n++) {
    assert.equal(child.exitCode, null, 'isolated instance stopped');
    ready = await fetch(base + '/api/health', {signal: AbortSignal.timeout(1500)}).then(r => r.ok, () => false);
    if (!ready) await wait(500);
  }
  assert.ok(ready, 'isolated instance never became healthy');
  const healthMs = ms(performance.now() - healthStarted);
  for (let i = 0; i < SAMPLES; i++) {
    phaseNow = 'sample ' + (i + 1) + '/' + SAMPLES;
    samples.push(await sample());
  }
  const [cold, ...warm] = samples;
  const result = {
    version: 1, samples: SAMPLES, method: 'nearest-rank', unit: 'ms',
    runner: { platform: process.platform, cpus: cpus().length, node: process.version, sha: (process.env.GITHUB_SHA || '').slice(0, 7) || null },
    healthMs,
    cold: Object.fromEntries(PHASES.map(phase => [phase, ms(cold[phase])])),
    warm: Object.fromEntries(PHASES.map(phase => [phase, summarize(warm.map(s => s[phase]))])),
  };
  console.log('Login latency (warm, n=' + warm.length + ', ms): ' + PHASES.map(phase =>
    phase + ' p50=' + result.warm[phase].p50 + ' p95=' + result.warm[phase].p95 + ' max=' + result.warm[phase].max).join(' | '));
  console.log('Login latency (cold first sample, ms): ' + PHASES.map(phase => phase + '=' + result.cold[phase]).join(' '));
  console.log('LOGIN_LATENCY_JSON ' + JSON.stringify(result));
  if (process.env.GITHUB_STEP_SUMMARY) {
    const rows = PHASES.map(phase => '| ' + phase + ' | ' + result.cold[phase] + ' | ' + result.warm[phase].p50 + ' | ' + result.warm[phase].p95 + ' | ' + result.warm[phase].max + ' |');
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, ['### Login latency (record only, no threshold)', '',
      '| phase | cold | p50 | p95 | max |', '|---|---|---|---|---|', ...rows, '',
      'warm n=' + warm.length + ', nearest-rank, ms; health ready after ' + healthMs + ' ms', ''].join('\n'));
  }
  console.log('RECORDED login latency (no threshold applied)');
} catch (error) {
  // Timings only: phase names, status codes and elapsed ms. No password, cookie or body.
  const done = samples.map((s, i) => '#' + (i + 1) + ' ' + PHASES.map(phase => phase + '=' + ms(s[phase])).join(' ')).slice(-5);
  console.error('Login latency probe could not measure at ' + phaseNow + ': ' + (error?.name ?? 'Error') + ': '
    + String(error?.message ?? error).split('\n')[0]);
  console.error('Completed samples (last 5): ' + (done.join(' ; ') || 'none'));
  process.exitCode = 1;
} finally {
  if (child.exitCode === null && !child.signalCode) {
    const exited = once(child,'exit');
    child.kill('SIGKILL');
    await exited;
  }
  await rm(data, {recursive:true,force:true,maxRetries:3});
}
