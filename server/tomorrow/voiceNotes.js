// Preserve the voice note API and stable ID helpers for existing callers.
export {
  VOICE_NOTE_MAX, VOICE_NOTE_SOURCE, validVoiceNote, saveVoiceNote, listVoiceNotes,
} from './application/voiceNotes.js';
export { VOICE_NOTES_VERSION, resolveVoiceNotesPath, voiceNoteIdOf } from './voiceNoteStore.js';
