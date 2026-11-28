import { createVoiceHandler } from '@/server/tomorrow/voiceHttp';
import { aliAsr } from '@/server/tomorrow/voiceProviders';

export const runtime = 'nodejs';
export const POST = createVoiceHandler('asr', (process.env.DASHSCOPE_API_KEY) ? aliAsr : undefined);
