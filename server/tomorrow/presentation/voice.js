import { ownerSession } from '../ownerRead.js';
import { parseJsonObjectText } from '../parseJsonObject.js';
import { createVoiceService } from '../application/voice.js';

// The HTTP handler's public API includes the configuration and PCM helpers used to prepare its input.
export { trimLeadingSilence, voiceConfig } from '../application/voice.js';

const maxAudioBytes = 8 * 1024 * 1024;
const failures = {
  'voice.disabled': [503, '语音能力尚未开启'],
  'voice.provider_not_configured': [503, '语音服务尚未接入'],
  'voice.invalid_input': [400],
  'voice.invalid_audio': [400],
  'voice.invalid_response': [502, '语音服务返回了无效结果'],
  'voice.cancelled': [408, '语音请求已取消'],
  'voice.timeout': [504, '语音服务超时，请重试'],
  'voice.upstream_failed': [502, '语音服务暂不可用，请重试'],
};

function handlerFor(kind, service) {
  const asr = kind === 'asr';
  return async function POST(request) {
    const session = ownerSession(request);
    if (!session.ok) return session.response;
    const headers = session.headers;
    const turnId = String(request.headers.get('x-turn-id') || '').slice(0, 64) || null;
    const withTurn = (obj) => (turnId ? { ...obj, turnId } : obj);
    const error = (status, code, message) => Response.json(withTurn({ ok: false, code, message }), { status, headers });
    const failure = (code, message) => error(failures[code][0], code, message ?? failures[code][1]);

    const unavailable = service.unavailable();
    if (unavailable) return failure(unavailable);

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
    const bytes = Buffer.concat(chunks);
    let input;
    if (asr) {
      input = { audio: bytes, contentType: type };
    } else {
      const parsed = parseJsonObjectText(bytes.toString('utf8'));
      if (!parsed.ok) return error(parsed.status, parsed.error.code, parsed.error.message);
      input = { text: parsed.body.text };
    }
    const result = await service.run(input, request.signal);
    if (!result.ok) return failure(result.code, result.message);
    if (request.signal.aborted) return failure('voice.cancelled');
    if (asr) return Response.json(withTurn({ ok: true, text: result.text }), { headers });
    return new Response(result.audio, { headers: { ...headers, 'Content-Type': result.contentType } });
  };
}

// The explicit-provider factory is also used for an enabled but unconfigured deployment.
export function createVoiceHandler(kind, provider, env = process.env) {
  return handlerFor(kind, createVoiceService(kind, env, { provider }));
}

export function createConfiguredVoiceHandler(kind, env = process.env) {
  return handlerFor(kind, createVoiceService(kind, env));
}
