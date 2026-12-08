// Preserve the voice note API and stable ID helpers for existing callers.
export {
  VOICE_NOTES_VERSION, VOICE_NOTE_MAX, VOICE_NOTE_SOURCE, resolveVoiceNotesPath, voiceNoteIdOf,
  validVoiceNote, saveVoiceNote, listVoiceNotes,
} from './application/voiceNotes.js';
