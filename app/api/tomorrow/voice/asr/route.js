import { createConfiguredVoiceHandler } from '@/server/tomorrow/presentation/voice';

export const runtime = 'nodejs';
export const POST = createConfiguredVoiceHandler('asr');
