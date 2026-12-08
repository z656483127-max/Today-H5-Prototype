// Reproducible local runtime. Next owns HTTP routes, this process owns upgrades and timers.
process.env.TZ = 'Asia/Shanghai';
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { WebSocket, WebSocketServer } = require('next/dist/compiled/ws');
const loopback = address => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address);

function runtimeConfig(env = process.env) {
  const port = Number(env.PORT || 3701);
  const host = env.HOST || '127.0.0.1';
  const bridgePort = Number(env.VOICE_BRIDGE_PORT || 8091);
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !Number.isInteger(bridgePort) || bridgePort < 1 || bridgePort > 65535) throw new Error('Invalid runtime port');
  if (!loopback(host) && host !== 'localhost' && env.TOMORROW_AUTHN_ENABLED !== '1' && env.TOMORROW_DEMO_ALLOW_REMOTE !== '1') {
    throw new Error('Remote binding requires authn or explicit TOMORROW_DEMO_ALLOW_REMOTE=1');
  }
  const origin = new URL(env.TOMORROW_PUBLIC_ORIGIN || `http://127.0.0.1:${port}`).origin;
  return { host, port, origin, bridgePort, bridge: `ws://127.0.0.1:${bridgePort}/api/voice/ws`,
    voice: env.TOMORROW_VOICE_BRIDGE_ENABLED === '1', guardians: env.TOMORROW_GUARDIANS_ENABLED === '1',
    interval: Math.max(1000, Number(env.GUARDIAN_INTERVAL_MS) || 300000) };
}

function createDemoServer({ handle, config, env = process.env, authorizeVoice, handleUpgrade } = {}) {
  const state = { timezone: 'Asia/Shanghai', voice: { status: config.voice ? 'starting' : 'disabled' },
    push: { status: 'disabled' }, nightly: { status: 'disabled', behavior: 'real execution via /api/tomorrow/nightly/run' } };
  const server = http.createServer((req, res) => {
    if (new URL(req.url, config.origin).pathname === '/__tomorrow/runtime-health') {
      if (!loopback(req.socket.remoteAddress)) { res.writeHead(403); res.end(); return; }
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(state)); return;
    }
    handle(req, res);
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  server.on('upgrade', async (req, socket, head) => {
    if (new URL(req.url, config.origin).pathname !== '/api/voice/ws') {
      if (handleUpgrade) return handleUpgrade(req, socket, head);
      socket.destroy(); return;
    }
    const reject = status => { socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`); socket.destroy(); };
    if (!config.voice) return reject('503 Service Unavailable');
    if (req.headers.origin !== config.origin) return reject('403 Forbidden');
    try {
      if (env.TOMORROW_AUTHN_ENABLED === '1') {
        const authorized = authorizeVoice ? await authorizeVoice(req) : await (async () => {
          const result = await fetch(`http://127.0.0.1:${config.port}/api/tomorrow/authn/session`, {
            headers: { cookie: req.headers.cookie || '' }, redirect: 'error', signal: AbortSignal.timeout(5000),
          });
          return result.ok && (await result.json()).ok === true;
        })();
        if (!authorized) return reject('401 Unauthorized');
      }
      if (socket.destroyed) return;
      const bridge = new WebSocket(config.bridge, { headers: { origin: config.origin }, maxPayload: 1024 * 1024 });
      const timeout = setTimeout(() => { bridge.terminate(); socket.destroy(); }, 5000);
      socket.once('close', () => { clearTimeout(timeout); bridge.terminate(); });
      bridge.once('error', () => { clearTimeout(timeout); if (!socket.destroyed) reject('502 Bad Gateway'); });
      bridge.once('open', () => {
        clearTimeout(timeout);
        if (socket.destroyed) { bridge.terminate(); return; }
        wss.handleUpgrade(req, socket, head, client => {
          bridge.on('message', (data, binary) => { if (client.readyState === WebSocket.OPEN) client.send(data, { binary }); });
          client.on('message', (data, binary) => { if (bridge.readyState === WebSocket.OPEN) bridge.send(data, { binary }); });
          client.once('close', () => bridge.close()); bridge.once('close', () => client.close());
          client.once('error', () => bridge.terminate());
        });
      });
    } catch { if (!socket.destroyed) reject('503 Service Unavailable'); }
  });
  return { server, state, close: () => { for (const client of wss.clients) client.terminate(); wss.close(); server.close(); } };
}

async function callGuardian({ state, name, url, token, fetchImpl = fetch }) {
  const entry = state[name];
  if (entry.busy) return;
  entry.busy = true;
  try {
    const response = await fetchImpl(url, { method: 'POST', headers: { 'x-guardian-token': token },
      signal: AbortSignal.timeout(30000) });
    entry.lastStatus = response.status;
    entry.lastAt = new Date().toISOString();
    const body = await response.json();
    const results = Array.isArray(body.results) ? body.results : null;
    entry.failures = (results || []).filter(result => result.ok === false || result.error)
      .map(result => ({ actor: result.actor, code: result.code || 'guardian.actor_failed' }));
    entry.status = response.ok && body.ok !== false && results && !entry.failures.length ? 'scheduled' : 'degraded';
  } catch {
    entry.status = 'unavailable';
  } finally {
    entry.busy = false;
  }
}

async function start() {
  const root = path.resolve(__dirname, '..');
  require('@next/env').loadEnvConfig(root);
  require('../app/api/health/release.cjs').logRelease(root);
  process.env.TZ = 'Asia/Shanghai';
  const config = runtimeConfig();
  const next = require('next');
  const { pathToFileURL } = require('node:url');
  const sourceConfig = (await import(pathToFileURL(path.join(root, 'next.config.mjs')).href)).default;
  const app = next({ dev: process.env.NODE_ENV !== 'production', dir: root, hostname: config.host, port: config.port,
    conf: { ...sourceConfig, ...(process.env.TOMORROW_DIST_DIR ? { distDir: process.env.TOMORROW_DIST_DIR } : {}) } });
  await app.prepare();
  const runtime = createDemoServer({ handle: app.getRequestHandler(), handleUpgrade: app.getUpgradeHandler(), config });
  let bridge;
  let stopping = false;
  const timers = [];
  const tick = (name, endpoint) => callGuardian({ state: runtime.state, name,
    url: `http://127.0.0.1:${config.port}${endpoint}`, token: process.env.GUARDIAN_TOKEN });
  runtime.server.listen(config.port, config.host, async () => {
    console.log(`[runtime] listening ${config.host}:${config.port}, timezone=Asia/Shanghai`);
    if (config.voice) {
      bridge = spawn(process.execPath, [path.join(__dirname, 'voice-bridge/server.mjs')], {
        cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, VOICE_MAIN_API: `http://127.0.0.1:${config.port}`, TOMORROW_PUBLIC_ORIGIN: config.origin },
      });
      bridge.stdout.on('data', chunk => process.stdout.write(chunk));
      bridge.stderr.on('data', () => console.error('[runtime] voice bridge error; inspect provider configuration'));
      bridge.on('error', () => { runtime.state.voice.status = 'unavailable'; });
      bridge.on('exit', () => { runtime.state.voice.status = stopping ? 'stopped' : 'unavailable'; });
      for (let attempt = 0; attempt < 20; attempt++) {
        if (stopping) break;
        try {
          const res = await fetch(`http://127.0.0.1:${config.bridgePort}/healthz`, { signal: AbortSignal.timeout(1000) });
          const health = res.ok ? await res.json() : {};
          if (health.provider === 'tomorrow-voice-bridge' && health.pid === bridge.pid && bridge.exitCode === null) { runtime.state.voice.status = 'listening'; break; }
        } catch {}
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      if (runtime.state.voice.status === 'starting') runtime.state.voice.status = 'unavailable';
    }
    if (config.guardians && process.env.GUARDIAN_TOKEN) {
      runtime.state.push.status = 'scheduled'; runtime.state.nightly.status = 'scheduled';
      timers.push(setInterval(() => tick('push', '/api/tomorrow/push/tick'), config.interval));
      let lastDay = '';
      // 夜间口径统一（2026-12-03）：凌晨 3 点调 /api/tomorrow/nightly/run 真执行重建（写记忆+回执），
      // 与主仓 server.js、内测 server-3803.js 同口径；/api/tomorrow/nightly/rebuild 保留为只读计划端点。
      timers.push(setInterval(() => {
        const now = new Date(); const day = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });
        if (now.getHours() !== 3 || lastDay === day) return;
        lastDay = day; tick('nightly', '/api/tomorrow/nightly/run');
      }, 60000));
    } else if (config.guardians) {
      runtime.state.push.status = 'unconfigured'; runtime.state.nightly.status = 'unconfigured';
    }
    console.log(`[runtime] voice=${runtime.state.voice.status}, push=${runtime.state.push.status}, nightly=${runtime.state.nightly.status}`);
  });
  const stop = () => {
    if (stopping) return; stopping = true;
    timers.forEach(clearInterval); bridge?.kill(); runtime.close();
    Promise.resolve(app.close()).finally(() => process.exit(0));
  };
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  return runtime;
}
module.exports = { runtimeConfig, createDemoServer, callGuardian, start };
if (require.main === module) start().catch(() => { console.error('[runtime] startup failed'); process.exitCode = 1; });
