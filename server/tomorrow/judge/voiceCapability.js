import { aliAsr, volcTts } from '../voiceProviders.js';

// Deployment credentials choose the adapter when the endpoint is built. The feature
// switch is checked on each request, including when a test supplies its own adapter.
export function createVoiceCapability(kind, env, options) {
  if (kind !== 'asr' && kind !== 'tts') throw new Error('invalid voice capability');
  const asr = kind === 'asr';
  const flag = asr ? 'TOMORROW_ASR_ENABLED' : 'TOMORROW_TTS_ENABLED';
  let provider = options?.provider;
  if (!options) {
    if (asr && env.DASHSCOPE_API_KEY) provider = aliAsr;
    if (!asr && env.VOLC_TTS_APP_ID && env.VOLC_TTS_ACCESS_TOKEN) provider = volcTts;
  }
  return {
    provider,
    unavailable() {
      if (env[flag] !== '1') return 'voice.disabled';
      if (typeof provider !== 'function') return 'voice.provider_not_configured';
      return null;
    },
  };
}
