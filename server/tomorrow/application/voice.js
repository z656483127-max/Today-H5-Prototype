import { createVoiceResultReader } from '../readModels/voiceResult.js';

const PCM_MAX_BYTES = 16_000 * 2 * 30; // 16 kHz × 2 bytes × 30 seconds, mono
const PCM_MIN_BYTES = 320; // 10ms

// ---- 语音链路配置（可配置化） ----
// 停顿提交（~650ms）与弱回声/误触发阈值是前端 MediaRecorder 侧契约（public/tomorrow-muse.html 红线区），
// 这里只提供 env 配置入口与参考默认值，供前端接线时读取；服务端实际生效的是 ASR 静音裁剪参数。
export function voiceConfig(env = process.env) {
  return {
    asrSilenceTrim: env.TOMORROW_ASR_TRIM_SILENCE !== '0', // 上传前服务端兜底裁剪静音（默认开）
    asrTrimThreshold: Number(env.TOMORROW_ASR_TRIM_THRESHOLD) || 320, // 振幅阈值（16bit 线性）
    asrTrimMinSilenceMs: Number(env.TOMORROW_ASR_TRIM_MIN_SILENCE_MS) || 250, // 静音不足该时长不裁（防误切首字）
    asrTrimPreRollMs: Number(env.TOMORROW_ASR_TRIM_PRE_ROLL_MS) || 60, // 保留首音前预滚
    pauseSubmitMs: Number(env.TOMORROW_PAUSE_SUBMIT_MS) || 650, // 前端停顿提交阈值契约参考
    weakEchoThreshold: Number(env.TOMORROW_WEAK_ECHO_THRESHOLD) || 0.02, // 前端弱回声/误触发振幅阈值契约参考
  };
}

// 截首字兜底：裁掉开头静音（静音不足 minSilenceMs 不裁，防误切），并保留 preRollMs 预滚。
export function trimLeadingSilence(pcm, { threshold = 160, minSilenceMs = 250, preRollMs = 200, sampleRate = 16000 } = {}) {
  const buf = Buffer.isBuffer(pcm) ? pcm : Buffer.from(pcm);
  if (buf.length % 2) throw new Error('invalid PCM length');
  const minBytes = Math.floor(sampleRate * (minSilenceMs / 1000)) * 2;
  let start = -1;
  for (let i = 0; i < buf.length; i += 2) {
    if (Math.abs(buf.readInt16LE(i)) >= threshold) {
      start = i;
      break;
    }
  }
  if (start <= 0 || start < minBytes) return buf; // 静音不够长：不裁
  const preRoll = Math.floor(sampleRate * (preRollMs / 1000)) * 2;
  return buf.subarray(Math.max(0, start - preRoll));
}

export function createVoiceService(kind, env, options) {
  const results = createVoiceResultReader(kind, env, options);
  const cfg = voiceConfig(env);

  function prepare(input) {
    if (kind === 'tts') {
      const text = typeof input.text === 'string' ? input.text.trim() : '';
      if (!text || text.length > 2000) return { ok: false, code: 'voice.invalid_input', message: '请输入 1 至 2000 字的朗读文本' };
      return { ok: true, input: { text } };
    }
    let audio = input.audio;
    if (audio.length % 2 || audio.length < PCM_MIN_BYTES || audio.length > PCM_MAX_BYTES) {
      return { ok: false, code: 'voice.invalid_audio', message: 'PCM 需 16k/16bit 单声道，时长 10ms–30s' };
    }
    if (cfg.asrSilenceTrim) {
      audio = trimLeadingSilence(audio, {
        threshold: cfg.asrTrimThreshold,
        minSilenceMs: cfg.asrTrimMinSilenceMs,
        preRollMs: cfg.asrTrimPreRollMs,
      });
      if (audio.length < PCM_MIN_BYTES) return { ok: false, code: 'voice.invalid_audio', message: '录音有效内容过短' };
    }
    /* R10.8：全静音/底噪（无说话声）不要送给上游 ASR —— Qwen 实时识别对纯静音会幻觉出「嗯。」，对低噪会出「。」，
       语音笔记/单轮语音会把它当成有效转写。先在本地按能量判「有没有人在说」：峰值 <160 或有效发声 <40ms → 拒识。 */
    let peak = 0;
    let activeSamples = 0;
    for (let i = 0; i + 1 < audio.length; i += 2) {
      const v = Math.abs(audio.readInt16LE(i));
      if (v > peak) peak = v;
      if (v >= 160) activeSamples++;
    }
    if (peak < 160 || activeSamples / 16 < 40) {
      return { ok: false, code: 'voice.invalid_audio', message: '没听到说话声，请靠近麦克风再说一次' };
    }
    return { ok: true, input: { audio, contentType: input.contentType } };
  }

  return {
    unavailable: results.unavailable,
    async run(input, clientSignal) {
      const prepared = prepare(input);
      if (!prepared.ok) return prepared;
      const timeout = AbortSignal.timeout(15000);
      const signal = AbortSignal.any([clientSignal, timeout]);
      try {
        signal.throwIfAborted();
        const result = await results.read(prepared.input, signal);
        signal.throwIfAborted();
        return result;
      } catch {
        if (clientSignal.aborted) return { ok: false, code: 'voice.cancelled' };
        if (timeout.aborted) return { ok: false, code: 'voice.timeout' };
        return { ok: false, code: 'voice.upstream_failed' };
      }
    },
  };
}
