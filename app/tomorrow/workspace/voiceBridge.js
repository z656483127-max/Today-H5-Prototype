import { api } from './api';

export function pcm16(input) {
  const channel = input.getChannelData(0);
  const step = input.sampleRate / 16000;
  const samples = new Int16Array(Math.floor(channel.length / step));
  for (let i = 0; i < samples.length; i++) {
    const start = Math.floor(i * step);
    const end = Math.max(start + 1, Math.floor((i + 1) * step));
    let sum = 0;
    for (let j = start; j < end; j++) sum += channel[j];
    samples[i] = Math.max(-32768, Math.min(32767, sum * 32768 / (end - start)));
  }
  return samples;
}

const stopWords = /^(停|停止|停下|别说了|挂断|结束|退出)$/;
const release = stream => stream?.getTracks().forEach(track => track.stop());

// Each explicit start owns its microphone, audio clock and turn queue.
// Closing the session invalidates pending microphone grants and late ASR/TTS frames.
export function startVoice({ conversationId, onSend, read, update, finish }) {
  const Audio = window.AudioContext || window.webkitAudioContext;
  if (!Audio || !navigator.mediaDevices?.getUserMedia) throw Error('当前浏览器或连接不支持麦克风，请切回打字。');
  const audio = new Audio();
  let socket, stream, recorder, timer, turn, playback;
  let ended = false;
  let ready = false;
  let queue = Promise.resolve();
  const ids = new Set();

  function send(message) {
    if (socket?.readyState === 1) socket.send(JSON.stringify(message));
  }
  function interrupt() {
    if (turn) {
      turn.controller.abort();
      if (turn.id) send({ type: 'tts.cancel', utterance_id: turn.id });
      turn = null;
    }
    const old = playback;
    playback = null;
    old?.sources.forEach(source => source.stop());
    if (!ended && ready) listen();
  }
  function close(message = '') {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    interrupt();
    release(stream);
    recorder?.disconnect();
    audio.close().catch(() => {});
    send({ type: 'session.close' });
    socket?.close();
    finish(message);
  }
  function timeout(ms, message) {
    clearTimeout(timer);
    timer = setTimeout(() => close(message), ms);
  }
  function listen(label = '在听 · 你说话就行') {
    update({ phase: 'listening', label });
    timeout(45000, '已暂停 · 45 秒没有说话');
  }

  function drain(play) {
    if (playback !== play || !play.done || play.sources.size) return;
    playback = null;
    turn = null;
    if (ready) listen('在听 · 继续说就行');
    else close('这轮说完了');
  }
  function playBuffer(play, buffer) {
    const source = audio.createBufferSource();
    source.buffer = buffer;
    source.connect(audio.destination);
    play.sources.add(source);
    source.onended = () => {
      source.disconnect();
      play.sources.delete(source);
      drain(play);
    };
    const when = Math.max(play.next, audio.currentTime + (play.next > audio.currentTime ? 0 : .18));
    source.start(when);
    play.next = when + buffer.duration;
  }
  function packet(data) {
    const play = playback;
    if (!play || play.done || data.byteLength < 10 || data.byteLength % 2) return;
    const header = new DataView(data);
    if (header.getUint32(0) !== play.generation || header.getUint32(4) < play.sequence) return;
    play.sequence = header.getUint32(4) + 1;
    const pcm = new Int16Array(data, 8);
    const buffer = audio.createBuffer(1, pcm.length, 24000);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) channel[i] = pcm[i] / 32768;
    playBuffer(play, buffer);
  }
  function respond(text, id) {
    if (ended || !text) return;
    if (stopWords.test(text.replace(/[\s，。！？!?.,、~～…·—-]/g, ''))) return close('已暂停连续对话');
    interrupt();
    const current = { id, controller: new AbortController() };
    turn = current;
    update({ user: text, bot: '', phase: 'thinking', label: '正在处理这句话…' });
    timeout(120000, '等待回复超时');
    // A new utterance waits for any aborted SSE stream to settle.
    queue = queue.then(async () => {
      if (turn !== current) return;
      const reply = await onSend(text, id, current.controller.signal);
      if (turn !== current) return;
      update({ bot: reply });
      if (!read || !reply) {
        turn = null;
        return ready ? listen() : close('这轮说完了');
      }
      if (ready) {
        send({ type: 'tts.speak', utterance_id: id, text: reply.slice(0, 24000) });
      } else {
        const bytes = await api('voice/tts', 'POST', { text: reply.slice(0, 2000) }, current.controller.signal);
        if (turn !== current) return;
        const buffer = await audio.decodeAudioData(bytes);
        if (turn !== current) return;
        update({ phase: 'speaking', label: '正在说话…' });
        playback = { sources: new Set(), next: 0, done: true };
        playBuffer(playback, buffer);
      }
    }).catch(error => {
      if (turn === current) close(error.message || '语音未完成，请重试');
    });
  }

  async function mic() {
    const input = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
    });
    if (ended) return release(input);
    stream = input;
    stream.getAudioTracks()[0].onended = () => close('麦克风已断开');
    const source = audio.createMediaStreamSource(input);
    recorder = audio.createScriptProcessor(4096, 1, 1);
    const chunks = [];
    let hasSound = false;
    let silence = 0;
    let samples = 0;
    recorder.onaudioprocess = event => {
      if (ended || !stream) return;
      const pcm = pcm16(event.inputBuffer);
      if (ready) {
        if (socket.bufferedAmount > 128000) return close('语音连接拥堵，请重试');
        if (socket.readyState === 1) socket.send(pcm.buffer);
        return;
      }
      samples += pcm.length;
      if (samples > 30 * 16000) return close("单轮录音最长 30 秒，请重试");
      chunks.push(pcm);
      if (pcm.some(x => Math.abs(x) > 900)) {
        hasSound = true;
        silence = 0;
      } else silence += pcm.length;
      if (hasSound && silence >= 17600) {
        release(stream);
        stream = null;
        recorder.disconnect();
        turn = { controller: new AbortController() };
        update({ phase: 'thinking', label: '正在听写…' });
        timeout(30000, '识别超时，请重试');
        api('voice/asr', 'POST', new Blob(chunks, { type: 'audio/pcm' }), turn.controller.signal)
          .then(result => {
            if (result.ok && result.text?.trim()) respond(result.text.trim(), crypto.randomUUID());
            else close('没有听清，请再说一遍');
          }).catch(error => close(error.message));
      }
    };
    source.connect(recorder);
    recorder.connect(audio.destination);
    listen(ready ? undefined : '单轮语音 · 请说话');
  }
  function startMic() {
    update({ phase: 'connecting', label: '正在开启麦克风…' });
    timeout(30000, '等待麦克风授权超时');
    mic().catch(() => close('未获麦克风权限或设备不可用，请检查浏览器设置。'));
  }
  function fallback() {
    if (ended) return;
    if (ready) return close('语音连接断开，请重试');
    const old = socket;
    socket = null;
    old?.close();
    startMic();
  }
  function message(msg) {
    if (msg.type === 'error') return close(msg.message || '语音服务暂不可用');
    if (msg.type === 'session.ready' && !ready) {
      if (msg.turn_routing !== 'client' || msg.conversation_id !== conversationId) return close('语音会话不一致，请重试');
      ready = true;
      return startMic();
    }
    if (!ready || !stream) return;
    const id = msg.utterance_id;
    if (msg.type?.startsWith('asr.')) {
      if (msg.conversation_id !== conversationId || !/^[\w.-]{1,64}$/.test(id || '') || ids.has(id)) return;
      const text = typeof msg.text === 'string' ? msg.text.trim() : '';
      if (msg.type === 'asr.final' && text) {
        ids.add(id);
        respond(text, id);
      } else if (msg.type === 'asr.speech_started' || msg.type === 'asr.partial') {
        if (turn) interrupt();
        if (text) update({ user: text, bot: '' });
        listen('正在聆听…');
      }
    } else if (msg.type === 'tts.start' && turn && id === turn.id) {
      playback = { generation: msg.generation, id: msg.playback_id, sequence: 0, sources: new Set(), next: 0 };
      update({ phase: 'speaking', label: '正在说话…' });
    } else if (msg.type === 'tts.completed' && playback && playback.id === msg.playback_id) {
      playback.done = true;
      drain(playback);
    } else if (msg.type === 'tts.ignored' && turn && turn.id === id) {
      interrupt();
    }
  }
  update({ phase: 'connecting', label: '正在连接语音…' });
  audio.resume().catch(() => close('无法播放语音，请检查系统声音设置。'));
  try {
    const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/api/voice/ws');
    socket = ws;
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => {
      if (ws === socket && !ended) send({ type: 'session.start', mode: 'realtime', turn_routing: 'client', conversation_id: conversationId });
    };
    ws.onmessage = event => {
      if (ws !== socket || ended) return;
      try {
        if (typeof event.data === 'string') message(JSON.parse(event.data));
        else packet(event.data);
      } catch { close('语音数据无效，请重试。'); }
    };
    ws.onclose = () => { if (ws === socket) fallback(); };
    timer = setTimeout(fallback, 10000);
  } catch { fallback(); }
  return { close, interrupt: () => ready ? interrupt() : close('已停止这一轮') };
}
