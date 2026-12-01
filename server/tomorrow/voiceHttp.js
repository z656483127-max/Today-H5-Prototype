import { ownerSession } from './ownerRead.js';
import { parseJsonObjectText } from './parseJsonObject.js';

const audioTypes = new Set(['audio/webm', 'audio/wav', 'audio/mpeg', 'audio/ogg', 'audio/mp4']);
const maxAudioBytes = 8 * 1024 * 1024;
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

// Each deployment adapter accepts an abort signal and translates the vendor protocol.
export function createVoiceHandler(kind, provider, env = process.env) {
  if (kind !== 'asr' && kind !== 'tts') throw new Error('invalid voice capability');
  const asr = kind === 'asr';
  const flag = asr ? 'TOMORROW_ASR_ENABLED' : 'TOMORROW_TTS_ENABLED';
  const cfg = voiceConfig(env);
  return async function POST(request) {
    const session = ownerSession(request);
    if (!session.ok) return session.response;
    const headers = session.headers;
    // 同 turn ID 串联：语音轮次可透传 x-turn-id（截断防滥用），回包/错误原样带回
    const turnId = String(request.headers.get('x-turn-id') || '').slice(0, 64) || null;
    const withTurn = (obj) => (turnId ? { ...obj, turnId } : obj);
    const error = (status, code, message) => Response.json(withTurn({ ok: false, code, message }), { status, headers });

    if (env[flag] !== '1') return error(503, 'voice.disabled', '语音能力尚未开启');
    if (typeof provider !== 'function') return error(503, 'voice.provider_not_configured', '语音服务尚未接入');

    const type = (request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    // ① 格式对齐阿里要求：ASR 只收 16k/16bit 单声道 PCM（前端已输出该格式）
    if (asr && type !== 'audio/pcm') return error(415, 'voice.unsupported_audio', '仅支持 16k/16bit 单声道 PCM（请对齐采样率与格式）');
    if (!asr && type !== 'application/json') return error(415, 'voice.unsupported_body', '需要 JSON 请求');
    const limit = asr ? maxAudioBytes : 8192;
    const length = Number(request.headers.get('content-length'));
    if (!Number.isSafeInteger(length) || length < 1) return error(411, 'voice.length_required', '需要提供有效请求长度');
    if (length > limit) return error(413, 'voice.input_limit', '语音请求内容过长');

    const reader = request.body?.getReader();
    if (!reader) return error(400, 'voice.invalid_input', '请求内容为空');
    const chunks = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) {
          await reader.cancel().catch(() => {});
          return error(413, 'voice.input_limit', '语音请求内容过长');
        }
        chunks.push(value);
      }
    } catch {
      // ③ 挂断/取消：读取中途中止 → 取消语义，而不是 invalid_input
      if (request.signal.aborted) return error(408, 'voice.cancelled', '语音请求已取消');
      return error(400, 'voice.invalid_input', '请求内容读取失败');
    } finally {
      try {
        reader.releaseLock();
      } catch (_) {
        /* 已关闭 */
      }
    }
    if (size !== length) return error(400, 'voice.invalid_input', '请求长度不匹配');
    let bytes = Buffer.concat(chunks);
    let input;
    if (!asr) {
      const parsed = parseJsonObjectText(bytes.toString('utf8'));
      if (!parsed.ok) return error(parsed.status, parsed.error.code, parsed.error.message);
      const text = typeof parsed.body.text === 'string' ? parsed.body.text.trim() : '';
      if (!text || text.length > 2000) {
        return error(400, 'voice.invalid_input', '请输入 1 至 2000 字的朗读文本');
      }
      input = { text };
    } else {
      // ① 截首字：采样率/位深/时长对齐校验 + 服务端静音裁剪兜底
      if (bytes.length % 2 || bytes.length < PCM_MIN_BYTES || bytes.length > PCM_MAX_BYTES) {
        return error(400, 'voice.invalid_audio', 'PCM 需 16k/16bit 单声道，时长 10ms–30s');
      }
      if (cfg.asrSilenceTrim) {
        bytes = trimLeadingSilence(bytes, {
          threshold: cfg.asrTrimThreshold,
          minSilenceMs: cfg.asrTrimMinSilenceMs,
          preRollMs: cfg.asrTrimPreRollMs,
        });
        if (bytes.length < PCM_MIN_BYTES) return error(400, 'voice.invalid_audio', '录音有效内容过短');
      }
      input = { audio: bytes, contentType: type };
    }
    const timeout = AbortSignal.timeout(15000);
    const signal = AbortSignal.any([request.signal, timeout]);
    try {
      signal.throwIfAborted();
      const result = await provider({ ...input, signal });
      signal.throwIfAborted();
      if (asr && typeof result?.text === 'string' && result.text.trim() && result.text.length <= 4000) {
        return Response.json(withTurn({ ok: true, text: result.text.trim() }), { headers });
      }
      if (
        !asr &&
        result?.audio instanceof Uint8Array &&
        result.audio.byteLength > 0 &&
        result.audio.byteLength <= maxAudioBytes &&
        audioTypes.has(result.contentType)
      ) {
        return new Response(result.audio, { headers: { ...headers, 'Content-Type': result.contentType } });
      }
      return error(502, 'voice.invalid_response', '语音服务返回了无效结果');
    } catch {
      // ④ 取消不落成功：先判定客户端取消，再判定超时，避免把取消当上游失败
      if (request.signal.aborted) return error(408, 'voice.cancelled', '语音请求已取消');
      if (timeout.aborted) return error(504, 'voice.timeout', '语音服务超时，请重试');
      return error(502, 'voice.upstream_failed', '语音服务暂不可用，请重试');
    }
  };
}
