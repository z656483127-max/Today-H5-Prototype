// voice-bridge/server.mjs —— Tomorrow 全双工语音桥（抄 XAgent speech 服务架构，Node 版）
// 架构：浏览器 WS（客户端协议，同 XAgent VoiceSession）↔ 本桥 ↔ Qwen 流式 ASR + 火山 bidirection TTS + 主服务 /api/chat(SSE)
// 供应商与 XAgent 完全同款：
//   ASR: wss://dashscope.aliyuncs.com/api-ws/v1/realtime?model=qwen3-asr-flash-realtime（Bearer + OpenAI-Beta: realtime=v1）
//        session.update → input_audio_buffer.append(base64 PCM16k) → commit；下行 conversation.item.input_audio_transcription.{text,delta,completed}
//   TTS: wss://openspeech.bytedance.com/api/v3/tts/bidirection（X-Api-App-Key/Access-Key/Resource-Id=seed-tts-2.0/Connect-Id）
//        二进制帧（大端）：0x11|(msgType<<4|flag)|(serial<<4)|0 + event(4B) + [sessionId len+str] + payload(len+bytes)
//        上行 StartSession(100)/TaskRequest(200,text)/FinishSession(102)/CancelSession(101)；下行 SessionStarted(150)/TTSResponse(352=音频24k PCM)/SessionFinished(152)
// 2026-12-07 P1-5（B2/B3）：回灌部署版补丁（自读 sibling .env.local / cookie 认证 / thinking:false / Origin 白名单），
//   MAIN_API 默认 3701→3803（内测主服务端口，3701 已无进程）。
// 2026-12-07 N-02（DSH xv6）：session.start 全分支先鉴权——默认路由（旧客户端/无 turn_routing）此前完全匿名，
//   可用服务端 ASR/TTS key 白嫖并触达 /api/chat；现在默认路由也走 main 会话只读鉴权，失败即关连接。
// 2026-12-08 B8（收尾核对）：Origin 闸收紧——① 无 Origin 不再默认放行（浏览器 WS 必带 Origin；
//   本地脚本显式 VOICE_BRIDGE_ALLOW_NO_ORIGIN=1 才放行，默认关）；② 公网临时隧道通配（*.trycloudflare.com /
//   *.r?.cpolar.*）从默认白名单移出，内测确需时显式 VOICE_BRIDGE_ALLOW_TUNNEL=1（默认关），生产用
//   TOMORROW_PUBLIC_ORIGIN 精确匹配。

// 桥可随主仓运行（Next 内置 ws）或独立部署（voice-bridge/node_modules/ws，内测 8091 形态）。
let WS;
try {
  WS = (await import('./node_modules/ws/index.js')).default;
} catch {
  WS = (await import('next/dist/compiled/ws/index.js')).default;
}
const { WebSocketServer, WebSocket } = WS;
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ClientTurns } from './client-turns.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// 配置：独立部署形态自读 sibling 的 demo-acceptance/.env.local（与主服务同一份 key）；
// 主仓/Docker 形态该文件不存在，直接使用启动方注入的环境变量。
function loadEnv(file) {
  const env = { ...process.env };
  if (!file) return env;
  try {
    const txt = readFileSync(file, 'utf8');
    for (const line of txt.split(/\r?\n/)) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m) env[m[1]] = m[2].trim();
    }
  } catch (_) {}
  return env;
}
const envFile = path.join(__dirname, '..', 'demo-acceptance', '.env.local');
const env = loadEnv(existsSync(envFile) ? envFile : null);
const QWEN_KEY = env.DASHSCOPE_API_KEY || '';
const QWEN_WS = 'wss://dashscope.aliyuncs.com/api-ws/v1/realtime?model=qwen3-asr-flash-realtime';
const VOLC_APP_ID = env.VOLC_TTS_APP_ID || '';
const VOLC_ACCESS = env.VOLC_TTS_ACCESS_TOKEN || '';
const VOLC_RESOURCE = env.VOLC_TTS_RESOURCE_ID || 'seed-tts-2.0';
const VOLC_SPEAKER = env.VOLC_TTS_SPEAKER || 'zh_female_xiaohe_uranus_bigtts';
const VOLC_WS = 'wss://openspeech.bytedance.com/api/v3/tts/bidirection';
const MAIN_API = env.VOICE_MAIN_API || 'http://127.0.0.1:3803';
const PORT = Number(env.VOICE_BRIDGE_PORT || 8091);

// ---- Origin 白名单（B8 2026-12-08 收紧）----
// 判定独立成纯函数：默认可执行单测，生产默认值即下方默认参数（开关不设＝收紧态）。
//   ① 无 Origin → 拒绝。浏览器 WS 握手必带 Origin；不带 Origin 的只可能是非浏览器脚本，
//      本地调试确需时显式 VOICE_BRIDGE_ALLOW_NO_ORIGIN=1（默认关）。
//   ② *.trycloudflare.com / *.r?.cpolar.* 属公网临时隧道（任何人拿到 URL 都能连），默认移出白名单；
//      内测确需时显式 VOICE_BRIDGE_ALLOW_TUNNEL=1（默认关）。生产/公网入口用 TOMORROW_PUBLIC_ORIGIN 精确匹配。
// 仍放行：回环（127.0.0.1/localhost，任意端口）与局域网 192.168.*（内测手机同网段），
// 以及 TOMORROW_PUBLIC_ORIGIN（Docker/Railway 注入）或 MAIN_API 的 origin 精确比对。
export function makeOriginAllowed(env = {}) {
  const allowNoOrigin = env.VOICE_BRIDGE_ALLOW_NO_ORIGIN === '1';
  const allowTunnel = env.VOICE_BRIDGE_ALLOW_TUNNEL === '1';
  const publicOrigin = env.TOMORROW_PUBLIC_ORIGIN || MAIN_API;
  return (o) => {
    if (!o) return allowNoOrigin;
    if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(o)) return true;
    if (/^https?:\/\/192\.168\.[\d.]+(:\d+)?$/.test(o)) return true;
    if (allowTunnel && /^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(o)) return true;
    if (allowTunnel && /^https:\/\/[a-z0-9-]+\.r\d+\.cpolar\.(?:cn|top)$/.test(o)) return true;
    try { return new URL(o).origin === new URL(publicOrigin).origin; }
    catch { return false; }
  };
}

// ---- 工具 ----
function j(obj) { return JSON.stringify(obj); }

// ---- Qwen ASR 上游 ----
class QwenAsr {
  constructor({ onPartial, onFinal, onSpeechStarted, onError, onClose, onReady }) {
    this.handlers = { onPartial, onFinal, onSpeechStarted, onError, onClose };
    this.ws = new WebSocket(QWEN_WS, { headers: { Authorization: 'Bearer ' + QWEN_KEY, 'OpenAI-Beta': 'realtime=v1' } });
    this.ready = false;
    this.ws.on('open', () => {
      this.ws.send(j({ event_id: 'evt_' + randomUUID(), type: 'session.update', session: {
        modalities: ['text'], input_audio_format: 'pcm', sample_rate: 16000,
        input_audio_transcription: { language: 'zh' },
        turn_detection: { type: 'server_vad', threshold: 0.8, silence_duration_ms: 1100 },
      }}));
      this.ready = true;
      onReady?.();
    });
    this.ws.on('message', (data) => this.handle(data.toString()));
    this.ws.on('error', (e) => this.handlers.onError(new Error('ASR 上游错误: ' + e.message)));
    this.ws.on('close', () => { this.ready = false; this.handlers.onClose(); });
  }
  handle(raw) {
    let ev; try { ev = JSON.parse(raw); } catch (_) { return; }
    switch (ev.type) {
      case 'conversation.item.input_audio_transcription.text':
      case 'conversation.item.input_audio_transcription.delta':
        this.handlers.onPartial(ev.item_id, ev.transcript || ev.text || ev.delta || '');
        break;
      case 'conversation.item.input_audio_transcription.completed':
        this.handlers.onFinal(ev.item_id, ev.transcript || ev.text || '');
        break;
      case 'input_audio_buffer.speech_started':
        this.handlers.onSpeechStarted(ev.item_id || '');
        break;
      case 'error':
      case 'conversation.item.input_audio_transcription.failed':
        this.handlers.onError(new Error(ev.error?.message || 'ASR 上游错误'));
        break;
      default: break; // session.created/updated/committed 等回执忽略
    }
  }
  append(pcm) { if (this.ready) this.ws.send(j({ event_id: 'evt_' + randomUUID(), type: 'input_audio_buffer.append', audio: Buffer.from(pcm).toString('base64') })); }
  commit() { if (this.ready) this.ws.send(j({ event_id: 'evt_' + randomUUID(), type: 'input_audio_buffer.commit' })); }
  finish() { if (this.ready) try { this.ws.send(j({ event_id: 'evt_' + randomUUID(), type: 'session.finish' })); } catch (_) {} }
  close() { try { this.ws.close(); } catch (_) {} }
}

// ---- 火山 bidirection TTS 上游（二进制帧，大端）----
function ttsHeader(msgType, flag, serial) {
  return Buffer.from([0x11, (msgType << 4) | (flag & 0x0f), serial << 4, 0x00]);
}
function ttsEvent(buf, event) { const b = Buffer.alloc(4); b.writeUInt32BE(event >>> 0); buf.push(b); }
function ttsStr(buf, s) { const b = Buffer.from(s, 'utf8'); const l = Buffer.alloc(4); l.writeUInt32BE(b.length); buf.push(l, b); }
function ttsPayload(buf, p) { const l = Buffer.alloc(4); l.writeUInt32BE(p.length); buf.push(l, p); }
const EV = { StartSession: 100, FinishSession: 102, CancelSession: 101, TaskRequest: 200 };
class VolcTts {
  constructor({ onAudio, onEnd, onError, onClose }) {
    this.handlers = { onAudio, onEnd, onError, onClose };
    this.sessionID = randomUUID();
    this.started = false; this.closed = false;
    this.pendingTexts = [];
    this.ws = new WebSocket(VOLC_WS, { headers: {
      'X-Api-App-Key': VOLC_APP_ID, 'X-Api-Access-Key': VOLC_ACCESS,
      'X-Api-Resource-Id': VOLC_RESOURCE, 'X-Api-Connect-Id': randomUUID(),
      'X-Control-Require-Usage-Tokens-Return': '*',
    }});
    this.ws.on('open', () => { this.startSession(); });
    this.ws.on('message', (data) => this.parse(Buffer.from(data)));
    this.ws.on('error', (e) => this.handlers.onError(new Error('TTS 上游错误: ' + e.message)));
    this.ws.on('close', () => { this.closed = true; this.handlers.onClose(); });
  }
  startSession() {
    const payload = Buffer.from(j({ user: { uid: 'tomorrow-voice' }, event: EV.StartSession, req_params: {
      speaker: VOLC_SPEAKER, audio_params: { format: 'pcm', sample_rate: 24000, speech_rate: 0 },
      additions: '{"disable_markdown_filter":true}',
    }}));
    const buf = []; ttsHeader(0b0001, 0b0100, 0b0001).copy ? null : null;
    const head = ttsHeader(0b0001, 0b0100, 0b0001);
    const parts = [head]; ttsEvent(parts, EV.StartSession); ttsStr(parts, this.sessionID); ttsPayload(parts, payload);
    this.ws.send(Buffer.concat(parts));
  }
  sendText(text) {
    if (this.closed) return;
    if (!this.started) { this.pendingTexts.push(text); return; } // TTS 会话未就绪 → 排队，SessionStarted 时 flush
    const payload = Buffer.from(j({ event: EV.TaskRequest, req_params: { text, speaker: VOLC_SPEAKER, audio_params: { format: 'pcm', sample_rate: 24000, speech_rate: 0 } } }));
    const parts = [ttsHeader(0b0001, 0b0100, 0b0001)]; ttsEvent(parts, EV.TaskRequest); ttsStr(parts, this.sessionID); ttsPayload(parts, payload);
    try { this.ws.send(Buffer.concat(parts)); } catch (_) {}
  }
  finish() { if (!this.started) { this.finishPending = true; return; } const parts = [ttsHeader(0b0001, 0b0100, 0b0001)]; ttsEvent(parts, EV.FinishSession); ttsStr(parts, this.sessionID); ttsPayload(parts, Buffer.from('{}')); try { this.ws.send(Buffer.concat(parts)); } catch (_) {} }
  cancel() { const parts = [ttsHeader(0b0001, 0b0100, 0b0001)]; ttsEvent(parts, EV.CancelSession); ttsStr(parts, this.sessionID); ttsPayload(parts, Buffer.from('{}')); try { this.ws.send(Buffer.concat(parts)); } catch (_) {} }
  parse(data) {
    try {
      const headerSize = (data[0] & 0x0f) * 4;
      const msgType = data[1] >> 4, flag = data[1] & 0x0f;
      let off = headerSize;
      if (msgType === 0b1111) { this.handlers.onError(new Error('TTS 错误码 ' + data.readUInt32BE(off))); return; }
      let event = 0;
      if (flag & 0b0100) {
        event = data.readUInt32BE(off); off += 4;
        // needsSessionID：除 StartConnection(1)/FinishConnection(2)/ConnectionStarted(50)/ConnectionFailed(51) 外都带 sessionId
        if (![1, 2, 50, 51].includes(event)) { const slen = data.readUInt32BE(off); off += 4 + slen; }
        // needsConnectID：ConnectionStarted(50)/ConnectionFailed(51)/ConnectionFinished(52)
        if ([50, 51, 52].includes(event)) { const clen = data.readUInt32BE(off); off += 4 + clen; }
      }
      if (event === 150) { this.started = true; const q = this.pendingTexts; this.pendingTexts = []; q.forEach((t) => this.sendText(t)); if (this.finishPending) this.finish(); return; }
      if (event === 152) { this.handlers.onEnd(); return; } // SessionFinished
      if (event === 153) { this.handlers.onError(new Error('TTS 会话失败')); return; } // SessionFailed
      if (event === 352 || (event === 0 && msgType === 0b1011)) { // TTSResponse / 纯音频帧
        const len = data.readUInt32BE(off); off += 4;
        this.handlers.onAudio(data.subarray(off, off + len));
      }
    } catch (e) { /* 帧解析失败忽略 */ }
  }
  close() { this.closed = true; try { this.ws.close(); } catch (_) {} }
}

// ---- 主服务 chat SSE 客户端（语音桥代取回复文本，分句喂 TTS）----
// Codex 复核修正：signal 支持打断取消——tts.cancel/session.close 时 abort 进行中的 chat 请求，旧轮次不再继续产出
// P0-3（DSH 2026-12-08 采集→判断审计 #3）：旧桥默认路由只取 SSE 的 delta，把 intent.route / route.failed /
// turn.failed 全丢弃 → 语音端判断不可见、失败静默。现在把非 delta 事件交给 onEvent（桥据此透出判断/说清失败）。
function mainHeaders({ sessionToken, cookie } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (typeof sessionToken === 'string' && sessionToken) headers['x-p5-session'] = sessionToken;
  if (typeof cookie === 'string' && cookie) headers['cookie'] = cookie;
  return headers;
}

// P0-3：语音默认路由（旧客户端/无 turn_routing）不再绕过判断链——先问与文字输入框同一个 composerRoute
// （/api/tomorrow/intent，服务端 intentRouter 单一判定），plan 走语音专属"读草案+口头确认"，chat 才进 /api/chat。
export async function composerRouteOf({ sessionToken = '', cookie = '', text, timeoutMs = 2000 }) {
  const res = await fetch(MAIN_API + '/api/tomorrow/intent', {
    method: 'POST', headers: mainHeaders({ sessionToken, cookie }), body: j({ text }),
    redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok || !res.headers.get('content-type')?.includes('application/json')) throw new Error('intent HTTP ' + res.status);
  const body = await res.json().catch(() => null);
  const route = body && body.route;
  if (route !== 'plan' && route !== 'chat') throw new Error('intent 判定异常');
  return route;
}

// 语音专属 plan 处理：与文字 planTurn 走同一 /api/tomorrow/plan（同一草案服务），只是呈现从草案卡变成语音读稿+口头确认。
// 旧客户端没有会话/轮次编号，故带一个每次请求唯一的 operationId（草案服务要求；同一轮重试会另起草案，不误确认旧草案）。
export async function previewPlanOf({ sessionToken = '', cookie = '', text, timeoutMs = 20000 }) {
  const res = await fetch(MAIN_API + '/api/tomorrow/plan', {
    method: 'POST', headers: mainHeaders({ sessionToken, cookie }),
    body: j({ text, operationId: 'voice-' + randomUUID().replace(/-/g, '') }),
    redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body || !body.draft || !body.runId) throw new Error((body && (body.message || body.code)) || ('plan HTTP ' + res.status));
  return body;
}

export async function decidePlanOf({ sessionToken = '', cookie = '', runId, draftVersion, decision, timeoutMs = 20000 }) {
  const res = await fetch(MAIN_API + '/api/tomorrow/plan/confirm', {
    method: 'POST', headers: mainHeaders({ sessionToken, cookie }),
    body: j({ runId, draftVersion, decision }),
    redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body || (body.object === 'error')) throw new Error((body && (body.message || body.code)) || ('plan/confirm HTTP ' + res.status));
  return body;
}

async function chatStream({ sessionToken, text, onDelta, onEvent, signal }) {
  // 语音实时性优先：关思考（thinking:false），首字延迟从数秒降到百毫秒级（部署版补丁回灌）。
  // noTools:true 与文字聊天默认一致；任务/文档意图由服务端 routeIntent（与输入框同一判断）强制开工具。
  // R-01 配套（事件层 P1）：桥的每一轮都是语音转写 → 显式 inputChannel:"voice"，
  // 事件层记 channel=voice（否则 A9/日状态把它们当文字聊天）。
  const body = j({ text, noTools: true, thinking: false, inputChannel: 'voice' });
  const res = await fetch(MAIN_API + '/api/chat', { method: 'POST', headers: mainHeaders({ sessionToken }), body, signal });
  if (!res.ok || !res.body) throw new Error('chat HTTP ' + res.status);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, idx); buf = buf.slice(idx + 2);
      const evName = (/^event:\s*(.+)$/m.exec(chunk) || [])[1] || '';
      const dataLines = [...chunk.matchAll(/^data:\s?(.*)$/gm)].map((m) => m[1]);
      if (!dataLines.length) continue;
      let ev; try { ev = JSON.parse(dataLines.join('\n')); } catch (_) { continue; }
      if (ev && typeof ev.delta === 'string') { onDelta?.(ev.delta); continue; }
      // P0-3：非 delta 事件（intent.route / route.failed / turn.failed / heartbeat…）不再丢——桥据此透出
      // 判断结果与显式失败，语音端不再"问了没反应"。
      if (onEvent) { try { onEvent(evName || (ev && ev.type) || 'message', ev || {}); } catch (_) {} }
    }
  }
  return buf.length; // 剩余末尾忽略
}

// ---- 浏览器会话 ----
const sessions = new Map();

// N-02（DSH xv6 安全纵深 2026-12-07）：默认路由（不带 turn_routing 的旧客户端/匿名连接）也必须先鉴权。
// 默认路由没有 conversation_id，用主服务 main 会话做一次只读鉴权（authn 模式走 cookie，demo 模式走 x-p5-session）；
// 校验通过才允许创建 ASR/TTS 上游，堵掉「匿名白嫖 ASR/TTS + demo 数据外泄」。
const DEFAULT_AUTH_CONVERSATION = 'main';

async function canUseConversation(token, conversationId, cookie) {
  // authn 模式下 /api/tomorrow/session 返回 403 demo.session_disabled（前端拿不到 token），
  // 此时用 WS 握手自带的同源会话 cookie 认证；demo 模式仍走 x-p5-session。（部署版补丁回灌）
  if ((!token || typeof token !== 'string') && !cookie) return false;
  const url = new URL('/api/tomorrow/messages', MAIN_API);
  url.search = new URLSearchParams({conversationId, limit: '1'});
  const headers = {};
  if (token && typeof token === 'string') headers['x-p5-session'] = token;
  if (cookie) headers['cookie'] = cookie;
  const response = await fetch(url, {
    headers, redirect:'error', signal:AbortSignal.timeout(5000),
  });
  await response.body?.cancel();
  if (response.status === 401 || response.status === 403) return false;
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('会话服务不可用');
  }
  return true;
}

export function clientProtocol(ws, req, {
  Asr = QwenAsr, Tts = VolcTts, chat = chatStream, authorize = canUseConversation,
  originAllowed = makeOriginAllowed(env), route = composerRouteOf, plan = previewPlanOf, confirm = decidePlanOf,
} = {}) {
  const id = randomUUID();
  const sess = { id, ws, closed: false, starting: false, asr: null, tts: null, token: null, chatAbort: null,
    origin: req.headers.origin || '', cookie: req.headers.cookie || '', gen: 0, turns: null, Tts, chat,
    route, plan, confirm, pendingPlan: null, playbackTurnId: null };
  sessions.set(id, sess);
  const send = (obj) => { if (!sess.closed) try { ws.send(j(obj)); } catch (_) {} };
  const error = (code, message) => send({type:'error', ok:false, code, message});
  function close() {
    if (sess.closed) return;
    sess.closed = true;
    sessions.delete(id);
    sess.chatAbort?.abort();
    sess.asr?.close();
    sess.tts?.close();
  }
  // Origin 白名单校验（bridge 只监听 127.0.0.1，此校验防浏览器 CSRF/跨站混入）。
  // B8：判定逻辑见 module 级 makeOriginAllowed——无 Origin 默认拒、公网隧道通配默认关；
  // 测试可注入 originAllowed 覆盖（生产路径用默认值）。
  const ORIGIN_OK = originAllowed;

  ws.on('message', async (data, isBinary) => {
    if (sess.closed) return;
    if (isBinary) { // 上行 PCM（int16 16k 单声道）→ ASR
      if (sess.asr) sess.asr.append(data);
      return;
    }
    let msg; try { msg = JSON.parse(data.toString()); } catch (_) { return; }
    if (!msg || typeof msg !== 'object') return;
    switch (msg.type) {
      case 'session.start': { // {type, session_token, mode, turn_routing?}
        if (!ORIGIN_OK(sess.origin)) { error('voice.origin_denied','origin not allowed'); close(); ws.close(); return; }
        if (sess.asr || sess.starting) { error('voice.session_started','语音会话已启动'); return; }
        if (msg.turn_routing != null && msg.turn_routing !== 'client') { error('voice.routing_invalid','不支持该语音路由'); return; }
        const clientRouted = msg.turn_routing === 'client';
        sess.token = typeof msg.session_token === 'string' ? msg.session_token : '';
        // 鉴权先于任何 provider 连接：client 路由用真实 conversation_id 校验会话归属；
        // 默认路由（旧客户端）没有 conversation_id，用 main 会话做一次只读会话校验。
        // 两者都失败即关连接——不能等 ASR 终稿才发现匿名（N-02 PoC：旧代码默认路由 authorize 0 次）。
        let conversationId = DEFAULT_AUTH_CONVERSATION;
        if (clientRouted) {
          if (typeof msg.conversation_id !== 'string' || !/^[A-Za-z0-9._-]{1,100}$/.test(msg.conversation_id)) {
            error('voice.invalid_conversation','会话编号无效'); return;
          }
          conversationId = msg.conversation_id;
        }
        sess.starting = true;
        try {
          if (!await authorize(sess.token, conversationId, sess.cookie)) {
            error('voice.unauthorized','语音会话认证失败');
            close();
            ws.close();
            return;
          }
        } catch {
          error('voice.session_unavailable','暂时无法验证语音会话');
          close();
          ws.close();
          return;
        } finally { sess.starting = false; }
        if (sess.closed) return;
        if (clientRouted) sess.turns = new ClientTurns();
        const binding = clientRouted ? {conversation_id: msg.conversation_id} : {};
        function partial(type, itemId, text) {
          const turn = sess.turns?.input(itemId, true);
          if (turn?.final) return;
          send({type, ...binding, utterance_id: turn?.id ?? itemId, ...(text !== undefined ? {text} : {})});
        }
        sess.asr = new Asr({
          onPartial: (itemId, text) => partial('asr.partial', itemId, text),
          onFinal: (itemId, text) => {
            if (sess.closed || typeof text !== 'string' || !text.trim()) return;
            if (sess.turns) {
              const turn = sess.turns.finish(itemId);
              if (turn) send({type:'asr.final', ...binding, utterance_id:turn.id, text});
            } else {
              send({type:'asr.final', utterance_id:itemId, text});
              handleUserUtterance(sess, text.trim(), send);
            }
          },
          onSpeechStarted: (itemId) => partial('asr.speech_started', itemId),
          onReady: () => {
            if (clientRouted) send({type:'session.ready', session_id:id, ...binding, turn_routing:'client'});
          },
          onError: (e) => error('voice.asr_failed', e.message),
          onClose: () => {
            if (!clientRouted || sess.closed) return;
            error('voice.asr_closed', '实时识别已断开');
            close();
            ws.close();
          },
        });
        if (!clientRouted) send({type:'session.ready', session_id:id});
        break;
      }
      case 'asr.commit': if (sess.asr) sess.asr.commit(); break;
      case 'tts.speak': {
        if (!sess.turns || !sess.asr) { error('voice.routing_required','当前会话未启用客户端语音路由'); return; }
        if (typeof msg.text !== 'string' || msg.text.length > 24000 || !msg.text.trim()) {
          error('voice.invalid_speech','播报文本为空或过长'); return;
        }
        const code = sess.turns.consume(msg.utterance_id);
        if (code) {
          send({type:'tts.ignored', ok:code === 'voice.turn_consumed', code, utterance_id:msg.utterance_id});
          return;
        }
        handleUserUtterance(sess, msg.text.trim(), send, msg.utterance_id);
        break;
      }
      case 'tts.cancel': {
        if (msg.generation != null && msg.generation !== sess.gen) break;
        if (sess.turns) {
          const target = msg.utterance_id ?? sess.playbackTurnId ?? sess.turns.latestFinal?.id;
          if (!target) break;
          sess.turns.consume(target);
          if (sess.playbackTurnId !== target) break;
        }
        const generation = sess.gen;
        sess.gen = (generation || 0) + 1;
        sess.playbackTurnId = null;
        sess.chatAbort?.abort();
        sess.chatAbort = null;
        if (sess.tts) { sess.tts.cancel(); sess.tts.close(); sess.tts = null; }
        send({ type: 'tts.cancelled', generation });
        break;
      }
      case 'session.close': close(); ws.close(); break;
      default: break;
    }
  });
  ws.on('close', close);
}

// 旧客户端由桥获取聊天回复。新客户端提供其已接收的回复；两者共享同一 PCM 播放协议。
// P0-3（DSH 2026-12-08 采集→判断审计 #3）：默认路由（旧客户端）不再直接 /api/chat 且只吃 delta，而是先走
// 与文字输入框同一条判断链：composerRoute（/api/tomorrow/intent）→
//   plan：语音专属「读草案 + 口头确认」（复用文字同一 /api/tomorrow/plan + /plan/confirm 服务）；
//   chat：进 /api/chat（服务端 routeIntent 与输入框同一判定决定工具开关）。
// 判断失败/路由失败/模型失败都显式说出口（旧代码把 intent.route/turn.failed/route.failed 全丢弃=用户只听到沉默）。
function shortError(e) { return String((e && e.message) || e || '未知错误').slice(0, 80); }

function spokenDraft(draft) {
  const title = (draft && typeof draft.title === 'string' && draft.title) || '行动清单';
  const items = Array.isArray(draft && draft.items) ? draft.items : [];
  const lines = items.slice(0, 6).map((it, i) => '第' + (i + 1) + '项，' + ((it && it.what) || '未命名') + (it && it.when ? '，' + it.when : '，时间待确认'));
  return '我整理成草案「' + title + '」。' + (lines.length ? lines.join('；') + '。' : '');
}

// 口头确认词表：只认明确答复；认不出就问第二遍（第二遍仍认不出 → 放弃草案，按新一句处理，不把人困住）。
export function voicePlanDecisionOf(text) {
  const s = String(text || '').trim();
  if (!s || s.length > 24) return null;
  if (/^(?:确认|确定|确定建|好的?|好|可以|行|嗯|对|是的|没问题|ok|OK|建吧|就这样|批准|同意)/.test(s)) return 'approved';
  if (/^(?:不用|不要|取消|算了|不建|不行|不对|否决|别|不)/.test(s)) return 'rejected';
  return null;
}

async function resolveVoicePlan(sess, send, text, speak) {
  const pending = sess.pendingPlan;
  const decision = voicePlanDecisionOf(text);
  if (!decision) {
    if (pending.attempts >= 1) { sess.pendingPlan = null; return false; }
    pending.attempts += 1;
    speak('要建这个草案的话说「确认」，不要就说「不用了」。');
    return true;
  }
  try {
    const result = await sess.confirm({
      sessionToken: sess.token, cookie: sess.cookie,
      runId: pending.runId, draftVersion: pending.draftVersion, decision,
    });
    sess.pendingPlan = null;
    const task = result && result.task;
    const title = (task && (task.name || task.title)) || pending.title || '任务';
    const taskId = (result && (result.taskId || (task && task.id))) || null;
    send({ type: 'voice.plan_confirmed', decision: decision, runId: pending.runId, taskId: taskId });
    speak(decision === 'approved' ? ('建好了：' + title + '。') : '好，这个草案没建。');
  } catch (e) {
    sess.pendingPlan = null;
    const message = '确认没成功：' + shortError(e) + '。草案没有建成。';
    send({ type: 'voice.plan_failed', code: 'voice.plan_confirm_failed', message: message });
    speak(message);
  }
  return true;
}

async function handleVoicePlanTurn(sess, send, speak, text) {
  let preview = null;
  try {
    preview = await sess.plan({ sessionToken: sess.token, cookie: sess.cookie, text: text });
  } catch (e) {
    const message = '整理草案没成功：' + shortError(e) + '。没有建任何任务。';
    send({ type: 'voice.plan_failed', code: 'voice.plan_failed', message: message });
    speak(message);
    return;
  }
  sess.pendingPlan = { runId: preview.runId, draftVersion: preview.draftVersion,
    title: (preview.draft && preview.draft.title) || '', attempts: 0 };
  send({ type: 'voice.plan_preview', runId: preview.runId, draftVersion: preview.draftVersion, draft: preview.draft || null });
  speak(spokenDraft(preview.draft) + '要建任务就说「确认」，不要就说「不用了」。');
}

async function handleUserUtterance(sess, text, send, utteranceId = null) {
  let seq = 0;
  const playId = randomUUID();
  const generation = ++sess.gen;
  sess.chatAbort?.abort();
  if (sess.tts) { sess.tts.close(); sess.tts = null; }
  sess.playbackTurnId = utteranceId;
  let terminal = false;
  const current = () => !terminal && !sess.closed && sess.gen === generation;
  function end(event) {
    if (!current()) return;
    terminal = true;
    sess.chatAbort?.abort();
    sess.chatAbort = null;
    sess.tts?.close();
    sess.tts = null;
    send({...event, playback_id:playId, ...(utteranceId ? {utterance_id:utteranceId} : {})});
  }
  let textBuffer = '';
  send({ type: 'tts.start', playback_id: playId, generation, ...(utteranceId ? {utterance_id:utteranceId} : {}) });
  // 先起 TTS 会话
  try {
    sess.tts = new sess.Tts({
      onAudio: (pcm) => {
        if (!current()) return;
        const head = Buffer.alloc(8);
        head.writeUInt32BE(generation, 0);
        head.writeUInt32BE(seq++, 4);
        wsSendRaw(sess.ws, Buffer.concat([head, pcm]));
      },
      onEnd: () => end({type:'tts.completed'}),
      onError: (e) => end({type:'error', ok:false, code:'voice.tts_failed', message:e.message}),
      onClose: () => end({type:'error', ok:false, code:'voice.tts_closed', message:'语音合成提前断开'}),
    });
    const speak = (t) => { try { if (current() && sess.tts && typeof t === 'string' && t.trim()) sess.tts.sendText(t.trim()); } catch (_) {} };
    // 新客户端（turn_routing=client）：回复由客户端生成，桥只负责播报；分流由前端同一 composerRoute 链完成。
    if (utteranceId) {
      speak(text);
      sess.tts.finish();
      return;
    }
    // 待确认草案：这句先当确认/否决答复；认不出再问一次。
    if (sess.pendingPlan) {
      const handled = await resolveVoicePlan(sess, send, text, speak);
      if (handled) { if (current()) sess.tts.finish(); return; }
      if (!current()) return;
    }
    // 与文字输入框同一判断链：composerRoute plan/chat；判断失败显式提示后再按聊天处理（不静默、不硬猜）。
    let route = 'chat';
    try {
      route = await sess.route({ sessionToken: sess.token, cookie: sess.cookie, text: text });
    } catch (e) {
      const message = '意图判断暂时不可用，我先按聊天处理。';
      send({ type: 'voice.route_unavailable', code: 'voice.route_unavailable', message: message + '（' + shortError(e) + '）' });
      speak(message);
      route = 'chat';
    }
    if (!current()) return;
    if (route === 'plan') {
      await handleVoicePlanTurn(sess, send, speak, text);
      if (current()) sess.tts.finish();
      return;
    }
    let failed = null;
    sess.chatAbort = new AbortController();
    await sess.chat({
      sessionToken: sess.token,
      text,
      signal: sess.chatAbort.signal,
      onDelta: (d) => {
        // 简单分句：按中文标点切，累积成段喂 TTS（首段延迟小）
        if (!current()) return;
        textBuffer += d;
        const m = textBuffer.match(/^([\s\S]*?[。！？!?\n])/);
        if (m) { const seg = m[1]; textBuffer = textBuffer.slice(seg.length); if (seg.trim()) sess.tts.sendText(seg.trim()); }
      },
      // P0-3：判断/失败事件不再丢——intent.route 透出判断结果，route.failed/turn.failed 显式播报。
      onEvent: (ev, data) => {
        if (!current()) return;
        if (ev === 'intent.route') { send({ type: 'voice.judgment', judgement: data || null }); return; }
        if (ev === 'route.failed') {
          failed = { code: 'voice.route_failed', message: (data && (data.reason || data.message)) || '路由失败' };
          send({ type: 'voice.failed', ...failed });
          return;
        }
        if (ev === 'turn.failed') {
          failed = { code: (data && data.code) || 'voice.turn_failed', message: (data && data.message) || '模型回复失败' };
          send({ type: 'voice.failed', ...failed });
        }
      },
    });
    if (!current()) return;
    if (failed) {
      speak('抱歉，刚才那句没处理成功：' + shortError(failed.message) + '。请再说一遍。');
      sess.tts.finish();
      return;
    }
    if (textBuffer.trim()) sess.tts.sendText(textBuffer.trim());
    sess.chatAbort = null;
    sess.tts.finish();
  } catch (e) {
    if (!current()) return;
    end({type:'error', ok:false, code:'voice.reply_failed', message:'回复生成失败：' + e.message});
  }
}
function wsSendRaw(ws, buf) { if (ws.readyState === WebSocket.OPEN) try { ws.send(buf); } catch (_) {} }

// ---- 服务器 ----
if (process.argv[1] && path.relative(fileURLToPath(import.meta.url), path.resolve(process.argv[1])) === '') {
  const server = createServer((req, res) => {
    if (req.url === '/healthz') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(j({ ok: true, provider: 'tomorrow-voice-bridge', pid: process.pid, port: PORT })); return; }
    res.writeHead(404); res.end('not found');
  });
  const wss = new WebSocketServer({ server, path: '/api/voice/ws' });
  wss.on('connection', (ws, req) => clientProtocol(ws, req));
  server.listen(PORT, '127.0.0.1', () => console.log(`[voice-bridge] 监听 127.0.0.1:${PORT}（WS /api/voice/ws）ASR=${QWEN_KEY ? 'qwen3-asr-flash-realtime' : '未配置'} TTS=${VOLC_RESOURCE}`));
}
