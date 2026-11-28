import { createVoiceHandler } from '@/server/tomorrow/voiceHttp';
import { volcTts } from '@/server/tomorrow/voiceProviders';

export const runtime = 'nodejs';
export const POST = createVoiceHandler('tts', (process.env.VOLC_TTS_APP_ID && process.env.VOLC_TTS_ACCESS_TOKEN) ? volcTts : undefined);
