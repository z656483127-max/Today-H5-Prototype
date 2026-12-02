// Compatibility for consumers constructing an HTTP handler with an explicit adapter.
export { createVoiceHandler } from './presentation/voice.js';
export { trimLeadingSilence, voiceConfig } from './application/voice.js';
