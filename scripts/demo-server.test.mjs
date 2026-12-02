import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { once } from 'node:events';
const require = createRequire(import.meta.url);
const { runtimeConfig, createDemoServer } = require('./start-demo.cjs');
const { WebSocket, WebSocketServer } = require('next/dist/compiled/ws');

test('runtime configuration blocks accidental shared-demo remote binding', () => {
  assert.equal(runtimeConfig({}).host, '127.0.0.1');
  assert.throws(() => runtimeConfig({ HOST: '0.0.0.0' }), /Remote binding/);
  assert.equal(runtimeConfig({ HOST: '0.0.0.0', TOMORROW_AUTHN_ENABLED: '1' }).host, '0.0.0.0');
  assert.throws(() => runtimeConfig({ PORT: 'invalid' }), /Invalid runtime port/);
});

async function fixture(t, authorizeVoice) {
  const upstream = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(upstream, 'listening');
  upstream.on('connection', ws => ws.on('message', (data, binary) => ws.send(data, { binary })));
  const config = { voice: true, origin: 'http://tomorrow.test', bridge: `ws://127.0.0.1:${upstream.address().port}/api/voice/ws` };
  const runtime = createDemoServer({ config, env: { TOMORROW_AUTHN_ENABLED: '1' }, authorizeVoice,
    handle(req, res) { res.writeHead(200); res.end('http handler'); } });
  runtime.server.listen(0, '127.0.0.1'); await once(runtime.server, 'listening');
  t.after(() => { runtime.close(); for (const ws of upstream.clients) ws.terminate(); upstream.close(); });
  return { runtime, base: `127.0.0.1:${runtime.server.address().port}` };
}
async function rejected(url, origin) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { origin });
    ws.on('unexpected-response', (req, res) => { resolve(res.statusCode); req.destroy(); });
    ws.on('error', () => {});
    ws.on('open', () => { ws.close(); reject(new Error('connection should have been rejected')); });
  });
}
test('voice proxy rejects a foreign Origin and missing account before opening upstream', async t => {
  let checks = 0;
  const { base } = await fixture(t, async () => { checks++; return false; });
  assert.equal(await rejected(`ws://${base}/api/voice/ws`, 'https://foreign.invalid'), 403);
  assert.equal(checks, 0);
  assert.equal(await rejected(`ws://${base}/api/voice/ws`, 'http://tomorrow.test'), 401);
  assert.equal(checks, 1);
});
test('authorized voice proxy forwards binary frames and runtime health reports statuses', async t => {
  const { base } = await fixture(t, async () => true);
  const ws = new WebSocket(`ws://${base}/api/voice/ws`, { origin: 'http://tomorrow.test' });
  await once(ws, 'open');
  const received = once(ws, 'message'); ws.send(Buffer.from([1, 2, 3]), { binary: true });
  const [data, binary] = await received;
  assert.equal(binary, true); assert.deepEqual([...data], [1, 2, 3]);
  ws.close(); await once(ws, 'close');
  const response = await fetch(`http://${base}/__tomorrow/runtime-health`);
  const health = await response.json();
  assert.equal(health.timezone, 'Asia/Shanghai');
  assert.equal(health.voice.status, 'starting');
  assert.equal(health.push.status, 'disabled');
});
