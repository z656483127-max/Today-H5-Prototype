// 语音链路加固测试：PCM 校验 / 截首字裁剪 / 取消语义 / 语音 handler 状态矩阵（不触网、不触存储）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { issueSession } from '../p5/auth.js';
import { createVoiceHandler, trimLeadingSilence, voiceConfig } from './voiceHttp.js';
import { aliAsr } from './voiceProviders.js';

// 验证侧（verifyRequestSession）从 env 读取 secret：测试签发与验证共用同一 secret
process.env.P5_SESSION_SECRET = 'test-secret';
const TOKEN = issueSession('demo-operator', { secret: 'test-secret' });
const enabled = { TOMORROW_ASR_ENABLED: '1', TOMORROW_TTS_ENABLED: '1' };

// 16k/16bit 单声道 PCM：amp=0 为静音，amp>0 为正弦语音
function pcm(ms, amp = 0) {
  const n = Math.floor((16000 * ms) / 1000);
  const b = Buffer.alloc(n * 2);
  if (amp) for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(amp * Math.sin(i / 3)), i * 2);
  return b;
}
function fakeReq({ ct = '', body, token = TOKEN, signal, extra = {} } = {}) {
  const headers = { 'content-type': ct, 'x-p5-session': token, ...extra };
  let stream = null;
  if (body instanceof ReadableStream) stream = body;
  else if (body !== undefined) {
    headers['content-length'] = String(body.byteLength ?? body.length);
    stream = new ReadableStream({
      start(c) {
        c.enqueue(new Uint8Array(body));
        c.close();
      },
    });
  }
  return { headers: new Headers(headers), body: stream, signal: signal || new AbortController().signal };
}
// ASR/TTS 通用假 provider（不触网）
const echoProvider = ({ audio, text }) => {
  if (audio) return { text: '你好，已转写' };
  if (text) return { audio: new Uint8Array([1, 2, 3]), contentType: 'audio/mpeg' };
  throw new Error('bad input');
};

test('鉴权：无会话 401；异 actor 403', async () => {
  const h = createVoiceHandler('asr', echoProvider, enabled);
  const r1 = await h(fakeReq({ ct: 'audio/pcm', body: pcm(100, 1000), token: '' }));
  assert.equal(r1.status, 401);
  const r2 = await h(fakeReq({ ct: 'audio/pcm', body: pcm(100, 1000), token: issueSession('intruder', { secret: 'test-secret' }) }));
  assert.equal(r2.status, 403);
});

test('能力未开启 503；provider 未配置 503', async () => {
  const off = createVoiceHandler('asr', echoProvider, { TOMORROW_ASR_ENABLED: '0' });
  const r = await off(fakeReq({ ct: 'audio/pcm', body: pcm(100, 1000) }));
  assert.equal(r.status, 503);
  assert.equal((await r.json()).code, 'voice.disabled');
  const np = createVoiceHandler('asr', undefined, enabled);
  const r2 = await np(fakeReq({ ct: 'audio/pcm', body: pcm(100, 1000) }));
  assert.equal(r2.status, 503);
  assert.equal((await r2.json()).code, 'voice.provider_not_configured');
});

test('格式与长度：asr 非 PCM 415；tts 非 JSON 415；缺长度 411；tts 超限 413', async () => {
  const h = createVoiceHandler('asr', echoProvider, enabled);
  assert.equal((await h(fakeReq({ ct: 'audio/webm', body: pcm(100, 1000) }))).status, 415, 'asr 只收 PCM');
  const ht = createVoiceHandler('tts', echoProvider, enabled);
  assert.equal((await ht(fakeReq({ ct: 'audio/pcm', body: pcm(100) }))).status, 415, 'tts 只收 JSON');
  assert.equal((await h(fakeReq({ ct: 'audio/pcm' }))).status, 411, '缺 content-length');
  const big = Buffer.from(JSON.stringify({ text: 'x'.repeat(9000) }));
  assert.equal((await ht(fakeReq({ ct: 'application/json', body: big }))).status, 413, 'tts 超限');
});

test('PCM 校验：奇数长度 / 不足 10ms / 超过 30s → 400 voice.invalid_audio', async () => {
  const h = createVoiceHandler('asr', echoProvider, enabled);
  assert.equal((await h(fakeReq({ ct: 'audio/pcm', body: Buffer.alloc(321) }))).status, 400);
  assert.equal((await h(fakeReq({ ct: 'audio/pcm', body: Buffer.alloc(100) }))).status, 400);
  const tooLong = Buffer.alloc(960_002);
  assert.equal((await h(fakeReq({ ct: 'audio/pcm', body: tooLong }))).status, 400);
});

test('30 秒边界按 PCM 采样计，只把合法长度送至服务商', async () => {
  const lengths = [];
  const h = createVoiceHandler('asr', ({ audio }) => {
    lengths.push(audio.length);
    return { text: '测试' };
  }, enabled);
  for (const [bytes, status] of [[960000, 200], [960002, 400], [992000, 400]]) {
    /* R10.8：成功边界用有效发声 PCM（静音会被本地无语音守卫 400，不再送 provider） */
    let body = Buffer.alloc(bytes);
    if (status === 200) { body = Buffer.alloc(bytes); for (let i = 0; i + 1 < body.length; i += 2) body.writeInt16LE(1200, i); }
    assert.equal((await h(fakeReq({ ct: 'audio/pcm', body }))).status, status);
  }
  assert.deepEqual(lengths, [960000]);
});

test('截首字：500ms 静音被裁 + 保留 ≤60ms 预滚 + 语音完整', async () => {
  let got = null;
  const provider = ({ audio }) => {
    got = audio;
    return { text: '你好' };
  };
  const h = createVoiceHandler('asr', provider, enabled);
  const full = Buffer.concat([pcm(500, 0), pcm(300, 12000)]);
  const r = await h(fakeReq({ ct: 'audio/pcm', body: full }));
  assert.equal(r.status, 200);
  assert.equal((await r.json()).text, '你好');
  assert.ok(got.length < full.length, '开头静音被裁剪');
  assert.ok(got.length >= pcm(300).length, '语音部分完整保留');
  let first = 0;
  for (let i = 0; i < got.length; i += 2) {
    if (Math.abs(got.readInt16LE(i)) >= 320) {
      first = i / 2;
      break;
    }
  }
  assert.ok(first <= Math.floor((16000 * 60) / 1000) + 1, '预滚 ≤60ms，不误切首字');
});

test('静音不足 minSilenceMs 不裁剪（防误切首字）', async () => {
  let got = null;
  const provider = ({ audio }) => {
    got = audio;
    return { text: 'x' };
  };
  const h = createVoiceHandler('asr', provider, enabled);
  const full = Buffer.concat([pcm(100, 0), pcm(200, 12000)]);
  const r = await h(fakeReq({ ct: 'audio/pcm', body: full }));
  assert.equal(r.status, 200);
  assert.equal(got.length, full.length, '静音 100ms < 250ms 阈值 → 原样上传');
});

test('取消：客户端已取消 → 408 voice.cancelled，且不调用 provider（不启动上游工作）', async () => {
  let called = false;
  const provider = ({ signal }) => {
    called = true;
    signal.throwIfAborted();
    return { text: 'x' };
  };
  const h = createVoiceHandler('asr', provider, enabled);
  const ac = new AbortController();
  ac.abort();
  const r = await h(fakeReq({ ct: 'audio/pcm', body: pcm(200, 1000), signal: ac.signal }));
  assert.equal(r.status, 408);
  assert.equal((await r.json()).code, 'voice.cancelled');
  assert.equal(called, false, '已取消请求不进入 provider');
});

test('取消：body 读取中途中止 → 408 voice.cancelled（不再误报 400）', async () => {
  const h = createVoiceHandler('asr', echoProvider, enabled);
  const ac = new AbortController();
  const body = new ReadableStream({
    start(c) {
      c.enqueue(new Uint8Array(320));
    },
    pull() {
      ac.abort();
      throw new DOMException('The operation was aborted', 'AbortError');
    },
  });
  const r = await h(fakeReq({ ct: 'audio/pcm', body, token: TOKEN, signal: ac.signal, extra: { 'content-length': '320' } }));
  assert.equal(r.status, 408);
  assert.equal((await r.json()).code, 'voice.cancelled');
});

test('tts 成功返回音频字节与 content-type；无效结果 502', async () => {
  const h = createVoiceHandler('tts', echoProvider, enabled);
  const body = Buffer.from(JSON.stringify({ text: '你好，明天见' }));
  const r = await h(fakeReq({ ct: 'application/json', body }));
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'audio/mpeg');
  assert.deepEqual(new Uint8Array(await r.arrayBuffer()), new Uint8Array([1, 2, 3]));
  const bad = createVoiceHandler('tts', () => ({ audio: null, contentType: null }), enabled);
  const r2 = await bad(fakeReq({ ct: 'application/json', body }));
  assert.equal(r2.status, 502);
});

test('x-turn-id 透传：成功与错误回包均带回 turnId（同轮串联）', async () => {
  const h = createVoiceHandler('asr', echoProvider, enabled);
  const r = await h(fakeReq({ ct: 'audio/pcm', body: pcm(100, 1000), extra: { 'x-turn-id': 'turn-abc123' } }));
  assert.equal(r.status, 200);
  assert.equal((await r.json()).turnId, 'turn-abc123');
  const r2 = await h(fakeReq({ ct: 'audio/webm', body: pcm(100), extra: { 'x-turn-id': 'turn-abc123' } }));
  assert.equal((await r2.json()).turnId, 'turn-abc123');
});

test('voiceConfig：默认值与 env 覆盖（停顿/弱回声阈值可配置化）', () => {
  const d = voiceConfig({});
  assert.equal(d.pauseSubmitMs, 650, '默认 650ms 停顿提交');
  assert.equal(d.weakEchoThreshold, 0.02);
  assert.equal(d.asrSilenceTrim, true);
  const c = voiceConfig({
    TOMORROW_PAUSE_SUBMIT_MS: '800',
    TOMORROW_WEAK_ECHO_THRESHOLD: '0.05',
    TOMORROW_ASR_TRIM_SILENCE: '0',
  });
  assert.equal(c.pauseSubmitMs, 800);
  assert.equal(c.weakEchoThreshold, 0.05);
  assert.equal(c.asrSilenceTrim, false);
});

test('trimLeadingSilence 单元：长静音裁剪、短静音保留、全静音保留、奇数长度抛错', () => {
  const s1 = Buffer.concat([pcm(500, 0), pcm(300, 12000)]);
  assert.ok(trimLeadingSilence(s1).length < s1.length);
  const s2 = Buffer.concat([pcm(100, 0), pcm(300, 12000)]);
  assert.equal(trimLeadingSilence(s2).length, s2.length);
  assert.equal(trimLeadingSilence(pcm(800, 0)).length, pcm(800, 0).length);
  assert.throws(() => trimLeadingSilence(Buffer.alloc(321)), /invalid PCM length/);
});

test('aliAsr 取消竞态：已 aborted 直接拒绝（AbortError），不建立 WebSocket', async () => {
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    aliAsr({ audio: pcm(200, 1000), contentType: 'audio/pcm', signal: ac.signal }),
    (e) => e && e.name === 'AbortError'
  );
});


test('旧语音入口与新 HTTP、笔记接口共享配置、稳定 ID 和操作的原始绑定', async () => {
  const http = await import('./voiceHttp.js');
  const presentation = await import('./presentation/voice.js');
  const service = await import('./application/voice.js');
  assert.equal(http.createVoiceHandler, presentation.createVoiceHandler);
  for (const name of ['voiceConfig', 'trimLeadingSilence']) {
    assert.equal(http[name], presentation[name], name);
    assert.equal(http[name], service[name], name);
  }

  const notes = await import('./voiceNotes.js');
  const application = await import('./application/voiceNotes.js');
  const store = await import('./voiceNoteStore.js');
  for (const name of ['validVoiceNote', 'saveVoiceNote', 'listVoiceNotes', 'VOICE_NOTE_MAX', 'VOICE_NOTE_SOURCE']) {
    assert.equal(notes[name], application[name], name);
  }
  for (const name of ['voiceNoteIdOf', 'resolveVoiceNotesPath', 'VOICE_NOTES_VERSION']) {
    assert.equal(notes[name], application[name], name);
    assert.equal(notes[name], store[name], name);
  }
});
