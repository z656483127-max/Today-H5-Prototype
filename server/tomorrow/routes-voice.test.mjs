// routes-voice.test.mjs —— B1 路由级测试：voice/asr + voice/tts 校验层（不调任何真实供应商）。
// 策略：① 路由层拒绝路径（415/411/413/401/503 禁用）用 route handler 直调（flag 开+假 key，错误在调用前返回）；
//       ② 成功路径用 createVoiceHandler 注入 fake provider（记录调用但返回假结果），证明校验通过后才会调 provider。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rtvoice-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.P5_SESSION_SECRET = 'route-test-secret';
process.env.TOMORROW_DEMO_SESSION = '1';
process.env.SCHEDULER_ENABLED = '0';
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      if (specifier.startsWith('@/')) {
        const base = path.join(ROOT, specifier.slice(2));
        for (const cand of [base + '.js', path.join(base, 'index.js')]) if (fs.existsSync(cand)) return { url: pathToFileURL(cand).href, shortCircuit: true };
        return { url: pathToFileURL(base).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

const auth = await import(pathToFileURL(path.join(ROOT, 'server', 'p5', 'auth.js')).href);
const { createVoiceHandler } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'voiceHttp.js')).href);
const TOKEN = auth.issueSession('demo-operator');
const asrRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'voice', 'asr', 'route.js')).href);
const ttsRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'tomorrow', 'voice', 'tts', 'route.js')).href);

const mk = (method, url, { body, token = TOKEN, headers = {} } = {}) => new Request('http://local' + url, {
  method,
  headers: { ...(token ? { 'x-p5-session': token } : {}), ...headers },
  body,
});
const call = async (res) => ({ status: res.status, body: await res.json().catch(() => null) });

test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });

// 路由层：flag 关闭 → 503 voice.disabled（真实供应商绝不触发）
{
  delete process.env.TOMORROW_ASR_ENABLED;
  delete process.env.TOMORROW_TTS_ENABLED;
}
test('asr：无会话 → 401', async () => {
  const r = await call(await asrRoute.POST(mk('POST', '/api/tomorrow/voice/asr', { body: new Uint8Array(10), token: null, headers: { 'content-type': 'audio/pcm' } })));
  assert.equal(r.status, 401);
});
test('asr：语音开关关闭 → 503 voice.disabled（不触供应商）', async () => {
  const r = await call(await asrRoute.POST(mk('POST', '/api/tomorrow/voice/asr', { body: new Uint8Array(10), headers: { 'content-type': 'audio/pcm' } })));
  assert.equal(r.status, 503);
  assert.equal(r.body.code, 'voice.disabled');
});
test('tts：无会话 → 401', async () => {
  const r = await call(await ttsRoute.POST(mk('POST', '/api/tomorrow/voice/tts', { body: JSON.stringify({ text: 'hi' }), token: null, headers: { 'content-type': 'application/json' } })));
  assert.equal(r.status, 401);
});
test('tts：语音开关关闭 → 503 voice.disabled', async () => {
  const r = await call(await ttsRoute.POST(mk('POST', '/api/tomorrow/voice/tts', { body: JSON.stringify({ text: 'hi' }), headers: { 'content-type': 'application/json' } })));
  assert.equal(r.status, 503);
  assert.equal(r.body.code, 'voice.disabled');
});

// 校验层（flag 开 + 假 key：415/411/413 在任何 provider 调用之前返回）
const envOn = { TOMORROW_ASR_ENABLED: '1', TOMORROW_TTS_ENABLED: '1', DASHSCOPE_API_KEY: 'sk-fake-no-call', VOLC_API_KEY: 'volc-fake-no-call' };
const neverProvider = async () => { throw new Error('provider must not be called in validation layer'); };
test('asr 校验层：content-type 非 audio/pcm → 415 voice.unsupported_audio', async () => {
  const h = createVoiceHandler('asr', neverProvider, envOn);
  const r = await call(await h(mk('POST', '/api/tomorrow/voice/asr', { body: new Uint8Array(10), headers: { 'content-type': 'application/json' } })));
  assert.equal(r.status, 415);
  assert.equal(r.body.code, 'voice.unsupported_audio');
});
test('asr 校验层：缺 content-length → 411 voice.length_required', async () => {
  const h = createVoiceHandler('asr', neverProvider, envOn);
  const r = await call(await h(mk('POST', '/api/tomorrow/voice/asr', { body: new Uint8Array(10), headers: { 'content-type': 'audio/pcm' } })));
  assert.equal(r.status, 411);
  assert.equal(r.body.code, 'voice.length_required');
});
test('asr 校验层：超 8MB → 413 voice.input_limit', async () => {
  const h = createVoiceHandler('asr', neverProvider, envOn);
  const r = await call(await h(mk('POST', '/api/tomorrow/voice/asr', { body: new Uint8Array(10), headers: { 'content-type': 'audio/pcm', 'content-length': String(9 * 1024 * 1024) } })));
  assert.equal(r.status, 413);
  assert.equal(r.body.code, 'voice.input_limit');
});
test('tts 校验层：content-type 非 application/json → 415 voice.unsupported_body', async () => {
  const h = createVoiceHandler('tts', neverProvider, envOn);
  const r = await call(await h(mk('POST', '/api/tomorrow/voice/tts', { body: 'x', headers: { 'content-type': 'text/plain', 'content-length': '1' } })));
  assert.equal(r.status, 415);
  assert.equal(r.body.code, 'voice.unsupported_body');
});
test('asr 校验层：PCM 过短（<320B=10ms）→ 400 voice.invalid_audio', async () => {
  const h = createVoiceHandler('asr', neverProvider, envOn);
  const r = await call(await h(mk('POST', '/api/tomorrow/voice/asr', { body: new Uint8Array(64), headers: { 'content-type': 'audio/pcm', 'content-length': '64' } })));
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'voice.invalid_audio');
});
test('asr 成功路径：fake provider 被调用（校验通过后才调 provider，非真实供应商）', async () => {
  let called = 0;
  const fake = async () => { called += 1; return { text: '明天开会' }; };
  const h = createVoiceHandler('asr', fake, envOn);
  /* R10.8：全静音不再送上游（Qwen 会把静音幻觉成「嗯。」）；成功路径用 100ms 有效发声 PCM */
  const body = new Uint8Array(3200);
  for (let i = 0; i + 1 < body.length; i += 2) body[i] = 0xb0; // 低字节 176，峰值 >=160 且持续 100ms
  const r = await call(await h(mk('POST', '/api/tomorrow/voice/asr', { body, headers: { 'content-type': 'audio/pcm', 'content-length': String(body.length) } })));
  assert.equal(r.status, 200);
  assert.equal(called, 1, 'provider 恰被调用一次');
  assert.equal(r.body.ok, true);
  assert.equal(r.body.text, '明天开会');
});
test('asr 无说话声：纯静音/底噪在本地拒绝，不调用 provider（防上游幻觉「嗯。」/「。」）', async () => {
  let called = 0;
  const fake = async () => { called += 1; return { text: '嗯。' }; };
  const h = createVoiceHandler('asr', fake, envOn);
  const zeros = new Uint8Array(16000);
  const r = await call(await h(mk('POST', '/api/tomorrow/voice/asr', { body: zeros, headers: { 'content-type': 'audio/pcm', 'content-length': String(zeros.length) } })));
  assert.equal(r.status, 400);
  assert.equal(r.body.ok, false);
  assert.equal(r.body.code, 'voice.invalid_audio');
  assert.match(String(r.body.message || ''), /没听到说话声/);
  assert.equal(called, 0, '静音不调用上游');
  const noise = new Uint8Array(16000);
  for (let i = 0; i + 1 < noise.length; i += 2) { noise[i] = 20; noise[i + 1] = 0; } // 峰值 20（底噪 <160）
  const r2 = await call(await h(mk('POST', '/api/tomorrow/voice/asr', { body: noise, headers: { 'content-type': 'audio/pcm', 'content-length': String(noise.length) } })));
  assert.equal(r2.status, 400); assert.equal(r2.body.code, 'voice.invalid_audio'); assert.equal(called, 0);
});
test('tts 成功路径：fake provider 被调用返回音频响应', async () => {
  let called = 0;
  const fake = async () => { called += 1; return { audio: new Uint8Array([1, 2, 3]), contentType: 'audio/mpeg' }; };
  const h = createVoiceHandler('tts', fake, envOn);
  const res = await h(mk('POST', '/api/tomorrow/voice/tts', { body: JSON.stringify({ text: '你好' }), headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(JSON.stringify({ text: '你好' }))) } }));
  assert.equal(res.status, 200);
  assert.equal(called, 1);
  const buf = Buffer.from(await res.arrayBuffer());
  assert.deepEqual([...buf], [1, 2, 3]);
});
