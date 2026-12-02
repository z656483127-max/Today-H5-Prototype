import { createVoiceCapability } from '../judge/voiceCapability.js';

const audioTypes = new Set(['audio/webm', 'audio/wav', 'audio/mpeg', 'audio/ogg', 'audio/mp4']);
const maxResultBytes = 8 * 1024 * 1024;

// The result exists only for this request. Only validated transcripts and playable
// audio are exposed to the caller. Reading a transcript never creates a voice note.
export function createVoiceResultReader(kind, env, options) {
  const { provider, unavailable } = createVoiceCapability(kind, env, options);
  return {
    unavailable,
    async read(input, signal) {
      const result = await provider({ ...input, signal });
      signal.throwIfAborted();
      if (kind === 'asr') {
        if (typeof result?.text === 'string' && result.text.trim() && result.text.length <= 4000) {
          return { ok: true, text: result.text.trim() };
        }
      } else if (result?.audio instanceof Uint8Array && result.audio.byteLength > 0 &&
          result.audio.byteLength <= maxResultBytes && audioTypes.has(result.contentType)) {
        return { ok: true, audio: result.audio, contentType: result.contentType };
      }
      return { ok: false, code: 'voice.invalid_response' };
    },
  };
}
